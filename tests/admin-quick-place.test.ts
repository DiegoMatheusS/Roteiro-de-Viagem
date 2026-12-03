import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { parseStreetLookup, streetLookupQuery } from '../server/streetLookup';
import { adminPlaceAddress, adminPlaceName, validHouseNumber } from '../src/services/adminQuickPlace';

const point: [number, number] = [-21.72, -44.984];
const overpass = { elements: [
  { type: 'way', id: 1, tags: { highway: 'residential', name: 'Rua Longe' },
    geometry: [{ lat: -21.7206, lon: -44.9850 }, { lat: -21.7206, lon: -44.9830 }] },
  { type: 'way', id: 2, tags: { highway: 'residential', name: 'Rua Gabriel Luiz Alves' },
    geometry: [{ lat: -21.7201, lon: -44.9850 }, { lat: -21.7201, lon: -44.9830 }] },
  { type: 'area', id: 3, tags: { boundary: 'administrative', admin_level: '8', name: 'São Thomé das Letras' } },
  { type: 'area', id: 4, tags: { boundary: 'administrative', admin_level: '4', name: 'Minas Gerais', 'ISO3166-2': 'BR-MG' } }
] };

test('street lookup picks the nearest named road and the containing city', () => {
  assert.match(streetLookupQuery(point), /around:80,-21.72,-44.984/);
  assert.deepEqual(parseStreetLookup(overpass.elements, point),
    { street: 'Rua Gabriel Luiz Alves', city: 'São Thomé das Letras', uf: 'MG', distanceMeters: 11 });
});

test('street lookup never invents a street and falls back to the nearest municipal seat', () => {
  const result = parseStreetLookup([], point);
  assert.equal(result.street, '');
  assert.equal(result.distanceMeters, null);
  assert.equal(result.uf, 'MG');
  assert.ok(result.city.length > 0);
});

test('quick place helpers build the address with an optional number', () => {
  assert.equal(adminPlaceAddress({ street: 'Rua A', number: '120', city: 'Cunha', uf: 'SP' }), 'Rua A, 120, Cunha - SP');
  assert.equal(adminPlaceAddress({ street: 'Rua A', number: '', city: 'Cunha', uf: 'SP' }), 'Rua A, Cunha - SP');
  assert.equal(adminPlaceAddress({ street: '', number: '9', city: '', uf: '' }), '');
  assert.ok(validHouseNumber('') && validHouseNumber('120A') && !validHouseNumber('12-3'));
  assert.equal(adminPlaceName('  ', 'Pousada'), 'Pousada');
});

test('admin street endpoint is admin-only and the place saves from GPS with the street address', async () => {
  const db = openDatabase(':memory:');
  const server = createApi({ db, mapFetch: async () => Response.json(overpass) }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const call = async (route: string, body?: unknown, cookie = '') => {
    const response = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  };
  try {
    const account = await call('/auth/register', { email: 'campo@example.test', displayName: 'Campo', password: 'test-password-long-123' });
    const route = `/admin/places/street?lat=${point[0]}&lng=${point[1]}`;
    assert.equal((await call(route)).status, 401);
    assert.equal((await call(route, undefined, account.cookie)).status, 403);
    db.prepare("UPDATE users SET role='admin' WHERE id=?").run(account.body.user.id);
    const found = await call(route, undefined, account.cookie);
    assert.equal(found.status, 200);
    assert.equal(found.body.street, 'Rua Gabriel Luiz Alves');
    assert.equal((await call('/admin/places/street?lat=200&lng=0', undefined, account.cookie)).status, 400);
    const address = adminPlaceAddress({ ...found.body, number: '' });
    const saved = await call('/admin/places', { name: adminPlaceName('', 'Pousada'), kind: 'inn', lat: point[0], lng: point[1], positionSource: 'map', address }, account.cookie);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.address, 'Rua Gabriel Luiz Alves, São Thomé das Letras - MG');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
