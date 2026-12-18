import type { Express } from 'express';
import { runTransaction, type FuelDatabase } from './database';
import { ApiError, asyncRoute, clientIp, validate } from './http';
import { parseMapPlace, validateCoordinates, type MapFetch } from './maps';
import { TOURIST_PLACE_KINDS } from '../src/types/admin';
import {
  cumulativeKm, distanceKm, projectOnRoute, thinPath,
  type Coordinates, type RouteSupportGroup, type RouteSupportItem, type RouteSupportResult
} from '../src/services/routeSupport';

/** Places a driver may need along a trip, grouped the way the app shows them. */
export const SUPPORT_GROUP_KINDS: Record<RouteSupportGroup, readonly string[]> = {
  fuel: ['fuel'],
  food: ['restaurant', 'cafe'],
  sleep: ['hotel', 'inn'],
  visit: TOURIST_PLACE_KINDS.filter(kind => kind !== 'city'),
  safety: ['police']
};
/** Kinds imported from OpenStreetMap. Sights stay curated by the admin (and the
 * tourist index), so Explorar is not filled with every OSM monument. */
const IMPORTED_KINDS = new Set(['fuel', 'restaurant', 'cafe', 'hotel', 'inn', 'police']);
/** How far from the road each group still counts as "on the way". */
const CORRIDOR_KM: Record<RouteSupportGroup, number> = { fuel: 2.5, food: 1, sleep: 3, visit: 5, safety: 3 };
/** Around the destination people look for a place to sleep, fuel and help. */
const DESTINATION_KM = 10;
const DESTINATION_GROUPS: RouteSupportGroup[] = ['fuel', 'sleep', 'safety', 'visit'];
const INDEXED_VISIT_CATEGORIES = ['viewpoint', 'attraction', 'museum', 'waterfall'];

export const CELL_DEGREES = 0.05;
export const CELL_TTL_MS = 30 * 86_400_000;
const CHUNK_KM = 40;
const MAX_ROUTE_KM = 3000;
const CHUNKS_PER_CALL = 2;
const DISCOVERY_BUDGET_MS = 30_000;
/** Overpass is a shared public service and anyone (guests too) can plan a trip.
 * Besides the per-IP limits, all callers together get a fixed number of
 * imports per hour; past it the app shows what RUAVO already knows. */
export const OVERPASS_QUERIES_PER_HOUR = 300;
/** Per IP: at most this many discovery calls (2 stretches each) per hour. */
const DISCOVER_CALLS_PER_IP_HOUR = 60;
const BUCKET_KM = 15;
const PER_BUCKET = 3;
const PER_GROUP = 60;
const DESTINATION_PER_GROUP = 8;

const cellOf = ([lat, lng]: Coordinates) => `${Math.floor(lat / CELL_DEGREES)}:${Math.floor(lng / CELL_DEGREES)}`;

const groupOf = (kind: string): RouteSupportGroup | null =>
  (Object.keys(SUPPORT_GROUP_KINDS) as RouteSupportGroup[]).find(group => SUPPORT_GROUP_KINDS[group].includes(kind)) ?? null;

type Chunk = { from: number; to: number; cells: string[] };

export function routeChunks(path: Coordinates[], cumulative: number[]): Chunk[] {
  const chunks: Chunk[] = [];
  let from = 0;
  for (let index = 1; index < path.length; index++) {
    if (cumulative[index] - cumulative[from] >= CHUNK_KM || index === path.length - 1) {
      const cells = new Set<string>();
      for (let point = from; point <= index; point++) cells.add(cellOf(path[point]));
      chunks.push({ from, to: index, cells: [...cells] });
      from = index;
    }
  }
  if (!chunks.length) chunks.push({ from: 0, to: 0, cells: [cellOf(path[0])] });
  return chunks;
}

/** One Overpass request for a stretch of road: a corridor around the polyline. */
export function corridorQuery(points: Coordinates[]): string {
  const line = points.map(([lat, lng]) => `${lat.toFixed(5)},${lng.toFixed(5)}`).join(',');
  const around = (km: number) => `(around:${Math.round(km * 1000)},${line})`;
  return `[out:json][timeout:25];(
    nwr["amenity"="fuel"]${around(CORRIDOR_KM.fuel)};
    nwr["tourism"~"^(hotel|motel|hostel|guest_house)$"]["name"]${around(CORRIDOR_KM.sleep)};
    nwr["amenity"="police"]${around(CORRIDOR_KM.safety)};
    nwr["amenity"~"^(restaurant|cafe|fast_food)$"]["name"]${around(CORRIDOR_KM.food)};
  );out center tags 2000;`;
}

export function destinationQuery([lat, lng]: Coordinates): string {
  const around = `(around:${DESTINATION_KM * 1000},${lat.toFixed(5)},${lng.toFixed(5)})`;
  return `[out:json][timeout:25];(
    nwr["amenity"="fuel"]${around};
    nwr["tourism"~"^(hotel|motel|hostel|guest_house)$"]["name"]${around};
    nwr["amenity"="police"]${around};
  );out center tags 1000;`;
}

/** Stores real OSM places as unmanaged map records, like the destination support import.
 * Never overwrites a record, and never brings back one the admin removed. */
export function storeSupportElements(db: FuelDatabase, elements: any[]): number {
  const exists = db.prepare('SELECT id FROM stations WHERE id=?');
  const sameName = db.prepare(`SELECT name FROM stations WHERE kind=? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`);
  const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,opening_hours,map_updated_at,kind,active,managed,description,website,phone)
    VALUES(?,?,?,?,?,?,?,?,?,1,0,'',?,?)`);
  const stamp = new Date().toISOString();
  let added = 0;
  runTransaction(db, () => {
    for (const element of elements) {
      const tags = element?.tags;
      if (!tags || ['no', 'private'].includes(tags.access) || tags.disused === 'yes' || tags.abandoned === 'yes') continue;
      if (!(tags.name || tags.brand || tags.operator)) continue;
      let place;
      try { place = parseMapPlace(element); } catch { continue; }
      if (!IMPORTED_KINDS.has(place.kind) || exists.get(place.id)) continue;
      const name = place.name.toLocaleLowerCase('pt-BR'), delta = 0.0005;
      if ((sameName.all(place.kind, place.lat - delta, place.lat + delta, place.lng - delta, place.lng + delta) as any[])
        .some(row => String(row.name).toLocaleLowerCase('pt-BR') === name)) continue;
      insert.run(place.id, place.name, place.lat, place.lng, place.address, place.sourceUrl,
        place.openingHours || null, stamp, place.kind, place.website, place.phone);
      added++;
    }
  });
  return added;
}

async function overpass(mapFetch: MapFetch, query: string): Promise<any[]> {
  const response = await mapFetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
    method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(28_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'RUAVO/1.0 (route-support)' }
  });
  if (!response.ok) throw new Error('Mapa indisponível.');
  const payload = await response.json() as { elements?: unknown; remark?: string };
  if (!Array.isArray(payload.elements) || payload.remark) throw new Error('Resposta de mapa inválida.');
  return payload.elements.slice(0, 2000);
}

type Candidate = RouteSupportItem & { rank: number };

function rowsInBox(db: FuelDatabase, path: Coordinates[], padKm: number) {
  const lats = path.map(point => point[0]), lngs = path.map(point => point[1]);
  const latPad = padKm / 110, lngPad = padKm / (110 * Math.max(0.2, Math.cos(lats[0] * Math.PI / 180)));
  const box = [Math.min(...lats) - latPad, Math.max(...lats) + latPad, Math.min(...lngs) - lngPad, Math.max(...lngs) + lngPad];
  const kinds = Object.values(SUPPORT_GROUP_KINDS).flat();
  const stations = db.prepare(`SELECT * FROM stations WHERE active=1 AND kind IN (${kinds.map(() => '?').join(',')})
    AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? LIMIT 5000`).all(...kinds, ...box) as any[];
  const indexed = db.prepare(`SELECT * FROM locations WHERE category IN (${INDEXED_VISIT_CATEGORIES.map(() => '?').join(',')})
    AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? LIMIT 1000`).all(...INDEXED_VISIT_CATEGORIES, ...box) as any[];
  return [
    ...stations.map(row => ({ row, kind: String(row.kind), verified: Boolean(row.managed), onMap: true })),
    ...indexed.map(row => ({ row, kind: String(row.category), verified: false, onMap: false }))
  ];
}

/** Places along the route already known to RUAVO, spread along the trip. */
export function routeSupportGroups(db: FuelDatabase, path: Coordinates[]): RouteSupportResult['groups'] {
  const cumulative = cumulativeKm(path), total = cumulative[cumulative.length - 1];
  const destination = path[path.length - 1];
  const found = new Map<string, Candidate>();
  const consider = (item: Candidate) => {
    const previous = found.get(item.id);
    if (!previous || item.rank < previous.rank) found.set(item.id, item);
  };
  const maxCorridor = Math.max(...Object.values(CORRIDOR_KM));
  for (const chunk of routeChunks(path, cumulative)) {
    const from = Math.max(0, chunk.from - 2), to = Math.min(path.length - 1, chunk.to + 2);
    for (const { row, kind, verified, onMap } of rowsInBox(db, path.slice(from, to + 1), maxCorridor)) {
      const group = groupOf(kind);
      if (!group || !row.name) continue;
      const coords: Coordinates = [row.lat, row.lng];
      const { km, offKm } = projectOnRoute(path, cumulative, coords, from, to);
      if (offKm > CORRIDOR_KM[group]) continue;
      consider({ id: row.id, name: String(row.name), kind, group, coords, km: Math.round(km * 10) / 10,
        offRouteKm: Math.round(offKm * 10) / 10, nearDestination: false, verified, onMap,
        address: row.address || undefined, phone: row.phone || undefined, rank: offKm - (verified ? 5 : 0) });
    }
  }
  for (const { row, kind, verified, onMap } of rowsInBox(db, [destination], DESTINATION_KM)) {
    const group = groupOf(kind);
    if (!group || !row.name || !DESTINATION_GROUPS.includes(group) || found.has(row.id)) continue;
    const coords: Coordinates = [row.lat, row.lng], off = distanceKm(destination, coords);
    if (off > DESTINATION_KM) continue;
    consider({ id: row.id, name: String(row.name), kind, group, coords, km: Math.round(total * 10) / 10,
      offRouteKm: Math.round(off * 10) / 10, nearDestination: true, verified, onMap,
      address: row.address || undefined, phone: row.phone || undefined, rank: off - (verified ? 5 : 0) });
  }
  const groups = { fuel: [], food: [], sleep: [], visit: [], safety: [] } as RouteSupportResult['groups'];
  for (const group of Object.keys(groups) as RouteSupportGroup[]) {
    const all = [...found.values()].filter(item => item.group === group);
    const onRoute = all.filter(item => !item.nearDestination), atDestination = all.filter(item => item.nearDestination);
    const buckets = new Map<number, Candidate[]>();
    for (const item of onRoute) {
      const bucket = Math.floor(item.km / BUCKET_KM);
      buckets.set(bucket, [...(buckets.get(bucket) || []), item]);
    }
    const picked = [...buckets.values()].flatMap(items => items.sort((a, b) => a.rank - b.rank).slice(0, PER_BUCKET))
      .sort((a, b) => a.km - b.km).slice(0, PER_GROUP);
    const near = atDestination.sort((a, b) => a.rank - b.rank).slice(0, DESTINATION_PER_GROUP);
    groups[group] = [...picked, ...near].map(({ rank: _rank, ...item }) => item);
  }
  return groups;
}

export function registerRouteSupportRoutes(app: Express, options: { db: FuelDatabase; mapFetch?: MapFetch;
  limit: (key: string, max: number, window: number) => void; overpassPerHour?: number }) {
  const { db, limit } = options;
  const mapFetch = options.mapFetch || fetch;
  const overpassPerHour = options.overpassPerHour ?? OVERPASS_QUERIES_PER_HOUR;
  let budget = { start: 0, used: 0 };
  /** Takes one Overpass query from the shared hourly budget; false when it is used up. */
  const takeOverpassQuery = () => {
    const now = Date.now();
    if (now - budget.start >= 3_600_000) budget = { start: now, used: 0 };
    if (budget.used >= overpassPerHour) return false;
    budget.used++;
    return true;
  };
  const fresh = db.prepare('SELECT fetched_at FROM route_support_cells WHERE cell=?');
  const mark = db.prepare('INSERT INTO route_support_cells(cell,fetched_at) VALUES(?,?) ON CONFLICT(cell) DO UPDATE SET fetched_at=excluded.fetched_at');
  const stale = (cells: string[]) => cells.some(cell => {
    const row = fresh.get(cell) as { fetched_at?: string } | undefined;
    return !row?.fetched_at || Date.now() - Date.parse(row.fetched_at) > CELL_TTL_MS;
  });
  const markAll = (cells: string[]) => { const stamp = new Date().toISOString(); runTransaction(db, () => { for (const cell of cells) mark.run(cell, stamp); }); };

  app.post('/api/routes/support', asyncRoute(async (req, res) => {
    const discover = req.body?.discover === true;
    limit(`route-support:${clientIp(req)}`, discover ? 20 : 60, 60_000);
    if (discover) limit(`route-support-discover:${clientIp(req)}`, DISCOVER_CALLS_PER_IP_HOUR, 3_600_000);
    const raw = validate(() => validateCoordinates(req.body?.routePath, 2500));
    if (raw.length < 2) throw new ApiError('Envie o trajeto da viagem.');
    const path = thinPath(raw, 0.5);
    const cumulative = cumulativeKm(path);
    if (cumulative[cumulative.length - 1] > MAX_ROUTE_KM) throw new ApiError(`Use um trajeto de até ${MAX_ROUTE_KM} km.`);
    const destination = path[path.length - 1];
    const destinationCells = [`d:${cellOf(destination)}`];
    const work: { cells: string[]; query: string }[] = [];
    if (stale(destinationCells)) work.push({ cells: destinationCells, query: destinationQuery(destination) });
    for (const chunk of routeChunks(path, cumulative)) {
      if (!stale(chunk.cells)) continue;
      const stretch = path.slice(chunk.from, chunk.to + 1);
      const step = Math.max(1, Math.ceil(stretch.length / 60));
      const line = stretch.filter((_, index) => index % step === 0 || index === stretch.length - 1);
      work.push({ cells: chunk.cells, query: corridorQuery(line) });
    }
    let mapUnavailable = false, done = 0;
    if (discover) {
      const deadline = Date.now() + DISCOVERY_BUDGET_MS;
      for (const item of work) {
        if (done >= CHUNKS_PER_CALL || Date.now() > deadline) break;
        if (!takeOverpassQuery()) { mapUnavailable = true; break; }
        try {
          storeSupportElements(db, await overpass(mapFetch, item.query));
          markAll(item.cells);
          done++;
        } catch { mapUnavailable = true; break; }
      }
    }
    const result: RouteSupportResult = {
      groups: routeSupportGroups(db, path),
      pending: !mapUnavailable && work.length > done,
      mapUnavailable
    };
    res.json(result);
  }));
}
