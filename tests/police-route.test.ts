import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { registerPoliceRoute } from '../server/policeRoute';
import { ApiError } from '../server/http';
import { openDatabase } from '../server/db';
import { updatePoliceRoute } from '../src/services/mapLibrePoliceRoute';
import type { PoliceRoute } from '../src/types/policeRoute';

test('SOS routes to the closest public police station by road and handles missing coverage', async () => {
  const origin = [-23.54, -46.61];
  const station = [-23.56, -46.61];
  const calls: string[] = [];
  let tableCalls = 0;
  let cancelledTables = 0;
  let cancelledRoutes = 0;
  let tableAvailable = true;
  let routingFails = false;
  let externalCalls = 0;
  const db = openDatabase(':memory:');
  const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,opening_hours,map_updated_at,kind,active,managed,description,website,phone)
    VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,?)`);
  const add = (id: string, name: string, lat: number, kind = 'police', active = 1, managed = 1) =>
    insert.run(id,name,lat,-46.61,'Endereço','',new Date().toISOString(),kind,active,managed,'','','');
  add('private','Unidade desativada',-23.541,'police',0);
  add('external','Unidade não cadastrada pelo admin',-23.541,'police',1,0);
  add('restaurant','Restaurante',-23.541,'restaurant');
  add('unreachable','Unidade sem acesso rodoviário',-23.542);
  add('off-road','Unidade com encaixe do mapa fora do limite',-23.543);
  add('near','Unidade próxima em linha reta',-23.545);
  add('best','Delegacia do teste',station[0]);
  const app = express();
  app.use(express.json());
  registerPoliceRoute(app, db, async (url, options) => {
    const target = new URL(String(url));
    if (options?.method === 'POST') {
      externalCalls++;
      return new Response(null, { status: 503 });
    }
    if (routingFails) return new Response(null, { status: 503 });
    const points = target.pathname.split('/').at(-1)!.split(';');
    if (target.pathname.startsWith('/table/')) {
      tableCalls++;
      if (!tableAvailable) {
        const signal = options!.signal!;
        return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => {
          cancelledTables++;
          reject(signal.reason);
        }, { once: true }));
      }
      assert.equal(target.searchParams.get('sources'), '0');
      assert.equal(target.searchParams.get('destinations'), '1;2;3;4');
      assert.equal(target.searchParams.get('annotations'), 'distance');
      assert.deepEqual(points.slice(1), ['-46.61,-23.542', '-46.61,-23.543', '-46.61,-23.545', '-46.61,-23.56']);
      return Response.json({ code: 'Ok', distances: [[null, 400, 6600, 2800]],
        sources: [{ distance: 0 }], destinations: [0, 380, 0, 0].map(distance => ({ distance })) });
    }
    const [start, end] = points;
    assert.equal(target.searchParams.get('steps'), 'false');
    calls.push(end);
    const destination = end.split(',').map(Number);
    if (tableAvailable && destination[1] === -23.542) {
      const signal = options!.signal!;
      return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => {
        cancelledRoutes++;
        reject(signal.reason);
      }, { once: true }));
    }
    if (destination[1] === -23.542) return Response.json({ code: 'NoRoute' });
    const distance = destination[1] === -23.543 ? 400 : destination[1] === station[0] ? 2800 : 6600;
    if (destination[1] === -23.543) destination[1] -= 0.01;
    return Response.json({ code: 'Ok', routes: [{ distance, legs: [{ distance, duration: 400 }],
      geometry: { coordinates: [start.split(',').map(Number), destination] } }] });
  }, () => {});
  app.use((error: ApiError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status || 500).json({ error: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const search = (originCoords: unknown = origin) => fetch(`http://127.0.0.1:${address.port}/api/sos/police-route`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originCoords })
  });
  try {
    assert.equal((await search([91, 0])).status, 400);
    const response = await search();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      station: { name: 'Delegacia do teste', coords: station }, routePath: [origin, station], distanceKm: 2.8
    });
    assert.deepEqual(calls, ['-46.61,-23.542', '-46.61,-23.56']);
    assert.equal(tableCalls, 1);
    assert.equal(cancelledRoutes, 1, 'a candidate that has no route cannot delay a verified result');
    // A different origin avoids reusing the intentionally short-lived road cache.
    tableAvailable = false;
    calls.length = 0;
    const fallback = await search([-23.5401, -46.61]);
    assert.equal(fallback.status, 200);
    assert.deepEqual((await fallback.json()).station.coords, station);
    assert.deepEqual(calls, ['-46.61,-23.542', '-46.61,-23.543', '-46.61,-23.545', '-46.61,-23.56']);
    assert.equal(tableCalls, 2);
    assert.equal(cancelledTables, 1, 'a stalled table should leave time to compare individual routes');
    routingFails = true;
    assert.equal((await search([-23.5402,-46.61])).status, 503);
    db.prepare("UPDATE stations SET active=0 WHERE kind='police'").run();
    assert.equal((await search()).status, 404);
    assert.equal(externalCalls, 1, 'only without registered units SOS asks OpenStreetMap');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});

test('the police route is centered, above the original route and removable', () => {
  const layers = new Map<string, { paint?: Record<string, unknown> }>([['role-active-outline', {}]]);
  const sources = new Map<string, unknown>();
  const map = {
    getLayer: (id: string) => layers.get(id),
    addLayer: (layer: { id: string; paint: Record<string, unknown> }, before?: string) => {
      assert.equal(before, undefined, 'SOS must appear above the original route');
      layers.set(layer.id, layer);
    },
    removeLayer: (id: string) => layers.delete(id),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, source: unknown) => sources.set(id, source),
    removeSource: (id: string) => sources.delete(id)
  } as unknown as MapLibreMap;
  const route: PoliceRoute = { station: { name: 'Delegacia', coords: [-23.55, -46.61] },
    routePath: [[-23.54, -46.61], [-23.55, -46.61]], distanceKm: 1.2 };
  updatePoliceRoute(map, route);
  const blue = layers.get('role-police-route-blue')?.paint;
  const red = layers.get('role-police-route-red')?.paint;
  assert.equal(blue?.['line-offset'], undefined);
  assert.equal(red?.['line-offset'], undefined);
  assert.equal(blue?.['line-opacity'], 1);
  assert.equal(red?.['line-opacity'], 1);
  assert.deepEqual(red?.['line-dasharray'], [2, 2]);
  assert.equal(layers.size, 4);
  updatePoliceRoute(map);
  assert.deepEqual([...layers.keys()], ['role-active-outline']);
  assert.equal(sources.size, 0);
});

test('SOS nearest police answers from the database only, ranked by straight-line distance', async () => {
  const db = openDatabase(':memory:');
  const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,opening_hours,map_updated_at,kind,active,managed,description,website,phone)
    VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,?)`);
  const add = (id: string, name: string, lat: number, kind = 'police', active = 1, managed = 1, phone = '') =>
    insert.run(id,name,lat,-46.61,'Rua Teste, 1','',new Date().toISOString(),kind,active,managed,'','',phone);
  add('far','Delegacia distante',-23.60);
  add('near','1º Distrito Policial',-23.545,'police',1,1,'(11) 3333-4444');
  add('dup','1º distrito policial',-23.5451);
  add('inactive','Unidade desativada',-23.541,'police',0);
  add('external','Unidade não cadastrada',-23.541,'police',1,0);
  add('restaurant','Restaurante',-23.5405,'restaurant');
  add('out','Fora do raio',-24.2);
  let externalCalls = 0;
  const app = express();
  app.use(express.json());
  registerPoliceRoute(app, db, async () => { externalCalls++; return new Response(null, { status: 503 }); }, () => {});
  app.use((error: ApiError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status || 500).json({ error: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const search = (originCoords: unknown) => fetch(`http://127.0.0.1:${address.port}/api/sos/nearest-police`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originCoords })
  });
  try {
    assert.equal((await search([91, 0])).status, 400);
    const response = await search([-23.54, -46.61]);
    assert.equal(response.status, 200);
    const { stations } = await response.json();
    assert.deepEqual(stations.map((s: { name: string }) => s.name), ['1º Distrito Policial', 'Delegacia distante']);
    assert.equal(stations[0].phone, '(11) 3333-4444');
    assert.equal(stations[0].address, 'Rua Teste, 1');
    assert.ok(stations[0].distanceKm > 0 && stations[0].distanceKm < 1);
    const empty = await (await search([-10, -40])).json();
    assert.deepEqual(empty.stations, []);
    assert.equal(externalCalls, 1, 'registered units answer from the database; only the empty region asks OpenStreetMap');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});

test('SOS falls back to cached OpenStreetMap police where the admin registered none', async () => {
  const db = openDatabase(':memory:');
  const insert = db.prepare(`INSERT INTO stations(id,name,lat,lng,address,source_url,opening_hours,map_updated_at,kind,active,managed,description,website,phone)
    VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,?)`);
  insert.run('registered','Delegacia cadastrada',-23.55,-46.61,'','',new Date().toISOString(),'police',1,1,'','','');
  let overpassCalls = 0;
  let overpassQuery = '';
  const routedTo: string[] = [];
  const app = express();
  app.use(express.json());
  registerPoliceRoute(app, db, async (url, options) => {
    if (options?.method === 'POST') {
      overpassCalls++;
      overpassQuery = String(new URLSearchParams(String(options.body)).get('data'));
      return Response.json({ elements: [
        { type: 'node', id: 1, lat: -10.02, lon: -40, tags: { amenity: 'police', name: 'Delegacia de Polícia Civil', phone: '(74) 3000-0000',
          'addr:street': 'Rua A', 'addr:housenumber': '10', 'addr:city': 'Cidade' } },
        { type: 'way', id: 2, center: { lat: -10.05, lon: -40 }, tags: { amenity: 'police' } },
        { type: 'node', id: 3, lat: -10.01, lon: -40, tags: { amenity: 'townhall', name: 'Prefeitura' } },
        { type: 'node', id: 4, lat: -11, lon: -40, tags: { amenity: 'police', name: 'Fora do raio' } }
      ] });
    }
    const target = new URL(String(url));
    if (target.pathname.includes('/table/')) return new Response(null, { status: 501 });
    const points = target.pathname.split('/').at(-1)!.split(';');
    routedTo.push(points[1]);
    const end = points[1].split(',').map(Number);
    return Response.json({ code: 'Ok', routes: [{ distance: 2500, legs: [{ distance: 2500, duration: 300 }],
      geometry: { coordinates: [points[0].split(',').map(Number), end] } }] });
  }, () => {});
  app.use((error: ApiError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status || 500).json({ error: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, originCoords: unknown) => fetch(`http://127.0.0.1:${address.port}/api/sos/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originCoords })
  });
  try {
    db.prepare('INSERT INTO osm_police_cache(cell,stations_json,updated_at) VALUES(?,?,?)')
      .run('-30.0,-50.0', '[]', new Date(Date.now() - 400 * 86_400_000).toISOString());
    const registered = await (await call('nearest-police', [-23.54, -46.61])).json();
    assert.deepEqual(registered.stations.map((s: { name: string }) => s.name), ['Delegacia cadastrada']);
    assert.equal(registered.stations[0].source, undefined);
    assert.equal(overpassCalls, 0, 'a registered unit never triggers an OpenStreetMap lookup');

    const nearby = await (await call('nearest-police', [-10, -40])).json();
    assert.deepEqual(nearby.stations.map((s: { name: string }) => s.name), ['Delegacia de Polícia Civil', 'Posto policial']);
    assert.ok(nearby.stations.every((s: { source?: string }) => s.source === 'osm'));
    assert.equal(nearby.stations[0].phone, '(74) 3000-0000');
    assert.equal(nearby.stations[0].address, 'Rua A, 10 - Cidade');
    assert.match(overpassQuery, /nwr\["amenity"="police"\]\(around:58000,-10,-40\)/);

    // The road route uses the same fallback and the per-region cache.
    const route = await call('police-route', [-10.001, -40.001]);
    assert.equal(route.status, 200);
    const body = await route.json();
    assert.deepEqual(body.station, { name: 'Delegacia de Polícia Civil', coords: [-10.02, -40], source: 'osm' });
    assert.equal(overpassCalls, 1, 'the region is cached after the first lookup');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM osm_police_cache').get() as { n: number }).n, 1,
      'the cell is cached and a cell untouched for over a year was dropped');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
