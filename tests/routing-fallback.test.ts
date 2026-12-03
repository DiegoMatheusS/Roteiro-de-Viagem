import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRouting, orderedRoutingUrls, resetRoutingHealth, routingBaseUrls } from '../server/routing';
import { roadRoute } from '../server/maps';

const ok = (distance = 1000) => Response.json({ code: 'Ok', routes: [{ distance, legs: [{ distance, duration: 60 }] }] });

test('routing defaults to two OSRM providers and accepts a configured list', () => {
  const previous = process.env.ROUTING_URL;
  try {
    delete process.env.ROUTING_URL;
    assert.deepEqual(routingBaseUrls(), ['https://router.project-osrm.org', 'https://routing.openstreetmap.de/routed-car']);
    process.env.ROUTING_URL = 'https://osrm.example.com/, https://backup.example.com ,ftp://ignored';
    assert.deepEqual(routingBaseUrls(), ['https://osrm.example.com', 'https://backup.example.com']);
  } finally {
    if (previous === undefined) delete process.env.ROUTING_URL; else process.env.ROUTING_URL = previous;
  }
});

test('a failing primary router falls back at once and is deprioritized', async () => {
  resetRoutingHealth();
  const hosts: string[] = [];
  const fetcher = (async (url: string) => {
    const host = new URL(url).host;
    hosts.push(host);
    if (host === 'router.project-osrm.org') return new Response(null, { status: 503 });
    return ok();
  }) as typeof fetch;
  const first = await fetchRouting('/route/v1/driving/1,1;2,2', fetcher);
  assert.equal(first.status, 200);
  assert.deepEqual(hosts, ['router.project-osrm.org', 'routing.openstreetmap.de']);
  await fetchRouting('/route/v1/driving/1,1;2,3', fetcher);
  assert.equal(orderedRoutingUrls()[0], 'https://routing.openstreetmap.de/routed-car',
    'after repeated failures the healthy router goes first');
  hosts.length = 0;
  await fetchRouting('/route/v1/driving/1,1;2,4', fetcher);
  assert.deepEqual(hosts, ['routing.openstreetmap.de']);
  resetRoutingHealth();
});

test('a slow primary router is hedged and the first answer wins', async () => {
  resetRoutingHealth();
  let cancelled = 0;
  const fetcher = ((url: string, init?: RequestInit) => {
    if (new URL(url).host === 'router.project-osrm.org') {
      return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => {
        cancelled++;
        reject(init!.signal!.reason);
      }, { once: true }));
    }
    return Promise.resolve(ok(4200));
  }) as typeof fetch;
  const started = Date.now();
  const road = await roadRoute([[-23.5, -46.6], [-23.6, -46.7]], fetcher);
  assert.equal(road.distanceKm, 4.2);
  assert.ok(Date.now() - started < 5_000, 'the slow router does not hold the route until its timeout');
  assert.equal(cancelled, 1, 'the losing request is cancelled');
  resetRoutingHealth();
});

test('a definitive "no route" answer is not retried elsewhere and all failures surface', async () => {
  resetRoutingHealth();
  let calls = 0;
  const noRoute = (async () => { calls++; return Response.json({ code: 'NoRoute' }); }) as typeof fetch;
  await assert.rejects(roadRoute([[-23.5, -46.6], [-23.6, -46.8]], noRoute), /Não foi encontrado um trajeto/);
  assert.equal(calls, 1);
  calls = 0;
  const down = (async () => { calls++; throw new Error('offline'); }) as typeof fetch;
  await assert.rejects(fetchRouting('/route/v1/driving/1,1;2,2', down), /offline/);
  assert.equal(calls, 2);
  resetRoutingHealth();
});
