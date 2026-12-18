import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { corridorQuery } from '../server/routeSupport';
import {
  cumulativeKm, formatRouteSupportDistance, orderStopsAlongRoute, projectOnRoute, thinPath,
  type RouteSupportResult
} from '../src/services/routeSupport';

// A straight east-west road of about 103 km on latitude -22.
const route: [number, number][] = Array.from({ length: 101 }, (_, index) => [-22, -45 + index * 0.01]);
const kmEast = (km: number) => -45 + km / 103.2;
const node = (id: number, lat: number, lng: number, tags: Record<string, string>) => ({ type: 'node', id, lat, lon: lng, tags });
const overpass = { elements: [
  node(1, -22.004, kmEast(10), { amenity: 'fuel', brand: 'Posto Estrada' }),             // ~0.4 km off, km 10
  node(2, -22.0, kmEast(60), { amenity: 'police', name: 'Posto da Polícia Rodoviária' }),  // on the road, km 60
  node(3, -22.02, kmEast(30), { amenity: 'restaurant', name: 'Restaurante Longe' }),       // 2.2 km off: too far to eat
  node(4, -22.005, kmEast(31), { amenity: 'restaurant', name: 'Restaurante da Serra' }),   // 0.55 km off
  node(5, -22.3, kmEast(50), { tourism: 'hotel', name: 'Hotel Fora da Rota' }),            // 33 km off
  node(6, -22.04, kmEast(103), { tourism: 'guest_house', name: 'Pousada do Destino' }),     // 4.4 km from the destination
  node(7, -22.001, kmEast(40), { amenity: 'fuel', name: 'Posto Privado', access: 'private' })
] };

async function fixture(overpassPerHour?: number) {
  const db = openDatabase(':memory:');
  const queries: string[] = [];
  const server = createApi({ db, mapFetch: async (_url, init) => {
    queries.push(String((init?.body as URLSearchParams)?.get('data') ?? ''));
    return Response.json(overpass);
  }, overpassPerHour }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const support = async (discover: boolean, routePath = route) => {
    const response = await fetch(`${base}/routes/support`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routePath, discover }) });
    return { status: response.status, body: await response.json() as RouteSupportResult & { error?: string } };
  };
  return { db, queries, support, close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); } };
}

test('route geometry: km along the road, distance from it and stop order', () => {
  const path = thinPath(route, 0.5);
  const cumulative = cumulativeKm(path);
  assert.ok(Math.abs(cumulative[cumulative.length - 1] - 103.2) < 1.5);
  const projected = projectOnRoute(path, cumulative, [-22.009, kmEast(25)]);
  assert.ok(Math.abs(projected.km - 25) < 1, `km ${projected.km}`);
  assert.ok(Math.abs(projected.offKm - 1) < 0.1, `off ${projected.offKm}`);
  const stops = [{ name: 'c', at: 80 }, { name: 'a', at: 5 }, { name: 'b', at: 40 }];
  assert.deepEqual(orderStopsAlongRoute(route, stops, stop => [-22, kmEast(stop.at)]).map(stop => stop.name), ['a', 'b', 'c']);
  assert.equal(formatRouteSupportDistance({ km: 10.4, offRouteKm: 0.4, nearDestination: false }), 'km 10 · a 0,4 km da rota');
  assert.equal(formatRouteSupportDistance({ km: 103, offRouteKm: 4.4, nearDestination: true }), 'Perto do destino · a 4,4 km');
});

test('corridor query asks OpenStreetMap for fuel, lodging, police and food around the road', () => {
  const query = corridorQuery([[-22, -45], [-22, -44.9]]);
  for (const part of ['"amenity"="fuel"', 'guest_house', '"amenity"="police"', 'restaurant', 'around:2500,-22.00000,-45.00000,-22.00000,-44.90000'])
    assert.ok(query.includes(part), part);
});

test('places along the route are imported once, grouped, measured and spread along the trip', async () => {
  const f = await fixture();
  try {
    f.db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,map_updated_at,kind,active,managed)
      VALUES('admin-waterfall','Cachoeira Cadastrada',-22.01,?, 'Estrada, MG','', '2026-12-01','waterfall',1,1)`).run(kmEast(45));
    f.db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,map_updated_at,kind,active,managed)
      VALUES('removed-inn','Pousada Removida',-22.002,?, '','', '2026-12-01','inn',0,1)`).run(kmEast(70));

    const first = await f.support(false);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(f.queries.length, 0, 'a plain lookup never calls OpenStreetMap');
    assert.equal(first.body.pending, true);
    assert.deepEqual(first.body.groups.visit.map(item => [item.name, item.verified, item.onMap]), [['Cachoeira Cadastrada', true, true]]);

    let result = first.body, rounds = 0;
    while (result.pending && rounds++ < 10) result = (await f.support(true)).body;
    assert.equal(result.pending, false);
    assert.equal(result.mapUnavailable, false);
    const callsAfterDiscovery = f.queries.length;
    assert.ok(callsAfterDiscovery >= 3, `destination + three stretches, got ${callsAfterDiscovery}`);

    const fuel = result.groups.fuel.map(item => item.name);
    assert.deepEqual(fuel, ['Posto Estrada'], 'private station is ignored');
    assert.ok(Math.abs(result.groups.fuel[0].km - 10) < 1.5);
    assert.deepEqual(result.groups.safety.map(item => item.name), ['Posto da Polícia Rodoviária']);
    assert.deepEqual(result.groups.food.map(item => item.name), ['Restaurante da Serra'], 'food only right by the road');
    const sleep = result.groups.sleep;
    assert.deepEqual(sleep.map(item => [item.name, item.nearDestination]), [['Pousada do Destino', true]],
      'removed inn stays removed and the far hotel is left out');
    assert.equal(result.groups.visit[0].name, 'Cachoeira Cadastrada');

    const again = await f.support(true);
    assert.equal(again.body.pending, false);
    assert.equal(f.queries.length, callsAfterDiscovery, 'cached cells are not queried again');
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM stations WHERE id='osm:node:6' AND managed=0 AND kind='inn'").get()!.n, 1);
  } finally { await f.close(); }
});

test('the API rejects invalid or huge routes', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.support(false, [[-22, -45]] as any)).status, 400);
    assert.equal((await f.support(false, [[-22, -45], [999, 0]] as any)).status, 400);
    assert.equal((await f.support(false, [[-5, -45], [-35, -45]])).status, 400, 'over 3000 km');
  } finally { await f.close(); }
});

test('a shared hourly budget caps OpenStreetMap imports for everyone', async () => {
  const f = await fixture(2);
  try {
    const first = await f.support(true);
    assert.equal(f.queries.length, 2, 'two stretches per call');
    assert.equal(first.body.mapUnavailable, false);
    const second = await f.support(true);
    assert.equal(f.queries.length, 2, 'budget used up: no new Overpass call');
    assert.equal(second.body.mapUnavailable, true);
    assert.equal(second.body.pending, false, 'the app stops asking instead of looping');
  } finally { await f.close(); }
});
