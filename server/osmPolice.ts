import type { FuelDatabase } from './db';
import type { Coordinates, MapFetch } from './maps';
import { distanceBetweenKm } from '../src/services/gpsTracking';

/** Public OpenStreetMap police facilities, used by SOS only where the admin
 * registered no unit within the search radius. Results are cached per grid
 * cell, so each region costs one Overpass query per month at most. */
export interface OsmPoliceStation {
  name: string;
  coords: Coordinates;
  address?: string;
  phone?: string;
  source: 'osm';
}

const CELL_DEGREES = 0.1; // ~11 km; the cell half-diagonal is below 8 km.
const CELL_MARGIN_KM = 8;
const FRESH_MS = 30 * 86_400_000;
const EMPTY_FRESH_MS = 7 * 86_400_000;
const CACHE_KEEP_MS = 180 * 86_400_000;
const OVERPASS_TIMEOUT_MS = 20_000;
/** SOS answers within the app's 5 s budget; a slower Overpass keeps running and fills the cache. */
const WAIT_MS = 3_500;
const MAX_STATIONS = 200;
const pending = new Map<string, Promise<OsmPoliceStation[] | null>>();

function cellOf([lat, lng]: Coordinates) {
  const snap = (value: number) => Math.round(value / CELL_DEGREES) * CELL_DEGREES;
  const center: Coordinates = [snap(lat), snap(lng)];
  return { key: `${center[0].toFixed(1)},${center[1].toFixed(1)}`, center };
}

function clean(value: unknown, max: number) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

export function parseOverpassPolice(payload: unknown): OsmPoliceStation[] {
  const elements = (payload as { elements?: unknown })?.elements;
  if (!Array.isArray(elements)) throw new Error('Resposta de mapas inválida.');
  const stations: OsmPoliceStation[] = [];
  for (const element of elements) {
    const tags = element?.tags;
    if (!tags || tags.amenity !== 'police') continue;
    const lat = element.lat ?? element.center?.lat;
    const lng = element.lon ?? element.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const name = clean(tags.name, 150) || clean(tags.official_name, 150) || clean(tags.operator, 150) || 'Posto policial';
    const street = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(', ');
    const address = clean([street, tags['addr:city']].filter(Boolean).join(' - '), 250);
    const phone = clean(tags.phone, 40) || clean(tags['contact:phone'], 40);
    stations.push({ name, coords: [lat, lng], source: 'osm',
      ...(address ? { address } : {}), ...(phone ? { phone } : {}) });
    if (stations.length === MAX_STATIONS) break;
  }
  return stations;
}

async function queryOverpass(db: FuelDatabase, key: string, center: Coordinates, radiusKm: number, mapFetch: MapFetch) {
  const radiusMeters = Math.round((radiusKm + CELL_MARGIN_KM) * 1000);
  const query = `[out:json][timeout:15];nwr["amenity"="police"](around:${radiusMeters},${center[0]},${center[1]});out center ${MAX_STATIONS};`;
  try {
    const response = await mapFetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
      method: 'POST', body: new URLSearchParams({ data: query }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'RoteiroDeViagem/1.0' },
      signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS)
    });
    if (!response.ok) return null;
    const stations = parseOverpassPolice(await response.json());
    try {
      db.prepare(`INSERT INTO osm_police_cache(cell,stations_json,updated_at) VALUES(?,?,?)
        ON CONFLICT(cell) DO UPDATE SET stations_json=excluded.stations_json,updated_at=excluded.updated_at`)
        .run(key, JSON.stringify(stations), new Date().toISOString());
      // Cells nobody asked about for months are dropped, so the table does not
      // grow forever; a stale cell is still served while it is kept (fallback).
      db.prepare('DELETE FROM osm_police_cache WHERE updated_at < ?')
        .run(new Date(Date.now() - CACHE_KEEP_MS).toISOString());
    } catch { /* a full volume must not hide the stations just found */ }
    return stations;
  } catch {
    return null;
  }
}

function cached(db: FuelDatabase, key: string) {
  const row = db.prepare('SELECT stations_json,updated_at FROM osm_police_cache WHERE cell=?')
    .get(key) as { stations_json: string; updated_at: string } | undefined;
  if (!row) return null;
  try {
    const stations = JSON.parse(row.stations_json) as OsmPoliceStation[];
    if (!Array.isArray(stations)) return null;
    const age = Date.now() - Date.parse(row.updated_at);
    return { stations, fresh: age >= 0 && age <= (stations.length ? FRESH_MS : EMPTY_FRESH_MS) };
  } catch { return null; }
}

export async function nearbyOsmPolice(db: FuelDatabase, origin: Coordinates, radiusKm: number,
  mapFetch: MapFetch, { waitMs = WAIT_MS }: { waitMs?: number } = {}): Promise<OsmPoliceStation[]> {
  const { key, center } = cellOf(origin);
  const stored = cached(db, key);
  let stations = stored?.fresh ? stored.stations : null;
  if (!stations) {
    let lookup = pending.get(key);
    if (!lookup) {
      lookup = queryOverpass(db, key, center, radiusKm, mapFetch).finally(() => pending.delete(key));
      pending.set(key, lookup);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); });
    stations = await Promise.race([lookup, timeout]).finally(() => clearTimeout(timer));
    // An outdated list is better than nothing in an emergency.
    stations ??= stored?.stations ?? [];
  }
  return stations
    .filter(station => Array.isArray(station?.coords) && distanceBetweenKm(origin, station.coords) <= radiusKm)
    .sort((a, b) => distanceBetweenKm(origin, a.coords) - distanceBetweenKm(origin, b.coords));
}
