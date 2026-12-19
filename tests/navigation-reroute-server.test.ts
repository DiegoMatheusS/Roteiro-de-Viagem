import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { resetRoutingHealth } from '../server/routing';

// Recálculo durante a navegação (navigation: true): sem cache por conta, sem
// sugestões de paradas e com o sentido do carro (bearings) no OSRM.
test('recálculo na navegação: rota no sentido do carro, sem sugestões', async () => {
  resetRoutingHealth();
  const urls: string[] = [];
  let refuseBearing = false;
  const mapFetch: typeof fetch = async (url: any) => {
    const text = String(url); urls.push(text);
    if (refuseBearing && text.includes('bearings=')) return new Response(JSON.stringify({ code: 'NoSegment' }));
    const coordinates = text.split('/driving/')[1].split('?')[0].split(';').map((p: string) => p.split(',').map(Number));
    const legs = coordinates.slice(1).map(() => ({ distance: 1000, duration: 60 }));
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 1000 * legs.length, legs,
      geometry: { type: 'LineString', coordinates } }] }));
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rdv-nav-reroute-'));
  const db = openDatabase(':memory:');
  const server = createApi({ db, photoDirectory: directory, mapFetch }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const post = async (route: string, body: unknown) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    const request = { originCoords: [0, 0], destinationCoords: [0, 0.3], manualStops: [], acceptedSuggestions: [],
      roundTrip: false, limits: { mode: 'destination' } };
    const planned = await post('/routes/itinerary', request);
    assert.equal(planned.status, 200);
    assert.ok(!urls.at(-1)!.includes('bearings='));

    const rerouted = await post('/routes/itinerary', { ...request, originCoords: [0, 0.01], navigation: true, originBearing: 271.6 });
    assert.equal(rerouted.status, 200);
    assert.deepEqual(rerouted.body.suggestions, [], 'recálculo não procura sugestões');
    assert.match(urls.at(-1)!, /&bearings=272,60;$/);

    const adjusted = await post('/routes/adjust', { waypoints: [[0, 0.02], [0, 0.1], [0, 0.3]], navigation: true, originBearing: 90 });
    assert.equal(adjusted.status, 200);
    assert.match(urls.at(-1)!, /&bearings=90,60;;$/);

    // Sem rua no sentido do carro perto da origem: pede de novo sem o sentido.
    refuseBearing = true;
    const before = urls.length;
    const fallback = await post('/routes/itinerary', { ...request, originCoords: [0, 0.03], navigation: true, originBearing: 180 });
    assert.equal(fallback.status, 200);
    assert.equal(urls.length - before, 2);
    assert.ok(!urls.at(-1)!.includes('bearings='));

    const invalid = await post('/routes/itinerary', { ...request, originCoords: [0, 0.04], navigation: true, originBearing: 'norte' });
    assert.equal(invalid.status, 200);
    assert.ok(!urls.at(-1)!.includes('bearings='), 'sentido inválido é ignorado');
  } finally {
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
