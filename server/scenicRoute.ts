/** Rules for the "Rota cênica" alternatives offered next to the fastest route. */

/** Places the car drives along or over, not a stop: a famous street, a bridge, a scenic road. */
export const PASS_THROUGH_KINDS = new Set(['tourist_street', 'bridge', 'scenic_road']);
export const SCENIC_KINDS = new Set(['waterfall', 'viewpoint', 'peak', 'lighthouse', 'museum', 'park', 'attraction', 'historic', 'nature_reserve', 'beach',
  'church', 'landmark', ...PASS_THROUGH_KINDS]);
const WEIGHTS: Record<string, number> = {
  waterfall: 11, viewpoint: 10, beach: 10, nature_reserve: 9,
  historic: 8, museum: 8, church: 7, landmark: 7, attraction: 7, park: 6
};
/** Passing through must stay on the way: at most this far from the fastest route. */
export const PASS_THROUGH_MAX_KM = 3;
/** And it must not add more than this many seconds to the trip. */
export const PASS_THROUGH_MAX_EXTRA_SECONDS = 15 * 60;

type Candidate = { kind: string; lat: number; lng: number; name: string };

/** Pass-through places near the route come first (closest first); other attractions follow by appeal. */
export function rankScenicCandidates<T extends Candidate>(places: T[], distanceToRoute: (place: T) => number, limit = 5): T[] {
  const unique = [...new Map(places.map(place => [`${place.kind}:${place.name}:${place.lat.toFixed(4)}:${place.lng.toFixed(4)}`, place])).values()];
  const passing = unique.filter(place => PASS_THROUGH_KINDS.has(place.kind) && distanceToRoute(place) <= PASS_THROUGH_MAX_KM)
    .sort((a, b) => distanceToRoute(a) - distanceToRoute(b));
  const visits = unique.filter(place => !PASS_THROUGH_KINDS.has(place.kind) && distanceToRoute(place) <= 8)
    .sort((a, b) => (WEIGHTS[b.kind] || 0) - (WEIGHTS[a.kind] || 0) || distanceToRoute(a) - distanceToRoute(b));
  return [...passing.slice(0, 3), ...visits].slice(0, limit);
}

export function acceptableDetour(kind: string, durationSeconds: number, baseSeconds: number): boolean {
  if (PASS_THROUGH_KINDS.has(kind))
    return durationSeconds - baseSeconds <= Math.min(PASS_THROUGH_MAX_EXTRA_SECONDS, Math.max(5 * 60, baseSeconds * 0.6));
  return durationSeconds <= Math.max(baseSeconds * 2.2, baseSeconds + 1800);
}

export function scenicChoiceKind(kind: string): 'panoramic' | 'stroll' | 'tourist' {
  if (['viewpoint', 'waterfall', 'beach', 'nature_reserve', 'bridge', 'scenic_road'].includes(kind)) return 'panoramic';
  return kind === 'park' ? 'stroll' : 'tourist';
}
