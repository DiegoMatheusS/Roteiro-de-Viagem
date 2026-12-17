/** "Pelo caminho": fuel, food, lodging, sights and police along a trip.
 * Shared by the API (grouping, km along the route) and the app (stop order). */

export type Coordinates = [number, number];
export type RouteSupportGroup = 'fuel' | 'food' | 'sleep' | 'visit' | 'safety';

export const ROUTE_SUPPORT_GROUPS: { id: RouteSupportGroup; label: string; empty: string }[] = [
  { id: 'fuel', label: 'Abastecer', empty: 'Nenhum posto encontrado no caminho.' },
  { id: 'food', label: 'Comer', empty: 'Nenhum restaurante ou café encontrado no caminho.' },
  { id: 'sleep', label: 'Dormir', empty: 'Nenhum hotel ou pousada encontrado no caminho.' },
  { id: 'visit', label: 'Visitar', empty: 'Nenhuma atração encontrada no caminho.' },
  { id: 'safety', label: 'Segurança', empty: 'Nenhuma delegacia ou posto policial encontrado no caminho.' }
];

export const ROUTE_SUPPORT_KIND_LABELS: Record<string, string> = {
  fuel: 'Posto de combustível', restaurant: 'Restaurante', cafe: 'Café', hotel: 'Hotel', inn: 'Pousada',
  police: 'Polícia', waterfall: 'Cachoeira', lake: 'Lago', viewpoint: 'Mirante', park: 'Parque', square: 'Praça',
  museum: 'Museu', theatre: 'Teatro', scenic_road: 'Estrada cênica', tourist_street: 'Rua turística', bridge: 'Ponte',
  church: 'Igreja', landmark: 'Monumento', historic: 'Local histórico', beach: 'Praia', trail: 'Trilha',
  nature_reserve: 'Reserva natural', attraction: 'Atração'
};

export interface RouteSupportItem {
  id: string; name: string; kind: string; group: RouteSupportGroup;
  coords: Coordinates; address?: string; phone?: string;
  /** Distance driven from the start until the closest point of the route. */
  km: number;
  /** Straight-line distance from the route (or from the destination). */
  offRouteKm: number;
  nearDestination: boolean;
  /** Registered by the RUAVO team, not only imported from OpenStreetMap. */
  verified: boolean;
  /** A map record (stations table): it can be pinned and opened on the map. */
  onMap: boolean;
}

export interface RouteSupportResult {
  groups: Record<RouteSupportGroup, RouteSupportItem[]>;
  /** Parts of the route still being looked up on OpenStreetMap. */
  pending: boolean;
  mapUnavailable: boolean;
}

const KM_PER_DEGREE = 111.32;

export function distanceKm(a: Coordinates, b: Coordinates): number {
  const radians = Math.PI / 180;
  const dLat = (b[0] - a[0]) * radians, dLng = (b[1] - a[1]) * radians;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * radians) * Math.cos(b[0] * radians) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Drops points closer than `minKm` to the last kept one; keeps both ends. */
export function thinPath(points: Coordinates[], minKm = 0.5): Coordinates[] {
  if (points.length <= 2) return points.slice();
  const kept: Coordinates[] = [points[0]];
  for (let index = 1; index < points.length - 1; index++)
    if (distanceKm(kept[kept.length - 1], points[index]) >= minKm) kept.push(points[index]);
  kept.push(points[points.length - 1]);
  return kept;
}

export function cumulativeKm(path: Coordinates[]): number[] {
  const result = [0];
  for (let index = 1; index < path.length; index++) result.push(result[index - 1] + distanceKm(path[index - 1], path[index]));
  return result;
}

/** Closest point of the route segments [from, to) to `point`, in a local flat projection. */
export function projectOnRoute(path: Coordinates[], cumulative: number[], point: Coordinates, from = 0, to = path.length - 1) {
  let best = { km: 0, offKm: Infinity };
  if (path.length === 1) return { km: 0, offKm: distanceKm(path[0], point) };
  const cos = Math.cos(point[0] * Math.PI / 180);
  const start = Math.max(0, from), end = Math.min(path.length - 1, to);
  for (let index = start; index < end; index++) {
    const a = path[index], b = path[index + 1];
    const ax = (a[1] - point[1]) * cos * KM_PER_DEGREE, ay = (a[0] - point[0]) * KM_PER_DEGREE;
    const bx = (b[1] - point[1]) * cos * KM_PER_DEGREE, by = (b[0] - point[0]) * KM_PER_DEGREE;
    const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
    const x = ax + t * dx, y = ay + t * dy, off = Math.hypot(x, y);
    if (off < best.offKm) best = { km: cumulative[index] + t * (cumulative[index + 1] - cumulative[index]), offKm: off };
  }
  return best;
}

/** Order for a new stop: sorted by where each stop sits along the current route. */
export function orderStopsAlongRoute<T>(path: Coordinates[], stops: T[], coordsOf: (stop: T) => Coordinates | undefined): T[] {
  if (path.length < 2) return stops;
  const thin = thinPath(path, 0.2), cumulative = cumulativeKm(thin);
  return stops.map((stop, index) => {
    const coords = coordsOf(stop);
    return { stop, index, km: coords ? projectOnRoute(thin, cumulative, coords).km : Infinity };
  }).sort((a, b) => a.km - b.km || a.index - b.index).map(entry => entry.stop);
}

export function formatRouteSupportDistance(item: Pick<RouteSupportItem, 'km' | 'offRouteKm' | 'nearDestination'>): string {
  const number = (value: number) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(value);
  const off = item.offRouteKm < 0.1 ? 'na rota' : `a ${number(item.offRouteKm)} km da rota`;
  if (item.nearDestination) return item.offRouteKm < 0.1 ? 'No destino' : `Perto do destino · a ${number(item.offRouteKm)} km`;
  return `km ${Math.round(item.km)} · ${off}`;
}
