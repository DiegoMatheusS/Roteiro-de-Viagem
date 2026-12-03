import type { RoadAlertViewport } from '../hooks/useViewportRoadAlerts';

type Coordinates = [number, number];

export interface RoadClosure {
  id: string;
  path: Coordinates[];
  title: string;
  startsAt: string | null;
  endsAt: string | null;
}

export const ROAD_CLOSED_CODE = 'ROAD_CLOSED';
export const ROAD_CLOSURE_MESSAGE = 'Há uma interdição na rota. Nenhum desvio rodoviário foi confirmado.';
export const ROAD_CLOSURE_REFRESH_MS = 60_000;
const METERS_PER_DEGREE = 111_195;
const MATCH_METERS = 12;

export function roadClosureState(closure: RoadClosure, now = Date.now()) {
  if (closure.endsAt && Date.parse(closure.endsAt) <= now) return 'expired';
  return closure.startsAt && Date.parse(closure.startsAt) > now ? 'scheduled' : 'active';
}

export function roadClosureViewport(view: RoadAlertViewport | null): RoadAlertViewport | null {
  if (!view || ![view.south, view.north, view.west, view.east].every(Number.isFinite) ||
    view.south < -90 || view.north > 90 || view.west < -180 || view.east > 180 ||
    view.north <= view.south || view.east <= view.west) return null;
  // Outward rounding avoids refetching on small pans or every GPS sample.
  const bounds = {
    south: Math.floor(view.south * 100) / 100,
    north: Math.ceil(view.north * 100) / 100,
    west: Math.floor(view.west * 100) / 100,
    east: Math.ceil(view.east * 100) / 100
  };
  return bounds.north - bounds.south <= 0.250001 && bounds.east - bounds.west <= 0.250001 ? bounds : null;
}

export function boundsOfRoadPath(path: readonly Coordinates[]): RoadAlertViewport {
  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity;
  for (const [lat, lon] of path) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { south, north, west, east };
}

/** Match an overlapping stretch of pavement. A nearby point or a crossing
 * alone is insufficient to exclude an otherwise usable street. */
function overlapsClosedSegment(a: Coordinates, b: Coordinates, c: Coordinates, d: Coordinates, lonScale: number) {
  const dx = (b[1] - a[1]) * lonScale, dy = (b[0] - a[0]) * METERS_PER_DEGREE;
  const length = Math.hypot(dx, dy);
  const cx = (c[1] - a[1]) * lonScale, cy = (c[0] - a[0]) * METERS_PER_DEGREE;
  const ex = (d[1] - a[1]) * lonScale, ey = (d[0] - a[0]) * METERS_PER_DEGREE;
  const closedLength = Math.hypot(ex - cx, ey - cy);
  if (length < 2 || closedLength < 2 ||
    Math.abs(dx * (ex - cx) + dy * (ey - cy)) < 0.94 * length * closedLength) return false;

  const start = (cx * dx + cy * dy) / length;
  const end = (ex * dx + ey * dy) / length;
  const lower = Math.max(0, Math.min(start, end));
  const upper = Math.min(length, Math.max(start, end));
  if (upper - lower < Math.min(12, length * 0.6, closedLength * 0.6)) return false;
  const offsetStart = (cx * dy - cy * dx) / length;
  const offsetEnd = (ex * dy - ey * dx) / length;
  const offsetAt = (position: number) => offsetStart + (offsetEnd - offsetStart) * (position - start) / (end - start);
  return Math.abs(offsetAt(lower)) <= MATCH_METERS && Math.abs(offsetAt(upper)) <= MATCH_METERS;
}

export function findBlockingRoadClosure(path: readonly Coordinates[], closures: readonly RoadClosure[], now = Date.now()) {
  if (path.length < 2 || !closures.length) return null;
  const routeBounds = boundsOfRoadPath(path);
  const latMargin = MATCH_METERS / METERS_PER_DEGREE;
  for (const closure of closures) {
    if (roadClosureState(closure, now) !== 'active') continue;
    const bounds = boundsOfRoadPath(closure.path);
    const lonScale = METERS_PER_DEGREE * Math.max(0.01, Math.cos((bounds.south + bounds.north) * Math.PI / 360));
    const lonMargin = MATCH_METERS / lonScale;
    if (routeBounds.north < bounds.south - latMargin || routeBounds.south > bounds.north + latMargin ||
      routeBounds.east < bounds.west - lonMargin || routeBounds.west > bounds.east + lonMargin) continue;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const south = Math.min(a[0], b[0]) - latMargin, north = Math.max(a[0], b[0]) + latMargin;
      const west = Math.min(a[1], b[1]) - lonMargin, east = Math.max(a[1], b[1]) + lonMargin;
      if (south > bounds.north || north < bounds.south || west > bounds.east || east < bounds.west) continue;
      for (let j = 1; j < closure.path.length; j++) {
        const c = closure.path[j - 1], d = closure.path[j];
        if ((c[0] < south && d[0] < south) || (c[0] > north && d[0] > north) ||
          (c[1] < west && d[1] < west) || (c[1] > east && d[1] > east)) continue;
        if (overlapsClosedSegment(a, b, c, d, lonScale)) return closure;
      }
    }
  }
  return null;
}
