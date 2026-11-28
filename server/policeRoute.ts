import type { Express } from 'express';
import type { FuelDatabase } from './db';
import { ApiError, asyncRoute, clientIp, validate } from './http';
import { nearbyPlaceRows, roadRoute, validateCoordinates, type Coordinates, type MapFetch } from './maps';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import { sampleRoutePath } from '../src/types/itinerary';
import type { PoliceRoute } from '../src/types/policeRoute';

const SEARCH_RADIUS_KM = 50;
const MAX_CANDIDATES = 6;
const ROUTE_TIMEOUT_MS = 5_000;
type Station = PoliceRoute['station'];

function selectPoliceStations(db: FuelDatabase, origin: Coordinates): Station[] {
  // Only active, admin-managed police facilities. No external POI discovery.
  const ranked = nearbyPlaceRows(db, [origin], SEARCH_RADIUS_KM, { kind: 'police' })
    .filter(row => row.managed && row.active)
    .map(row => ({ station: { name: row.name, coords: [row.lat, row.lng] as Coordinates },
      distance: distanceBetweenKm(origin, [row.lat, row.lng]) }))
    .sort((a, b) => a.distance - b.distance);
  const stations: Station[] = [];
  const names = new Intl.Collator('pt-BR', { sensitivity: 'base' });
  for (const { station } of ranked) {
    if (stations.some(other => names.compare(other.name, station.name) === 0 &&
      distanceBetweenKm(other.coords, station.coords) < 0.05)) continue;
    stations.push(station);
    if (stations.length === MAX_CANDIDATES) break;
  }
  return stations;
}

export function registerPoliceRoute(app: Express, db: FuelDatabase, mapFetch: MapFetch,
  limit: (key: string, max: number, ms: number) => void) {
  app.post('/api/sos/police-route', asyncRoute(async (req, res) => {
    const [origin] = validate(() => validateCoordinates([req.body?.originCoords], 1));
    limit(`sos-police-route:${clientIp(req)}`, 6, 60_000);
    const stations = selectPoliceStations(db, origin);
    if (!stations.length) throw new ApiError('Nenhuma delegacia ou posto policial cadastrado na região.', 404);
    const timeout = AbortSignal.timeout(ROUTE_TIMEOUT_MS);
    const boundedFetch: MapFetch = (url, options) => mapFetch(url, {
      ...options, signal: options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout
    });
    // Compare the registered candidates in parallel using actual road geometry.
    const results = await Promise.allSettled(stations.map(async (station): Promise<PoliceRoute> => {
      const road = await roadRoute([origin, station.coords], boundedFetch, true);
      const path = road.geometry;
      if (!path || distanceBetweenKm(path[0], origin) > 0.5 ||
          distanceBetweenKm(path[path.length - 1], station.coords) > 0.35)
        throw new Error('Rota policial inválida.');
      return { station, distanceKm: road.distanceKm, routePath: sampleRoutePath(path, 2500) };
    }));
    const nearest = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      .sort((a, b) => a.distanceKm - b.distanceKm)[0];
    if (!nearest) throw new ApiError('Não foi possível traçar uma rota por estrada até uma unidade policial cadastrada. Tente novamente.', 503);
    res.json(nearest);
  }));
}
