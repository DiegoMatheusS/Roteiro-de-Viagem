import type { Express } from 'express';
import type { FuelDatabase } from './db';
import { ApiError, asyncRoute, clientIp, validate } from './http';
import { nearbyPlaceRows, roadRoute, roadRoutingPath, validateCoordinates, type Coordinates, type MapFetch } from './maps';
import { fetchRouting } from './routing';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import { sampleRoutePath } from '../src/types/itinerary';
import type { NearbyPoliceStation, PoliceRoute } from '../src/types/policeRoute';
import { nearbyOsmPolice } from './osmPolice';

const SEARCH_RADIUS_KM = 50;
const MAX_CANDIDATES = 6;
const ROUTE_TIMEOUT_MS = 3_000;
const TABLE_TIMEOUT_MS = 1_000;
const MAX_ORIGIN_SNAP_KM = 0.5;
const MAX_STATION_SNAP_KM = 0.35;
type Station = PoliceRoute['station'];

/** Admin-managed active police units within the SOS radius, nearest first. */
function managedPoliceStations(db: FuelDatabase, origin: Coordinates): NearbyPoliceStation[] {
  return nearbyPlaceRows(db, [origin], SEARCH_RADIUS_KM, { kind: 'police' })
    .filter(row => row.managed && row.active)
    .map(row => ({ name: String(row.name), coords: [row.lat, row.lng] as Coordinates,
      distanceKm: distanceBetweenKm(origin, [row.lat, row.lng]),
      address: typeof row.address === 'string' && row.address.trim() ? row.address.trim() : undefined,
      phone: typeof row.phone === 'string' && row.phone.trim() ? row.phone.trim() : undefined }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

/** Managed units win. Only where the admin registered none within the radius,
 * public OpenStreetMap police facilities fill the gap (marked source 'osm'). */
async function policeCandidates(db: FuelDatabase, origin: Coordinates, mapFetch: MapFetch, max: number) {
  const names = new Intl.Collator('pt-BR', { sensitivity: 'base' });
  let ranked = managedPoliceStations(db, origin);
  if (!ranked.length) ranked = (await nearbyOsmPolice(db, origin, SEARCH_RADIUS_KM, mapFetch))
    .map(station => ({ ...station, distanceKm: distanceBetweenKm(origin, station.coords) }));
  const result: NearbyPoliceStation[] = [];
  for (const station of ranked) {
    if (result.some(other => names.compare(other.name, station.name) === 0 &&
      distanceBetweenKm(other.coords, station.coords) < 0.05)) continue;
    result.push(station);
    if (result.length === max) break;
  }
  return result;
}

async function selectPoliceStations(db: FuelDatabase, origin: Coordinates, mapFetch: MapFetch): Promise<Station[]> {
  return (await policeCandidates(db, origin, mapFetch, MAX_CANDIDATES))
    .map(({ name, coords, source }) => source ? { name, coords, source } : { name, coords });
}

async function nearestStationByRoad(origin: Coordinates, stations: Station[], mapFetch: MapFetch) {
  const path = roadRoutingPath('table', [origin, ...stations.map(station => station.coords)]);
  const destinations = stations.map((_, index) => index + 1).join(';');
  // The table is only a shortcut; a slow provider must not wait for a hedge.
  const response = await fetchRouting(`${path}?sources=0&destinations=${destinations}&annotations=distance`, mapFetch,
    { signal: AbortSignal.timeout(TABLE_TIMEOUT_MS) }, { hedgeMs: TABLE_TIMEOUT_MS });
  if (!response.ok) return null;
  const table = await response.json() as {
    code?: string;
    distances?: (number | null)[][];
    sources?: { distance?: number }[];
    destinations?: { distance?: number }[];
  };
  const distances = table.distances?.[0];
  const originSnap = table.sources?.[0]?.distance;
  if (table.code !== 'Ok' || !Array.isArray(distances) || distances.length !== stations.length ||
      typeof originSnap !== 'number' || !(originSnap >= 0 && originSnap <= MAX_ORIGIN_SNAP_KM * 1000) ||
      table.destinations?.length !== stations.length) return null;
  let closest: Station | null = null;
  let shortestMeters = Infinity;
  for (const [index, distance] of distances.entries()) {
    const stationSnap = table.destinations[index]?.distance;
    if (typeof distance !== 'number' || !(distance >= 0 && distance < shortestMeters) ||
        typeof stationSnap !== 'number' || !(stationSnap >= 0 && stationSnap <= MAX_STATION_SNAP_KM * 1000)) continue;
    closest = stations[index];
    shortestMeters = distance;
  }
  return closest;
}

async function findPoliceRoute(origin: Coordinates, stations: Station[], mapFetch: MapFetch) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(ROUTE_TIMEOUT_MS)]);
  const boundedFetch: MapFetch = (url, options) => mapFetch(url, {
    ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal
  });
  const findRoute = async (station: Station): Promise<PoliceRoute | null> => {
    if (signal.aborted) return null;
    const road = await roadRoute([origin, station.coords], boundedFetch, true, { withSteps: false });
    const path = road.geometry;
    if (!path || distanceBetweenKm(path[0], origin) > MAX_ORIGIN_SNAP_KM ||
        distanceBetweenKm(path[path.length - 1], station.coords) > MAX_STATION_SNAP_KM) return null;
    return { station, distanceKm: road.distanceKm, routePath: sampleRoutePath(path, 2500) };
  };
  const pending = new Map<Station, Promise<PoliceRoute | null>>();
  const routeFor = (station: Station) => {
    const existing = pending.get(station);
    if (existing) return existing;
    const route = findRoute(station).catch(() => null);
    pending.set(station, route);
    return route;
  };
  try {
    // While the table compares road distances, start the route for the closest straight-line candidate.
    const firstRoute = routeFor(stations[0]);
    if (stations.length === 1) return await firstRoute;
    const nearest = await nearestStationByRoad(origin, stations, boundedFetch).catch(() => null);
    if (nearest) {
      const route = await routeFor(nearest);
      if (route) return route;
    }
    // The table may be unavailable or its selected route may fail validation.
    const routes = (await Promise.all(stations.map(routeFor))).filter(route => route !== null);
    return routes.sort((a, b) => a.distanceKm - b.distanceKm)[0] ?? null;
  } finally {
    controller.abort();
  }
}

/** Fast SOS lookup by straight-line distance, with no routing provider involved.
 * Admin-managed units come from the database in milliseconds; only where none
 * exists within the radius it consults the cached OpenStreetMap fallback. */
export async function nearestPoliceStations(db: FuelDatabase, origin: Coordinates, mapFetch: MapFetch,
  max = 3): Promise<NearbyPoliceStation[]> {
  return (await policeCandidates(db, origin, mapFetch, max))
    .map(station => ({ ...station, distanceKm: Math.round(station.distanceKm * 10) / 10 }));
}

export function registerPoliceRoute(app: Express, db: FuelDatabase, mapFetch: MapFetch,
  limit: (key: string, max: number, ms: number) => void) {
  app.post('/api/sos/nearest-police', asyncRoute(async (req, res) => {
    const [origin] = validate(() => validateCoordinates([req.body?.originCoords], 1));
    limit(`sos-nearest-police:${clientIp(req)}`, 30, 60_000);
    res.json({ stations: await nearestPoliceStations(db, origin, mapFetch) });
  }));
  app.post('/api/sos/police-route', asyncRoute(async (req, res) => {
    const [origin] = validate(() => validateCoordinates([req.body?.originCoords], 1));
    limit(`sos-police-route:${clientIp(req)}`, 6, 60_000);
    const stations = await selectPoliceStations(db, origin, mapFetch);
    if (!stations.length) throw new ApiError('Nenhuma delegacia ou posto policial encontrado na região.', 404);
    const nearest = await findPoliceRoute(origin, stations, mapFetch);
    if (!nearest) throw new ApiError('Não foi possível traçar uma rota por estrada até uma unidade policial. Tente novamente.', 503);
    res.json(nearest);
  }));
}
