import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { acceptableDetour, rankScenicCandidates, scenicChoiceKind } from '../server/scenicRoute';
import { choiceLabel, choiceToTrip, scenicSummary, type VerifiedRouteChoice } from '../src/services/routeChoices';
import { GUEST_NAVIGATION_VEHICLE } from '../src/services/guestNavigationVehicle';

test('pass-through places near the route come first, far ones are dropped', () => {
  const places = [
    { kind: 'waterfall', name: 'Cachoeira', lat: 0, lng: 0, d: 2 },
    { kind: 'bridge', name: 'Ponte Longe', lat: 1, lng: 1, d: 5 },
    { kind: 'tourist_street', name: 'Rua das Flores', lat: 2, lng: 2, d: 0.4 },
    { kind: 'bridge', name: 'Ponte Perto', lat: 3, lng: 3, d: 1.2 },
    { kind: 'museum', name: 'Museu', lat: 4, lng: 4, d: 1 }
  ];
  assert.deepEqual(rankScenicCandidates(places, place => place.d).map(place => place.name),
    ['Rua das Flores', 'Ponte Perto', 'Cachoeira', 'Museu']);
});

test('a pass-through detour adds at most 15 minutes; attractions keep the old limit', () => {
  const hour = 3600;
  assert.ok(acceptableDetour('bridge', hour + 14 * 60, hour));
  assert.ok(!acceptableDetour('bridge', hour + 16 * 60, hour));
  assert.ok(!acceptableDetour('tourist_street', 10 * 60 + 7 * 60, 10 * 60), 'short trips cap the detour at 60%');
  assert.ok(acceptableDetour('waterfall', hour + 25 * 60, hour));
  assert.equal(scenicChoiceKind('bridge'), 'panoramic');
  assert.equal(scenicChoiceKind('tourist_street'), 'tourist');
});

test('route alternatives pass through a registered tourist street and say so', async () => {
  const db = openDatabase(':memory:');
  const origin: [number, number] = [-23.55, -46.70], destination: [number, number] = [-23.55, -46.60];
  const line = (points: [number, number][]) => points.map(([lat, lng]) => [lng, lat]);
  const route = (seconds: number, points: [number, number][]) => ({ duration: seconds, distance: seconds * 12,
    geometry: { coordinates: line(points) },
    legs: points.length > 2 && seconds !== 1200 ? [{ duration: seconds / 2, distance: seconds * 6, steps: [] }, { duration: seconds / 2, distance: seconds * 6, steps: [] }]
      : [{ duration: seconds, distance: seconds * 12, steps: [] }] });
  const mapFetch: typeof fetch = async input => {
    const url = String(input);
    const viaStreet = url.includes('-46.65,-23.551');
    const viaFarBridge = url.includes('-46.65,-23.62');
    if (viaStreet) return Response.json({ code: 'Ok', routes: [route(1500, [origin, [-23.551, -46.65], destination])] });
    if (viaFarBridge) return Response.json({ code: 'Ok', routes: [route(5000, [origin, [-23.62, -46.65], destination])] });
    return Response.json({ code: 'Ok', routes: [route(1200, [origin, [-23.549, -46.65], destination])] });
  };
  const server = createApi({ db, mapFetch }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,map_updated_at,kind,active,managed)
      VALUES(?,?,?,?,'','',?,?,1,1)`);
    insert.run('admin:rua', 'Avenida Paulista', -23.551, -46.65, new Date().toISOString(), 'tourist_street');
    insert.run('admin:ponte', 'Ponte Distante', -23.62, -46.65, new Date().toISOString(), 'bridge');
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/routes/alternatives`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originCoords: origin, destinationCoords: destination })
    });
    const body = await response.json() as { options: VerifiedRouteChoice[] };
    assert.equal(response.status, 200, JSON.stringify(body));
    const scenic = body.options.find(option => option.scenicStop);
    assert.ok(scenic, 'scenic option offered');
    assert.deepEqual([scenic!.scenicStop!.name, scenic!.scenicStop!.passThrough, scenic!.scenicStop!.extraMinutes], ['Avenida Paulista', true, 5]);
    assert.ok(!body.options.some(option => option.scenicStop?.name === 'Ponte Distante'), 'too far from the route');
    assert.equal(body.options[0].scenicStop?.name, 'Avenida Paulista', 'suggested first');
    assert.equal(choiceLabel(scenic!, 0), 'Rota cênica');
    assert.equal(scenicSummary(scenic!), ' · Passa por Avenida Paulista (+5 min)');
    const trip = choiceToTrip({ ...scenic!, source: 'OSRM' }, GUEST_NAVIGATION_VEHICLE, origin, { name: 'Destino', coords: destination });
    assert.equal(trip.stops[0].description, 'Passagem turística no caminho');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
