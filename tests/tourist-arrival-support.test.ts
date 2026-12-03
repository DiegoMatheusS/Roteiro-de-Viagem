import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { parseMapPlace } from '../server/maps';
import { supportImportQuery } from '../server/travelSupport';
import { mergeExplorePlaces } from '../src/services/explorePlaces';
import { placeRouteCoordinates, routeCoordinates } from '../src/services/routeTarget';
import { isTouristPlace } from '../src/types/admin';

const waterfall = { name: 'Cachoeira do Teste', kind: 'waterfall', lat: -21.7, lng: -44.98, address: 'Estrada da Cachoeira, Teste/MG' };
const near = (lat: number, lng: number, extra: Record<string, unknown>) => ({ lat, lon: lng, ...extra });
const overpass = { elements: [
  { type: 'node', id: 101, ...near(-21.705, -44.985, { tags: { tourism: 'hotel', name: 'Hotel da Serra' } }) },
  { type: 'node', id: 102, ...near(-21.706, -44.986, { tags: { tourism: 'guest_house', name: 'Pousada do Vale' } }) },
  { type: 'node', id: 103, ...near(-21.704, -44.982, { tags: { amenity: 'fuel', brand: 'Posto Bom' } }) },
  { type: 'node', id: 104, ...near(-21.704, -44.982, { tags: { amenity: 'fuel', name: 'Privado', access: 'private' } }) },
  { type: 'node', id: 105, ...near(-22.9, -45.5, { tags: { tourism: 'hotel', name: 'Hotel Longe' } }) }
] };

async function fixture() {
  const db = openDatabase(':memory:');
  let calls = 0;
  const server = createApi({ db, mapFetch: async () => { calls++; return Response.json(overpass); } }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const call = async (route: string, body?: unknown, cookie = '', method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  };
  const account = await call('/auth/register', { email: 'turismo@example.test', displayName: 'Admin', password: 'test-password-long-123' });
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(account.body.user.id);
  return { db, call, cookie: account.cookie, calls: () => calls,
    close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); } };
}

test('new tourist categories are accepted and recognized from OSM links', async () => {
  for (const kind of ['tourist_street', 'bridge', 'church']) assert.ok(isTouristPlace(kind), kind);
  assert.equal(parseMapPlace({ type: 'way', id: 7, center: { lat: -23.6, lon: -46.7 }, tags: { man_made: 'bridge', name: 'Ponte Estaiada' } }).kind, 'bridge');
  assert.equal(parseMapPlace({ type: 'node', id: 8, lat: -22.9, lon: -43.2, tags: { amenity: 'place_of_worship', name: 'Igreja da Penha' } }).kind, 'church');
  const f = await fixture();
  try {
    for (const kind of ['tourist_street', 'bridge', 'church']) {
      const saved = await f.call('/admin/places', { ...waterfall, name: `Local ${kind}`, kind }, f.cookie);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
    }
  } finally { await f.close(); }
});

test('arrival point is validated, routes end there and search results carry it', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/admin/places', { ...waterfall, arrivalLat: -21.701 }, f.cookie)).status, 400, 'both coordinates');
    assert.equal((await f.call('/admin/places', { ...waterfall, arrivalLat: -23.5, arrivalLng: -46.6 }, f.cookie)).status, 400, 'too far away');
    assert.equal((await f.call('/admin/places', { ...waterfall, supportRadiusKm: 7 }, f.cookie)).status, 400, 'radius from the list');
    const fuel = await f.call('/admin/places', { ...waterfall, name: 'Posto', kind: 'fuel', arrivalLat: -21.701, arrivalLng: -44.981 }, f.cookie);
    assert.equal(fuel.body.arrivalLat, undefined, 'only tourist places keep an arrival point');
    const saved = await f.call('/admin/places', { ...waterfall, arrivalLat: '-21,702', arrivalLng: -44.983, supportRadiusKm: 15 }, f.cookie);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.arrivalLat, saved.body.arrivalLng, saved.body.supportRadiusKm], [-21.702, -44.983, 15]);
    assert.deepEqual(placeRouteCoordinates(saved.body), [-21.702, -44.983]);
    const found = (await f.call('/addresses/search?q=Cachoeira%20do%20Teste')).body.results.find((item: any) => item.id === saved.body.id);
    assert.deepEqual(found.coords, [-21.7, -44.98], 'the pin stays on the attraction');
    assert.deepEqual(routeCoordinates(found), [-21.702, -44.983]);
    const explore = mergeExplorePlaces([saved.body], undefined, []);
    assert.deepEqual(explore[0].routeCoords, [-21.702, -44.983]);

    const path = `/admin/places/${encodeURIComponent(saved.body.id)}`;
    const kept = await f.call(path, { ...saved.body, arrivalLat: undefined, arrivalLng: undefined, supportRadiusKm: undefined, active: true }, f.cookie, 'PATCH');
    assert.equal(kept.body.arrivalLat, -21.702, 'older admin builds keep the arrival point');
    const cleared = await f.call(path, { ...saved.body, arrivalLat: null, arrivalLng: null, supportRadiusKm: null, active: true }, f.cookie, 'PATCH');
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.arrivalLat, undefined);
    assert.equal(cleared.body.supportRadiusKm, undefined);
  } finally { await f.close(); }
});

test('admin imports missing lodging and fuel around the arrival point and the app lists 3 of each', async () => {
  assert.match(supportImportQuery([-21.7, -44.98], 15), /around:15000,-21.7,-44.98/);
  const f = await fixture();
  try {
    const spot = (await f.call('/admin/places', { ...waterfall, arrivalLat: -21.702, arrivalLng: -44.983, supportRadiusKm: 15 }, f.cookie)).body;
    const fuel = (await f.call('/admin/places', { ...waterfall, name: 'Posto', kind: 'fuel' }, f.cookie)).body;
    const route = `/admin/places/${encodeURIComponent(spot.id)}/support-import`;
    assert.equal((await f.call(route, {})).status, 401);
    assert.equal((await f.call(`/admin/places/${encodeURIComponent(fuel.id)}/support-import`, {}, f.cookie)).status, 400);
    const first = await f.call(route, {}, f.cookie);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.body.hotel, first.body.inn, first.body.fuel, first.body.radiusKm], [1, 1, 1, 15]);
    const again = await f.call(route, {}, f.cookie);
    assert.deepEqual([again.body.hotel, again.body.inn, again.body.fuel], [0, 0, 0], 'never duplicates');
    const stops = (await f.call(`/places/${encodeURIComponent(spot.id)}/travel-support`)).body.items;
    assert.deepEqual(stops.map((item: any) => item.name).sort(), ['Hotel da Serra', 'Posto', 'Posto Bom', 'Pousada do Vale']);
    assert.ok(!stops.some((item: any) => item.name === 'Hotel Longe'), 'outside the radius');
    assert.equal(f.calls(), 2);
  } finally { await f.close(); }
});
