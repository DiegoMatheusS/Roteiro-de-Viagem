import { distanceBetweenKm } from './gpsTracking';
import type { RoadAlert } from '../types/roadAlerts';
import {radarMatchesDirection} from './radarDirection';

type Coordinates = [number, number];

/** Haversine length of every route segment, computed once per path. The scans
 * below run on each GPS fix over routes of tens of thousands of vertices and
 * used to repeat the trigonometry per segment, per alert, per render. Paths are
 * replaced, never edited in place; the length and end-point guard rebuilds the
 * table if one ever is. */
interface SegmentTable { length: number; first: number; last: number; km: Float64Array; total: number }
const segmentTables = new WeakMap<Coordinates[], SegmentTable>();
function segmentTable(route: Coordinates[]): SegmentTable {
  const length = route.length;
  const first = route[0]?.[0] as number, last = route[length - 1]?.[0] as number;
  const cached = segmentTables.get(route);
  if (cached && cached.length === length && cached.first === first && cached.last === last) return cached;
  const km = new Float64Array(length);
  let total = 0;
  for (let i = 1; i < length; i++) { km[i] = distanceBetweenKm(route[i - 1], route[i]); total += km[i]; }
  const table = { length, first, last, km, total };
  segmentTables.set(route, table);
  return table;
}

/** Alerts are only reported within 3 km ahead of the driver, and the route
 * distance between two points is never shorter than the straight line between
 * their projections. Allowing for the 0.4 km and 0.35 km lateral tolerances,
 * anything farther than this straight-line radius cannot qualify. */
const ALERT_SEARCH_RADIUS_KM = 4;

function nearestProgress(point: Coordinates, route: Coordinates[], expectedKm = 0, direction?:number|null) {
  const { km } = segmentTable(route);
  let accumulated = 0, bestDistance = Infinity, bestAlong = 0, bestScore = Infinity;
  const factor = Math.max(0.01, Math.abs(Math.cos(point[0] * Math.PI / 180)));
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i];
    const ax = (point[1] - a[1]) * 111.195 * factor;
    const ay = (point[0] - a[0]) * 111.195;
    const dx = (b[1] - a[1]) * 111.195 * factor;
    const dy = (b[0] - a[0]) * 111.195;
    const fraction = Math.max(0, Math.min(1, (ax * dx + ay * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    const distance = Math.hypot(ax - fraction * dx, ay - fraction * dy);
    const segmentLength = km[i];
    const along = accumulated + fraction * segmentLength;
    // Different legs of a circular journey can cross the same coordinate.
    const score = distance + Math.abs(along - expectedKm) * 0.08;
    if (score < bestScore&&radarMatchesDirection(direction,a,b)) { bestScore = score; bestDistance = distance; bestAlong = along; }
    accumulated += segmentLength;
  }
  return { distanceKm: bestDistance, alongKm: bestAlong };
}
/** Speed cameras are announced late on purpose: a banner 1.7 km early is
 * noise. Normal driving gets 300 m; above the fast-driving speed, 600 m. */
export const RADAR_ALERT_DISTANCE_KM = 0.3;
export const RADAR_ALERT_FAST_DISTANCE_KM = 0.6;
/** At or above this GPS speed the driver counts as "correndo". */
export const RADAR_ALERT_FAST_SPEED_KMH = 80;
/** Other alerts (accidents, potholes, closures…) keep the 3 km look-ahead. */
const ROAD_ALERT_AHEAD_KM = 3;
/** A speed camera the car has already passed is not "logo à frente". Only a
 * short margin for GPS lag; other alerts keep 150 m (a hazard area). */
export const RADAR_PASSED_TOLERANCE_KM = 0.02;
const ROAD_ALERT_PASSED_TOLERANCE_KM = 0.15;

export interface UpcomingRoadAlertOptions {
  /** Current GPS speed. Unknown speed uses the normal 300 m distance. */
  speedKmH?: number | null;
  /** Alert already on screen. A radar that was announced at 600 m stays
   * visible if the driver slows down below the fast speed before reaching it. */
  shownAlertId?: string | null;
}

export function radarAlertDistanceKm(speedKmH?: number | null): number {
  return typeof speedKmH === 'number' && Number.isFinite(speedKmH) && speedKmH >= RADAR_ALERT_FAST_SPEED_KMH
    ? RADAR_ALERT_FAST_DISTANCE_KM : RADAR_ALERT_DISTANCE_KM;
}

function alertAheadLimitKm(alert: RoadAlert, options: UpcomingRoadAlertOptions): number {
  if (alert.kind !== 'speed_camera') return ROAD_ALERT_AHEAD_KM;
  if (options.shownAlertId && options.shownAlertId === alert.id) return RADAR_ALERT_FAST_DISTANCE_KM;
  return radarAlertDistanceKm(options.speedKmH);
}

export function upcomingRoadAlert(
  alerts: RoadAlert[], route: Coordinates[], position?: Coordinates, travelledKm = 0,
  totalKm = 0, currentTime = Date.now(), options: UpcomingRoadAlertOptions = {}
): { alert: RoadAlert; distanceKm: number } | null {
  if (!position || route.length < 2) return null;
  const routeLength = segmentTable(route).total;
  const expected = totalKm > 0 ? Math.min(1, travelledKm / totalKm) * routeLength : 0;
  const user = nearestProgress(position, route, expected);
  if (user.distanceKm > 0.4) return null;
  const upcoming = alerts
    .filter(alert => Date.parse(alert.expiresAt) > currentTime &&
      distanceBetweenKm(position, [alert.lat, alert.lng]) <= ALERT_SEARCH_RADIUS_KM)
    .map(alert => {
      const found = nearestProgress([alert.lat, alert.lng], route, expected + 1,
        alert.source?alert.directionDegrees:null);
      return { alert, distanceKm: found.alongKm - user.alongKm, lateralKm: found.distanceKm };
    })
    .filter(item => item.lateralKm <= (item.alert.source?0.08:0.35) && item.distanceKm >= -(item.alert.kind === 'speed_camera'
        ? RADAR_PASSED_TOLERANCE_KM : ROAD_ALERT_PASSED_TOLERANCE_KM) &&
      item.distanceKm <= alertAheadLimitKm(item.alert, options))
    .sort((a,b) => a.distanceKm - b.distanceKm);
  return upcoming[0] ? { alert: upcoming[0].alert, distanceKm: Math.max(0, upcoming[0].distanceKm) } : null;
}
