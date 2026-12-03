import { ApiError, asyncRoute, user, validate } from './http';
import { parseMapPlace, validateCoordinates, type MapFetch } from './maps';
import { parseStreetLookup, streetLookupQuery } from './streetLookup';
import { municipalityByCode, searchMunicipalities } from './municipalities';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import type { Express } from 'express';
import type { FuelDatabase } from './db';
import type { Place } from '../src/types/admin';

const filters = { fuel: '["amenity"="fuel"]', hotel: '["tourism"="hotel"]', inn: '["tourism"="guest_house"]' };
export const REGION_RADIUS_KM = 25;
const DISCOVERY_RADIUS_KM = 10;

export function registerRegionalPlaces(app: Express, db: FuelDatabase,
  limit: (key: string, max: number, ms: number) => void, mapFetch: MapFetch = fetch) {
  app.get('/api/admin/places/municipalities', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < 2 || query.length > 100) throw new ApiError('Digite o município ou a UF.');
    res.json({ items: searchMunicipalities(query) });
  });
  // Field registration from the Android app: the street under the admin's point.
  app.get('/api/admin/places/street', asyncRoute(async (req, res) => {
    const [point] = validate(() => validateCoordinates([[Number(req.query.lat), Number(req.query.lng)]]));
    limit(`admin-street-lookup:${user(res).id}`, 20, 60_000);
    let elements: unknown;
    try {
      const response = await mapFetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
        method: 'POST', body: new URLSearchParams({ data: streetLookupQuery(point) }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) throw Error();
      const data = await response.json() as { elements?: unknown; remark?: string };
      if (!Array.isArray(data.elements) || data.remark) throw Error();
      elements = data.elements;
    } catch {
      throw new ApiError('Não foi possível achar o nome da rua agora. Digite a rua.', 503);
    }
    res.json(parseStreetLookup(elements, point));
  }));
  app.post('/api/admin/places/discover', asyncRoute(async (req, res) => {
    const { municipality, kind } = req.body ?? {};
    const city = Number.isSafeInteger(municipality) ? municipalityByCode(municipality) : undefined;
    if (!city || typeof kind !== 'string' || !Object.hasOwn(filters, kind)) {
      throw new ApiError('Escolha um município e uma categoria de hospedagem ou combustível.');
    }
    limit(`admin-region-discovery:${user(res).id}`, 6, 60_000);
    const selector = filters[kind as keyof typeof filters];
    const around = `(around:${DISCOVERY_RADIUS_KM * 1000},${city.coords.join(',')})`;
    const query = `[out:json][timeout:8];nwr${around}${selector};out center 150;`;
    let elements: any[];
    try {
      const response = await mapFetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
        method: 'POST', body: new URLSearchParams({ data: query }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) throw Error();
      const data = await response.json() as { elements?: unknown; remark?: string };
      if (!Array.isArray(data.elements) || data.remark) throw Error();
      elements = data.elements;
    } catch {
      throw new ApiError('O mapa está indisponível para buscar novos locais. Tente novamente.', 503);
    }
    const registered = db.prepare('SELECT id FROM stations WHERE id=?');
    const places = new Map<string, Place>();
    for (const element of elements.slice(0, 150)) {
      const tags = element?.tags;
      if (!(tags?.name || tags?.brand || tags?.operator) || ['no','private'].includes(tags.access) ||
          tags.disused === 'yes' || tags.abandoned === 'yes') continue;
      try {
        const place = parseMapPlace(element);
        if (place.kind === kind && distanceBetweenKm(city.coords, [place.lat, place.lng]) <= DISCOVERY_RADIUS_KM)
          places.set(place.id, place);
      } catch { /* Ignore incomplete provider records. */ }
    }
    const items = [...places.values()].sort((a, b) => distanceBetweenKm(city.coords, [a.lat, a.lng]) -
      distanceBetweenKm(city.coords, [b.lat, b.lng])).slice(0, 30)
      .map(place => ({ ...place, registered: !!registered.get(place.id) }));
    res.json({ items });
  }));
}
