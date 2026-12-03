import type { Express } from 'express';
import type { FuelDatabase } from './db';
import { ApiError, asyncRoute, clientIp, validate } from './http';
import { nearbyPlaceRows, roadRoute, roadRoutingEndpoint, validateCoordinates, type Coordinates, type MapFetch } from './maps';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import { sampleRoutePath } from '../src/types/itinerary';
import type { NearbyPoliceStation, PoliceRoute } from '../src/types/policeRoute';

const SEARCH_RADIUS_KM = 50;
const MAX_CANDIDATES = 6;
const ROUTE_TIMEOUT_MS = 3_000;
const TABLE_TIMEOUT_MS = 1_000;
const MAX_ORIGIN_SNAP_KM = 0.5;
const MAX_STATION_SNAP_KM = 0.35;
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

async function nearestStationByRoad(origin: Coordinates, stations: Station[], mapFetch: MapFetch) {
  const endpoint = roadRoutingEndpoint('table', [origin, ...stations.map(station => station.coords)]);
  const destinations = stations.map((_, index) => index + 1).join(';');
  const response = await mapFetch(`${endpoint}?sources=0&destinations=${destinations}&annotations=distance`, {
    signal: AbortSignal.timeout(TABLE_TIMEOUT_MS), headers: { 'User-Agent': 'RoteiroDeViagem/1.0' }
  });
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

/** Fast SOS lookup: admin-managed police units by straight-line distance.
 * Database only, no routing provider, so it answers in milliseconds even when
 * the road router is slow or offline. Accepts a coarse GPS fix. */
export function nearestPoliceStations(db: FuelDatabase, origin: Coordinates, max = 3): NearbyPoliceStation[] {
  const names = new Intl.Collator('pt-BR', { sensitivity: 'base' });
  const result: NearbyPoliceStation[] = [];
  const ranked = nearbyPlaceRows(db, [origin], SEARCH_RADIUS_KM, { kind: 'police' })
    .filter(row => row.managed && row.active)
    .map(row => ({ row, distanceKm: distanceBetweenKm(origin, [row.lat, row.lng]) }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
  for (const { row, distanceKm } of ranked) {
    const coords = [row.lat, row.lng] as Coordinates;
    if (result.some(other => names.compare(other.name, row.name) === 0 &&
      distanceBetweenKm(other.coords, coords) < 0.05)) continue;
    result.push({ name: String(row.name), coords, distanceKm: Math.round(distanceKm * 10) / 10,
      address: typeof row.address === 'string' && row.address.trim() ? row.address.trim() : undefined,
      phone: typeof row.phone === 'string' && row.phone.trim() ? row.phone.trim() : undefined });
    if (result.length === max) break;
  }
  return result;
}

export function registerPoliceRoute(app: Express, db: FuelDatabase, mapFetch: MapFetch,
  limit: (key: string, max: number, ms: number) => void) {
  app.post('/api/sos/nearest-police', asyncRoute(async (req, res) => {
    const [origin] = validate(() => validateCoordinates([req.body?.originCoords], 1));
    limit(`sos-nearest-police:${clientIp(req)}`, 30, 60_000);
    res.json({ stations: nearestPoliceStations(db, origin) });
  }));
  app.post('/api/sos/police-route', asyncRoute(async (req, res) => {
    const [origin] = validate(() => validateCoordinates([req.body?.originCoords], 1));
    limit(`sos-police-route:${clientIp(req)}`, 6, 60_000);
    const stations = selectPoliceStations(db, origin);
    if (!stations.length) throw new ApiError('Nenhuma delegacia ou posto policial cadastrado na região.', 404);
    const nearest = await findPoliceRoute(origin, stations, mapFetch);
    if (!nearest) throw new ApiError('Não foi possível traçar uma rota por estrada até uma unidade policial cadastrada. Tente novamente.', 503);
    res.json(nearest);
  }));
}
