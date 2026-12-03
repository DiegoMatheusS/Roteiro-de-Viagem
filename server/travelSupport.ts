import { runTransaction, type FuelDatabase } from './database';
import { ApiError } from './http';
import { nearbyPlaceRows, parseMapPlace, type MapFetch } from './maps';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import { isTouristPlace } from '../src/types/admin';

export const DEFAULT_SUPPORT_RADIUS_KM = 8;
export const SUPPORT_RADIUS_OPTIONS = [3, 5, 8, 15, 25] as const;
export const SUPPORT_KINDS = ['hotel', 'inn', 'fuel'] as const;
const MAX_ARRIVAL_DISTANCE_KM = 5;
const SUPPORT_PER_KIND = 3;

type Extras = { arrivalLat: number | null; arrivalLng: number | null; supportRadiusKm: number | null };

const optionalNumber = (value: unknown) => {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'string' ? Number(value.replace(',', '.')) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) throw new ApiError('Informe números válidos para o ponto de chegada.');
  return number;
};

/** Arrival point and support radius belong only to tourist places. `previous` keeps
 * stored values on a PATCH that does not mention them (older admin builds). */
export function touristExtras(body: any, kind: string, coords: [number, number], previous?: any): Extras {
  if (!isTouristPlace(kind)) return { arrivalLat: null, arrivalLng: null, supportRadiusKm: null };
  const keep = (key: string, column: string) => body?.[key] === undefined && previous ? previous[column] : body?.[key];
  const lat = optionalNumber(keep('arrivalLat', 'arrival_lat')), lng = optionalNumber(keep('arrivalLng', 'arrival_lng'));
  if ((lat === null) !== (lng === null)) throw new ApiError('Informe latitude e longitude do ponto de chegada, ou deixe os dois vazios.');
  if (lat !== null && lng !== null) {
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ApiError('Ponto de chegada inválido.');
    if (distanceBetweenKm(coords, [lat, lng]) > MAX_ARRIVAL_DISTANCE_KM)
      throw new ApiError(`O ponto de chegada deve ficar a até ${MAX_ARRIVAL_DISTANCE_KM} km da atração.`);
  }
  const radius = optionalNumber(keep('supportRadiusKm', 'support_radius_km'));
  if (radius !== null && !(SUPPORT_RADIUS_OPTIONS as readonly number[]).includes(radius))
    throw new ApiError(`Escolha um raio de apoio entre ${SUPPORT_RADIUS_OPTIONS.join(', ')} km.`);
  return { arrivalLat: lat, arrivalLng: lng, supportRadiusKm: radius };
}

export const supportRadius = (row: any) => Number(row?.support_radius_km) || DEFAULT_SUPPORT_RADIUS_KM;
/** Lodging and fuel are measured from where the car stops, when known. */
export const supportCenter = (row: any): [number, number] =>
  Number.isFinite(row?.arrival_lat) && Number.isFinite(row?.arrival_lng) ? [row.arrival_lat, row.arrival_lng] : [row.lat, row.lng];

export function travelSupportRows(db: FuelDatabase, destination: any) {
  const center = supportCenter(destination), radius = supportRadius(destination);
  return SUPPORT_KINDS.flatMap(kind => nearbyPlaceRows(db, [center], radius, { kind })
    .filter(row => row.id !== destination.id)
    .sort((a, b) => distanceBetweenKm(center, [a.lat, a.lng]) - distanceBetweenKm(center, [b.lat, b.lng]))
    .slice(0, SUPPORT_PER_KIND));
}

export function supportImportQuery([lat, lng]: [number, number], radiusKm: number): string {
  const around = `(around:${Math.round(radiusKm * 1000)},${lat},${lng})`;
  return `[out:json][timeout:20];(
    nwr${around}["tourism"~"^(hotel|motel|hostel|guest_house)$"]["name"];
    nwr${around}["amenity"="fuel"];
  );out center 300;`;
}

/** Imports real OSM lodging and fuel stations around a destination. Existing records,
 * including ones an admin edited or removed, are never overwritten. */
export async function importTravelSupport(db: FuelDatabase, destination: any, mapFetch: MapFetch) {
  const center = supportCenter(destination), radius = supportRadius(destination);
  let elements: any[];
  try {
    const response = await mapFetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
      method: 'POST', body: new URLSearchParams({ data: supportImportQuery(center, radius) }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(25_000)
    });
    if (!response.ok) throw Error();
    const data = await response.json() as { elements?: unknown; remark?: string };
    if (!Array.isArray(data.elements) || data.remark) throw Error();
    elements = data.elements.slice(0, 300);
  } catch {
    throw new ApiError('O mapa está indisponível para buscar hotéis e postos agora. Tente novamente.', 503);
  }
  const counts = { hotel: 0, inn: 0, fuel: 0, existing: 0 };
  const exists = db.prepare('SELECT id FROM stations WHERE id=?');
  const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,opening_hours,map_updated_at,kind,active,managed,description,website,phone)
    VALUES(?,?,?,?,?,?,?,?,?,1,0,'',?,?)`);
  const stamp = new Date().toISOString();
  runTransaction(db, () => {
    for (const element of elements) {
      const tags = element?.tags;
      if (!tags || ['no', 'private'].includes(tags.access) || tags.disused === 'yes' || tags.abandoned === 'yes') continue;
      if (!(tags.name || tags.brand || tags.operator)) continue;
      let place;
      try { place = parseMapPlace(element); } catch { continue; }
      if (!(SUPPORT_KINDS as readonly string[]).includes(place.kind)) continue;
      if (distanceBetweenKm(center, [place.lat, place.lng]) > radius) continue;
      const name = place.name.toLocaleLowerCase('pt-BR');
      if (exists.get(place.id) || nearbyPlaceRows(db, [[place.lat, place.lng]], 0.05, { kind: place.kind, includeInactive: true })
        .some(row => String(row.name).toLocaleLowerCase('pt-BR') === name)) { counts.existing++; continue; }
      insert.run(place.id, place.name, place.lat, place.lng, place.address, place.sourceUrl, place.openingHours || null, stamp, place.kind, place.website, place.phone);
      counts[place.kind as 'hotel' | 'inn' | 'fuel']++;
    }
  });
  return { ...counts, radiusKm: radius };
}
