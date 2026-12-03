import { MUNICIPAL_SEATS } from './municipalityCatalog';
import { distanceBetweenKm } from '../src/services/gpsTracking';
import type { Coordinates } from './maps';

export type StreetLookup = { street: string; city: string; uf: string; distanceMeters: number | null };

const STATES: Record<number, string> = {
  11:'RO',12:'AC',13:'AM',14:'RR',15:'PA',16:'AP',17:'TO',21:'MA',22:'PI',23:'CE',24:'RN',
  25:'PB',26:'PE',27:'AL',28:'SE',29:'BA',31:'MG',32:'ES',33:'RJ',35:'SP',41:'PR',42:'SC',
  43:'RS',50:'MS',51:'MT',52:'GO',53:'DF'
};
export const STREET_RADIUS_METERS = 80;

/** Named roads around the admin's point plus the municipality and state areas that contain it. */
export function streetLookupQuery([lat, lng]: Coordinates): string {
  return `[out:json][timeout:8];
    way(around:${STREET_RADIUS_METERS},${lat},${lng})["highway"]["name"];out tags geom 20;
    is_in(${lat},${lng})->.a;area.a["boundary"="administrative"]["admin_level"~"^(4|8)$"];out tags;`;
}

// Planar distance on a local projection: precise enough at street scale.
function metersToSegment(point: Coordinates, a: Coordinates, b: Coordinates): number {
  const k = Math.cos(point[0] * Math.PI / 180) * 111_320;
  const ax = (a[1] - point[1]) * k, ay = (a[0] - point[0]) * 110_540;
  const bx = (b[1] - point[1]) * k, by = (b[0] - point[0]) * 110_540;
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function nearestSeat(point: Coordinates) {
  let best: typeof MUNICIPAL_SEATS[number] | undefined, bestKm = Infinity;
  for (const row of MUNICIPAL_SEATS) {
    const km = distanceBetweenKm(point, [row[2], row[3]]);
    if (km < bestKm) { best = row; bestKm = km; }
  }
  return best && bestKm <= 60 ? { city: best[1], uf: STATES[Math.floor(best[0] / 100000)] } : { city: '', uf: '' };
}

/** Picks the named road closest to the point. Never invents a street: an empty name means "type it". */
export function parseStreetLookup(elements: unknown, point: Coordinates): StreetLookup {
  let street = '', distance = Infinity, city = '', uf = '';
  for (const element of Array.isArray(elements) ? elements : []) {
    const tags = element?.tags;
    if (!tags || typeof tags !== 'object') continue;
    if (element.type === 'area') {
      if (tags.admin_level === '8' && typeof tags.name === 'string') city = tags.name.trim().slice(0, 90);
      const iso = typeof tags['ISO3166-2'] === 'string' ? tags['ISO3166-2'] : '';
      if (tags.admin_level === '4' && /^BR-[A-Z]{2}$/.test(iso)) uf = iso.slice(3);
      continue;
    }
    if (element.type !== 'way' || typeof tags.name !== 'string' || !tags.name.trim() || !Array.isArray(element.geometry)) continue;
    const nodes = element.geometry.filter((node: any) => Number.isFinite(node?.lat) && Number.isFinite(node?.lon))
      .map((node: any) => [node.lat, node.lon] as Coordinates);
    for (let index = 0; index < nodes.length; index++) {
      const meters = metersToSegment(point, nodes[index], nodes[Math.min(index + 1, nodes.length - 1)]);
      if (meters < distance) { distance = meters; street = tags.name.trim().slice(0, 150); }
    }
  }
  if (!city || !uf) {
    const seat = nearestSeat(point);
    city ||= seat.city; uf ||= seat.uf;
  }
  return { street, city, uf, distanceMeters: Number.isFinite(distance) ? Math.round(distance) : null };
}
