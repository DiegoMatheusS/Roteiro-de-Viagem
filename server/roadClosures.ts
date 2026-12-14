import type { Express } from 'express';
import { ApiError, asyncRoute, clientIp } from './http';
import { roadRoute, type Coordinates, type MapFetch, type RouteAvoid } from './maps';
import type { CachedRoad } from './routeCache';
import type { TrafficOptions } from './trafficCore';
import type { RoadAlertViewport } from '../src/hooks/useViewportRoadAlerts';
import {
  ROAD_CLOSED_CODE, ROAD_CLOSURE_MESSAGE, ROAD_CLOSURE_REFRESH_MS, boundsOfRoadPath,
  findBlockingRoadClosure, roadClosureState, roadClosureViewport, type RoadClosure
} from '../src/services/roadClosures';

const CELL_SIZE = 0.5;
const MAX_ROUTE_CELLS = 8;
const MAX_CACHE_CELLS = 64;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_VERTICES = 2000;
const EMPTY = { available: false, closures: [] as RoadClosure[] };

function incidentDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function closureFromIncident(incident: any, time: number): RoadClosure | null {
  const properties = incident?.properties;
  const coordinates = incident?.geometry?.coordinates;
  if (properties?.iconCategory !== 'roadClosed' ||
    !['present', 'future'].includes(properties.timeValidity) ||
    typeof properties.id !== 'string' || !properties.id || properties.id.length > 200 ||
    incident?.geometry?.type !== 'LineString' || !Array.isArray(coordinates) ||
    coordinates.length < 2 || coordinates.length > MAX_VERTICES ||
    !coordinates.every(point => Array.isArray(point) && point.length >= 2 &&
      Number.isFinite(point[0]) && Math.abs(point[0]) <= 180 &&
      Number.isFinite(point[1]) && Math.abs(point[1]) <= 90)) return null;
  const startsAt = incidentDate(properties.startTime);
  const endsAt = incidentDate(properties.endTime);
  if ((properties.startTime != null && !startsAt) || (properties.endTime != null && !endsAt) ||
    (properties.timeValidity === 'future' && (!startsAt || properties.probabilityOfOccurrence !== 'certain')) ||
    (startsAt && endsAt && startsAt >= endsAt)) return null;
  const labels = [properties.from, properties.to].filter((value): value is string => typeof value === 'string' && !!value.trim());
  const path = coordinates.map(([lon, lat]): Coordinates => [lat, lon]);
  if (path.every(point => point[0] === path[0][0] && point[1] === path[0][1])) return null;
  const closure = { id: properties.id, path, title: [...new Set(labels)].join(' – ').slice(0, 180), startsAt, endsAt };
  return roadClosureState(closure, time) === 'expired' ? null : closure;
}

function cellsIn(bounds: RoadAlertViewport): string[] {
  const cells: string[] = [];
  for (let row = Math.floor(bounds.south / CELL_SIZE); row <= Math.floor(bounds.north / CELL_SIZE); row++) {
    for (let col = Math.floor(bounds.west / CELL_SIZE); col <= Math.floor(bounds.east / CELL_SIZE); col++) {
      if (row >= -180 && row < 180 && col >= -360 && col < 360) cells.push(`${row},${col}`);
    }
  }
  return cells;
}

function routeCells(paths: readonly Coordinates[][]) {
  const combined = boundsOfRoadPath(paths.flat());
  if (combined.north - combined.south <= CELL_SIZE && combined.east - combined.west <= CELL_SIZE)
    return cellsIn({ south: combined.south - 0.001, north: combined.north + 0.001, west: combined.west - 0.001, east: combined.east + 0.001 }).slice(0, MAX_ROUTE_CELLS);

  // Use the corridor on long trips, with a per-calculation cap on provider calls.
  const cells = new Set<string>();
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const [lat, lon] = path[i - 1], [nextLat, nextLon] = path[i];
      const count = Math.max(1, Math.ceil(Math.max(Math.abs(nextLat - lat), Math.abs(nextLon - lon)) / CELL_SIZE));
      for (let part = 0; part < count; part++) {
        const a = part / count, b = (part + 1) / count;
        const area = boundsOfRoadPath([[lat + (nextLat - lat) * a, lon + (nextLon - lon) * a],
          [lat + (nextLat - lat) * b, lon + (nextLon - lon) * b]]);
        for (const cell of cellsIn(area)) cells.add(cell);
      }
    }
  }
  const all = [...cells];
  if (all.length <= MAX_ROUTE_CELLS) return all;
  return Array.from({ length: MAX_ROUTE_CELLS }, (_, i) =>
    all[Math.round(i * (all.length - 1) / (MAX_ROUTE_CELLS - 1))]);
}

async function readIncidents(response: Response): Promise<unknown[]> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error('Interdições indisponíveis.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Resposta de interdições muito grande.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(payload?.incidents)) throw new Error('Resposta de interdições inválida.');
  return payload.incidents;
}

export function createRoadClosureService({
  fetcher = fetch, key = () => process.env.TOMTOM_TRAFFIC_API_KEY || '', clock = Date.now
}: TrafficOptions = {}) {
  const cache = new Map<string, { expires: number; closures: RoadClosure[] }>();
  const pending = new Map<string, Promise<RoadClosure[] | null>>();
  let retryAt = 0;
  async function loadCell(cell: string) {
    const cached = cache.get(cell);
    if (cached && cached.expires > clock()) return cached.closures;
    if (pending.has(cell)) return pending.get(cell)!;
    const apiKey = key().trim();
    if (!apiKey || clock() < retryAt || pending.size >= 16) return null;
    const task = (async () => {
      try {
        await Promise.resolve();
        const [row, col] = cell.split(',').map(Number);
        const query = new URLSearchParams({
          bbox: [col, row, col + 1, row + 1].map(value => value * CELL_SIZE).join(','),
          iconCategories: 'roadClosed', timeValidity: 'present,future'
        });
        const response = await fetcher(`https://api.tomtom.com/maps/orbis/traffic/incidents/details?${query}`, {
          headers: {
            'TomTom-Api-Key': apiKey, 'TomTom-Api-Version': '2', 'Accept-Language': 'pt-BR',
            Accept: 'application/json',
            Attributes: 'incidents(geometry(type,coordinates),properties(id,iconCategory,startTime,endTime,from,to,timeValidity,probabilityOfOccurrence))'
          },
          signal: AbortSignal.timeout(3500), redirect: 'manual'
        });
        const incidents = await readIncidents(response);
        const time = clock();
        const closures = incidents.map(incident => closureFromIncident(incident, time))
          .filter((incident): incident is RoadClosure => incident !== null);
        cache.delete(cell);
        if (cache.size >= MAX_CACHE_CELLS) cache.delete(cache.keys().next().value!);
        cache.set(cell, { expires: time + ROAD_CLOSURE_REFRESH_MS, closures });
        return closures;
      } catch {
        retryAt = clock() + ROAD_CLOSURE_REFRESH_MS;
        return null;
      } finally {
        pending.delete(cell);
      }
    })();
    pending.set(cell, task);
    return task;
  }

  async function readCells(cells: string[]) {
    if (!cells.length || !key().trim()) return EMPTY;
    const results = await Promise.all(cells.map(loadCell));
    const unique = new Map<string, RoadClosure>();
    for (const result of results) {
      for (const closure of result || []) {
        if (roadClosureState(closure, clock()) !== 'expired') unique.set(closure.id, closure);
      }
    }
    return { available: results.some(result => result !== null), closures: [...unique.values()] };
  }

  return {
    async viewport(bounds: RoadAlertViewport) {
      const result = await readCells(cellsIn(bounds));
      return { ...result, closures: result.closures.filter(closure => {
        const path = boundsOfRoadPath(closure.path);
        return path.north >= bounds.south && path.south <= bounds.north && path.east >= bounds.west && path.west <= bounds.east;
      }) };
    },
    async alongRoutes(paths: readonly Coordinates[][]) {
      if (!key().trim() || !paths.length) return [];
      const { closures } = await readCells(routeCells(paths));
      return closures;
    }
  };
}

export type RoadClosureService = ReturnType<typeof createRoadClosureService>;

export function registerRoadClosureRoutes(app: Express, service: RoadClosureService, limit: (key: string, max: number, window: number) => void) {
  app.get('/api/traffic/closures', asyncRoute(async (req, res) => {
    limit(`road-closures:${clientIp(req)}`, 40, 60_000);
    const number = (value: unknown) => typeof value === 'string' && value.trim() ? Number(value) : NaN;
    const bounds = roadClosureViewport({
      south: number(req.query.south), north: number(req.query.north),
      west: number(req.query.west), east: number(req.query.east)
    });
    if (!bounds) throw new ApiError('Área de interdições inválida.');
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json(await service.viewport(bounds));
  }));
}

export function closedRoadError() {
  return new ApiError(ROAD_CLOSURE_MESSAGE, 422, ROAD_CLOSED_CODE);
}

export async function avoidClosedRoads(
  road: CachedRoad, points: Coordinates[], fetcher: MapFetch, service: RoadClosureService, avoid?: RouteAvoid
): Promise<CachedRoad> {
  if (!road.geometry) return road;
  const closures = await service.alongRoutes([road.geometry]);
  if (!findBlockingRoadClosure(road.geometry, closures)) return road;
  try {
    return await roadRoute(points, fetcher, true, {
      avoid: road.avoidIgnored ? undefined : avoid,
      acceptAlternative: async geometry => !findBlockingRoadClosure(geometry, closures) &&
        !findBlockingRoadClosure(geometry, await service.alongRoutes([geometry]))
    });
  } catch {
    throw closedRoadError();
  }
}
