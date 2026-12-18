import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { seedVacationRoutes } from '../server/vacationRoutes';
import { nearbyPlaceRows } from '../server/maps';
import type { FuelDatabase } from '../server/database';

/** Igual ao SQLite do Cloudflare Durable Object (produção): recusa consulta com
 * mais de 100 parâmetros. O node:sqlite local aceita, por isso o erro só
 * aparecia no app de verdade ("Não foi possível concluir esta ação"). */
function cloudflareLimits(db: FuelDatabase): FuelDatabase {
  const check = (values: unknown[]) => {
    if (values.length > 100) throw new Error(`too many SQL variables (${values.length})`);
  };
  return new Proxy(db, { get(target, key) {
    if (key !== 'prepare') { const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; }
    return (query: string) => {
      const statement = target.prepare(query);
      return { all: (...v: any[]) => { check(v); return statement.all(...v); },
        get: (...v: any[]) => { check(v); return statement.get(...v); },
        run: (...v: any[]) => { check(v); return statement.run(...v); } };
    };
  } }) as FuelDatabase;
}

// OSRM simulado com geometria densa, como uma estrada real (centenas de pontos).
const mapFetch: typeof fetch = async (url: any) => {
  const text = String(url);
  if (!text.includes('/driving/')) return new Response('{"elements":[]}');
  const waypoints = text.split('/driving/')[1].split('?')[0].split(';').map(p => p.split(',').map(Number));
  const coordinates: number[][] = [];
  waypoints.slice(1).forEach((point, i) => {
    const from = waypoints[i];
    for (let step = 0; step < 60; step++) coordinates.push([from[0] + (point[0] - from[0]) * step / 60, from[1] + (point[1] - from[1]) * step / 60]);
  });
  coordinates.push(waypoints.at(-1)!);
  const legs = waypoints.slice(1).map((point, i) => {
    const size = Math.abs(point[0] - waypoints[i][0]) + Math.abs(point[1] - waypoints[i][1]);
    return { distance: size * 100000, duration: size * 6000, steps: [] };
  });
  return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: legs.reduce((s, l) => s + l.distance, 0),
    duration: legs.reduce((s, l) => s + l.duration, 0), legs, geometry: { type: 'LineString', coordinates } }] }));
};

test('every ready vacation route builds its itinerary under the Cloudflare SQL limits', async () => {
  const raw = openDatabase(':memory:');
  seedVacationRoutes(raw);
  // Lugares cadastrados ao longo do caminho, para a busca de sugestões ter o que achar.
  raw.prepare(`INSERT INTO stations(id,name,kind,lat,lng,address,source_url,map_updated_at,active,managed)
    VALUES('praia-1','Praia do teste','beach',-23.79,-45.56,'','',?,1,1)`).run(new Date().toISOString());
  const db = cloudflareLimits(raw);
  const server = createApi({ db, mapFetch }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  try {
    const routes = (await (await fetch(base + '/vacation-routes')).json() as any).items;
    assert.equal(routes.length, 10);
    for (const route of routes) {
      // Mesmo corpo que o Explorar (ToursTab.loadVacationRoute) envia.
      const last = route.stops.at(-1);
      const body = { originCoords: [-23.55, -46.63], destinationCoords: [last.lat, last.lng], roundTrip: false,
        manualStops: route.stops.slice(0, -1).map((stop: any) => ({ id: crypto.randomUUID(), locationId: stop.placeId ?? stop.id, stayMinutes: stop.stayMinutes })),
        acceptedSuggestions: [], limits: { mode: 'destination' } };
      const response = await fetch(base + '/routes/itinerary', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json() as any;
      assert.equal(response.status, 200, `${route.title}: ${JSON.stringify(result)}`);
      assert.ok(result.routePath.length > 10, route.title);
      assert.equal(result.manualStops.length, route.stops.length - 1);
    }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); raw.close(); }
});

test('nearbyPlaceRows splits many points into queries of at most 100 parameters', () => {
  const raw = openDatabase(':memory:');
  const db = cloudflareLimits(raw);
  try {
    const insert = raw.prepare(`INSERT INTO stations(id,name,kind,lat,lng,address,source_url,map_updated_at,active,managed)
      VALUES(?,?,?,?,?,'','',?,1,?)`);
    for (let i = 0; i < 60; i++) insert.run(`p${i}`, `Lugar ${i}`, i % 2 ? 'beach' : 'park', -23 - i * 0.05, -46, new Date().toISOString(), i === 40 ? 1 : 0);
    const points = Array.from({ length: 60 }, (_, i) => [-23 - i * 0.05, -46] as [number, number]);
    const all = nearbyPlaceRows(db, points, 1);
    assert.equal(all.length, 60);
    assert.equal(new Set(all.map(row => row.id)).size, 60);
    assert.equal(all[0].id, 'p40', 'cadastrado pelo admin continua primeiro');
    const beaches = nearbyPlaceRows(db, points, 1, { kinds: ['beach'] });
    assert.equal(beaches.length, 30);
    assert.ok(beaches.every(row => row.kind === 'beach'));
  } finally { raw.close(); }
});
