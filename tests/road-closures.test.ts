import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../server/app';
import { openDatabase } from '../server/db';
import { createRoadClosureService } from '../server/roadClosures';
import { findBlockingRoadClosure, roadClosureState, type RoadClosure } from '../src/services/roadClosures';

const now = Date.now();
const start = new Date(now - 600_000).toISOString();
const end = new Date(now + 600_000).toISOString();
const future = new Date(now + 300_000).toISOString();
const closure: RoadClosure = {
  id: 'road-closed', title: 'Rua em obras', startsAt: start, endsAt: end,
  path: [[-23.54, -46.626], [-23.54, -46.624]]
};
const direct: [number, number][] = [[-23.54, -46.63], [-23.54, -46.62]];
const detour: [number, number][] = [direct[0], [-23.543, -46.63], [-23.543, -46.62], direct[1]];
const area = { south: -23.55, north: -23.53, west: -46.64, east: -46.61 };
const key = 'test-provider-key';
const geoJsonPath = (path: [number, number][]) => path.map(([lat, lon]) => [lon, lat]);
const incident = (properties: Record<string, unknown> = {}, geometry = {
  type: 'LineString', coordinates: geoJsonPath(closure.path)
}) => ({
  type: 'Feature', geometry,
  properties: {
    id: closure.id, iconCategory: 'roadClosed', timeValidity: 'present',
    from: closure.title, startTime: start, endTime: end, ...properties
  }
});

test('bloqueia apenas o trecho da via que coincide com a interdição ativa', () => {
  const crossing: [number, number][] = [[-23.541, -46.625], [-23.539, -46.625]];
  const parallel: [number, number][] = [[-23.5402, -46.63], [-23.5402, -46.62]];
  assert.equal(findBlockingRoadClosure(direct, [closure], now), closure);
  assert.equal(findBlockingRoadClosure(detour, [closure], now), null);
  assert.equal(findBlockingRoadClosure(crossing, [closure], now), null);
  assert.equal(findBlockingRoadClosure(parallel, [closure], now), null);
  assert.equal(findBlockingRoadClosure(direct, [{ ...closure, startsAt: future }], now), null);
  assert.equal(findBlockingRoadClosure(direct, [closure], now + 600_000), null);
});

test('consulta segura e compartilhada entre o mapa e as rotas reconhece interdições programadas', async () => {
  let count = 0, time = now;
  const service = createRoadClosureService({ key: () => key, clock: () => time, fetcher: async (url, init) => {
    count++;
    const endpoint = new URL(String(url));
    assert.equal(endpoint.origin, 'https://api.tomtom.com');
    assert.equal(endpoint.pathname, '/maps/orbis/traffic/incidents/details');
    assert.equal(endpoint.searchParams.get('bbox'), '-47,-24,-46.5,-23.5');
    assert.equal(endpoint.searchParams.get('iconCategories'), 'roadClosed');
    assert.equal(endpoint.searchParams.get('timeValidity'), 'present,future');
    assert.ok(!endpoint.href.includes(key));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('TomTom-Api-Key'), key);
    assert.equal(headers.get('TomTom-Api-Version'), '2');
    assert.match(headers.get('Attributes')!, /geometry\(type,coordinates\)/);
    assert.equal(init?.redirect, 'manual');
    return Response.json({ incidents: [
      incident(),
      incident({ id: 'scheduled', timeValidity: 'future', probabilityOfOccurrence: 'certain', startTime: future }),
      incident({ id: 'uncertain', timeValidity: 'future', probabilityOfOccurrence: 'risk_of', startTime: future }),
      incident({ id: 'missing-start', timeValidity: 'future', probabilityOfOccurrence: 'certain', startTime: null }),
      incident({ id: 'lane', iconCategory: 'laneClosed' }),
      incident({ id: 'point' }, { type: 'Point', coordinates: geoJsonPath(closure.path) }),
      incident({ id: 'expired', startTime: new Date(now - 1_000_000).toISOString(), endTime: start }),
      { properties: { id: 'malformed', iconCategory: 'roadClosed', timeValidity: 'present' } }
    ] });
  } });
  const [viewport, along] = await Promise.all([service.viewport(area), service.alongRoutes([direct])]);
  assert.equal(count, 1, 'mesma célula tem uma consulta pendente compartilhada');
  assert.equal(viewport.available, true);
  assert.deepEqual(viewport.closures, along);
  assert.deepEqual(along.map(item => item.id), ['road-closed', 'scheduled']);
  assert.deepEqual(along[0].path, closure.path);
  assert.equal(roadClosureState(along[1], time), 'scheduled');
  assert.equal(roadClosureState(along[1], Date.parse(future)), 'active');
  assert.equal(roadClosureState(along[1], Date.parse(end)), 'expired');
  time += 60_001;
  await service.viewport(area);
  assert.equal(count, 2, 'atualiza o feed sem preservar incidentes indefinidamente');
});

test('falha do provedor não expõe a chave nem interrompe a navegação normal', async () => {
  let calls = 0;
  const service = createRoadClosureService({ key: () => key, fetcher: async () => {
    calls++;
    return new Response(key, { status: 403 });
  } });
  assert.deepEqual(await service.viewport(area), { available: false, closures: [] });
  assert.deepEqual(await service.alongRoutes([direct]), []);
  assert.equal(calls, 1, 'as consultas recuam quando o provedor está indisponível');
});

test('API omite a via interditada, retorna desvio verificado e rejeita quando não há desvio', async () => {
  let canDetour = true;
  const db = openDatabase(':memory:');
  const mapFetch: typeof fetch = async url => {
    const choices = new URL(String(url)).searchParams.has('alternatives') && canDetour ? [direct, detour] : [direct];
    return Response.json({ code: 'Ok', routes: choices.map((route, i) => ({
      distance: 1000 + i * 400, duration: 120 + i * 60, legs: [{ distance: 1000 + i * 400, duration: 120 + i * 60, steps: [] }],
      geometry: { type: 'LineString', coordinates: geoJsonPath(route) }
    })) });
  };
  const server = createApi({ db, migrateLocalPhotos: false, mapFetch,
    traffic: { key: () => key, fetcher: async () => Response.json({ incidents: [incident()] }) }
  }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = `http://127.0.0.1:${address.port}/api`;
  const call = (path: string) => fetch(api + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originCoords: direct[0], destinationCoords: direct[1],
      manualStops: [], limits: { mode: 'destination' } })
  });
  try {
    const overlay = await fetch(api + '/traffic/closures?south=-23.55&north=-23.53&west=-46.64&east=-46.61');
    assert.equal(overlay.status, 200);
    assert.deepEqual((await overlay.json()).closures, [closure]);
    assert.equal((await fetch(api + '/traffic/closures?south=-90&north=90&west=-180&east=180')).status, 400);

    const alternatives = await call('/routes/alternatives');
    assert.equal(alternatives.status, 200);
    const { options }: { options: { routePath: [number, number][] }[] } = await alternatives.json();
    assert.deepEqual(options.map(option => option.routePath), [detour]);

    const itinerary = await call('/routes/itinerary');
    assert.equal(itinerary.status, 200);
    assert.deepEqual((await itinerary.json()).routePath, detour);

    canDetour = false;
    for (const path of ['/routes/alternatives', '/routes/itinerary']) {
      const blocked = await call(path);
      assert.equal(blocked.status, 422);
      assert.equal((await blocked.json()).code, 'ROAD_CLOSED');
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
