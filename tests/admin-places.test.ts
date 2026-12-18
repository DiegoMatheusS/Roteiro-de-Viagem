import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { lookupMapPlace } from '../server/maps';
import {seedCuratedDestinations} from '../server/curatedDestinations';

async function fixture(mapFetch: typeof fetch = async () => new Response('{"elements":[]}')) {
  const db = openDatabase(':memory:');
  const server = createApi({ db, mapFetch }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const call = async (route: string, body?: unknown, cookie = '', method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  };
  const account = await call('/auth/register', { email: 'admin-places@example.test', displayName: 'Administrador', password: 'test-password-long-123' });
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(account.body.user.id);
  return { db, call, cookie: account.cookie, close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); } };
}
const draft = { name: 'Local cadastrado', kind: 'fuel', lat: -23.55, lng: -46.63, address: 'Endereço conferido, São Paulo/SP', description: 'Descrição do local', phone: '11999999999', website: 'https://example.test', openingHours: '24/7' };

test('admin finds municipalities by UF and filters nearby registrations, including exact and alternate city spellings', async () => {
  const f = await fixture();
  try {
    seedCuratedDestinations(f.db);
    assert.equal((await f.call('/admin/places/municipalities?q=MG')).status, 401);
    for (const q of ['São Tomé das Letras', 'sao thome das letras, mg']) {
      const result = await f.call(`/admin/places/municipalities?q=${encodeURIComponent(q)}`, undefined, f.cookie);
      assert.deepEqual(result.body.items.map((city: any) => [city.name, city.uf]), [['São Tomé das Letras', 'MG']]);
    }
    const namesakes = (await f.call('/admin/places/municipalities?q=Eldorado', undefined, f.cookie)).body.items;
    assert.ok(namesakes.some((city: any) => city.uf === 'SP' && city.code === 3514809));
    assert.ok(namesakes.some((city: any) => city.uf === 'MS' && city.code === 5003751));
    assert.equal((await f.call('/admin/places/municipalities?q=Manaus%2C%20AM', undefined, f.cookie)).body.items[0].uf, 'AM');
    const local = (await f.call('/admin/places?municipality=3165206', undefined, f.cookie)).body.items;
    assert.deepEqual(local.map((place: any) => place.kind).sort(), ['city', 'fuel', 'fuel', 'hotel', 'hotel', 'inn', 'inn']);
    const city = (await f.call('/addresses/search?q=sao%20thome%20das%20letras')).body.results[0];
    assert.equal(city.id, 'ibge:3165206', 'the normal trip search prioritizes the city center');
  } finally { await f.close(); }
});

test('tourism classification is editable, filters all regions and keeps the destination stops addressable', async () => {
  const f = await fixture();
  try {
    seedCuratedDestinations(f.db);
    const vacations = (await f.call('/places/tourism?purpose=vacation')).body.items;
    assert.deepEqual(new Set(vacations.map((place: any) => place.name)), new Set(['São Tomé das Letras', 'Eldorado']));
    const stops = (await f.call('/places/ibge%3A3165206/travel-support')).body.items;
    assert.deepEqual(stops.map((place: any) => place.kind), ['hotel', 'hotel', 'inn', 'inn', 'fuel', 'fuel']);
    assert.equal((await f.call('/admin/places', {...draft, tourismPurpose: 'vacation'}, f.cookie)).status, 400);
    const path = '/admin/places/ibge%3A3165206';
    const original = vacations.find((place: any) => place.id === 'ibge:3165206');
    const edited = await f.call(path, {...original, tourismPurpose:'day_trip'}, f.cookie, 'PATCH');
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const found = (await f.call('/admin/places?group=tourist&purpose=day_trip', undefined, f.cookie)).body.items;
    assert.deepEqual(found.map((place: any) => place.id), ['ibge:3165206']);
    assert.deepEqual((await f.call('/places/tourism?purpose=day_trip')).body.items.map((place: any) => place.id), ['ibge:3165206']);
    seedCuratedDestinations(f.db);
    assert.equal((await f.call('/places/ibge%3A3165206')).body.tourismPurpose, 'day_trip', 'restarting leaves admin edits intact');
    assert.equal((await f.call(path, {confirmed:true}, f.cookie, 'DELETE')).status, 200);
    seedCuratedDestinations(f.db);
    assert.deepEqual((await f.call('/places/tourism?purpose=day_trip')).body.items, []);
    assert.equal((await f.call('/places/ibge%3A3165206/travel-support')).status, 404);
  } finally { await f.close(); }
});

test('regional map discovery only returns verified places of the selected category near the city', async () => {
  const registered = {type:'node',id:13650332601,tags:{name:'Auto Posto São Thomé',amenity:'fuel'},lat:-21.7200867,lon:-44.9832655};
  const fresh = {type:'node',id:9281,tags:{name:'Posto da consulta',amenity:'fuel'},lat:-21.72,lon:-44.981};
  const f = await fixture(async (_url, init) => {
    const query = (init?.body as URLSearchParams).get('data') ?? '';
    if (query.includes('node(9281)')) return Response.json({ elements: [fresh] });
    assert.match(query, /around:10000,-21\.7218,-44\.9849/);
    assert.match(query, /"amenity"="fuel"/);
    return Response.json({ elements: [registered, fresh, {...fresh,id:90,lat:-23.55,lon:-46.63},
      {...fresh,id:91,tags:{...fresh.tags,access:'private'}}, {...fresh,id:92,tags:{name:'Hotel',tourism:'hotel'}}] });
  });
  try {
    seedCuratedDestinations(f.db);
    const data = {municipality:3165206,kind:'fuel'};
    assert.equal((await f.call('/admin/places/discover', data)).status, 401);
    const response = await f.call('/admin/places/discover', data, f.cookie);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.items.map((place: any) => [place.id, place.registered]),
      [['osm:node:13650332601', true], ['osm:node:9281', false]]);
    const saved = await f.call('/admin/places', {reference: response.body.items[1].sourceUrl, expectedKind:'fuel'}, f.cookie);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.name, fresh.tags.name);
  } finally { await f.close(); }
});

test('admin cadastra todos os tipos solicitados e o app os encontra sem depender do provedor de mapas', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('/admin/places', draft)).status, 401);
    const ordinary = await f.call('/auth/register', { email: 'traveler@example.test', displayName: 'Viajante', password: 'test-password-long-123' });
    assert.equal((await f.call('/admin/places', draft, ordinary.cookie)).status, 403);
    for (const kind of ['fuel', 'restaurant', 'toll', 'supermarket', 'shopping', 'waterfall', 'inn', 'hotel']) {
      const created = await f.call('/admin/places', { ...draft, kind }, f.cookie);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.kind, kind);
      assert.equal(created.body.description, draft.description);
      assert.ok(created.body.id.startsWith('admin:'));
      assert.ok(created.body.sourceUrl.includes('mlat=-23.55'));
      assert.equal((await f.call(`/places/${encodeURIComponent(created.body.id)}`)).body.name, draft.name);
    }
    const stations = await f.call('/stations/search', { points: [[draft.lat, draft.lng]] });
    assert.equal(stations.body.stations.length, 1);
    const places = await f.call('/places/search', { points: [[draft.lat, draft.lng]] });
    assert.deepEqual(places.body.places.map((p: any) => p.kind).sort(), ['restaurant', 'toll', 'supermarket', 'shopping', 'waterfall', 'inn', 'hotel'].sort());
    assert.equal((await f.call('/admin/places', draft, f.cookie)).status, 409);
  } finally { await f.close(); }
});

test('cadastro manual rejeita categoria, coordenadas e site inválidos', async () => {
  const f = await fixture();
  try {
    for (const patch of [{ kind: 'invalid' }, { lat: null }, { lat: '' }, { lat: 91 }, { lng: -181 }, { website: 'javascript:alert(1)' }, { name: ' ' }, { address: '' }]) {
      const result = await f.call('/admin/places', { ...draft, ...patch }, f.cookie);
      assert.equal(result.status, 400, JSON.stringify(patch));
    }
    assert.equal((f.db.prepare('SELECT COUNT(*) AS count FROM stations').get() as any).count, 0);
  } finally { await f.close(); }
});

test('cadastro rápido usa o ponto do GPS ou do mapa sem exigir endereço', async () => {
  const f = await fixture();
  try {
    const gps = { name: 'Hotel da Avenida', kind: 'hotel', lat: -23.55, lng: -46.63, positionSource: 'gps' };
    const pin = { name: 'Padaria do Bairro', kind: 'other', lat: -23.556, lng: -46.636, positionSource: 'map' };
    for (const draft of [gps, pin]) {
      const created = await f.call('/admin/places', draft, f.cookie);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.name, draft.name);
      assert.equal(created.body.kind, draft.kind);
      assert.deepEqual([created.body.lat, created.body.lng], [draft.lat, draft.lng]);
      assert.equal(created.body.address, '');
      assert.match(created.body.sourceUrl, /mlat=-23\.55/);
    }
    assert.equal((await f.call('/admin/places', gps, f.cookie)).status, 409);
    assert.equal((await f.call('/admin/places', { ...pin, lat: null }, f.cookie)).status, 400);
    const found = await f.call('/places/search', { points: [[gps.lat, gps.lng]] });
    assert.deepEqual(found.body.places.map((place: any) => place.name).sort(), [gps.name, pin.name]);
  } finally { await f.close(); }
});

test('diárias de hospedagem passam por revisão e preservam a cotação mais recente', async () => {
  const f = await fixture();
  try {
    const hotel = (await f.call('/admin/places', { ...draft, kind: 'hotel' }, f.cookie)).body;
    const inn = (await f.call('/admin/places', { ...draft, kind: 'inn' }, f.cookie)).body;
    const fuel = (await f.call('/admin/places', draft, f.cookie)).body;
    const traveler = await f.call('/auth/register', {
      email: 'lodging@example.test', displayName: 'Viajante', password: 'test-password-long-123'
    });
    const placePath = `/places/${encodeURIComponent(hotel.id)}`;
    const ratePath = `${placePath}/nightly-rate`;
    const pending = () => f.call('/admin/lodging-rates', undefined, f.cookie);
    const review = (id: string, action: string) => f.call(`/admin/lodging-rates/${id}/review`, { action }, f.cookie);
    const contribute = (price: unknown) => f.call(ratePath, { price }, traveler.cookie);

    assert.deepEqual((await f.call(ratePath)).body, { rate: null });
    assert.equal((await f.call(ratePath, { price: 321.79 })).status, 401);
    assert.equal((await f.call(`/places/${encodeURIComponent(fuel.id)}/nightly-rate`)).status, 404);
    assert.equal((await f.call(`/admin${ratePath}`, { price: 321.79 }, traveler.cookie)).status, 403);
    for (const price of [0, -1, '320', 321.799]) assert.equal((await contribute(price)).status, 400);

    assert.equal((await contribute(321.79)).status, 201);
    assert.equal((await contribute(321.79)).status, 201);
    assert.deepEqual((await f.call(ratePath)).body, { rate: null });
    assert.equal((await f.call('/admin/summary', undefined, f.cookie)).body.lodgingRates, 1);
    const first = (await pending()).body.items;
    assert.equal(first.length, 1);
    assert.equal(first[0].price, 321.79);
    assert.equal((await review(first[0].id, 'approve')).status, 200);
    assert.deepEqual((await f.call(ratePath)).body, {
      rate: { price: 321.79, observedAt: first[0].observedAt }
    });

    assert.equal((await contribute(500)).status, 201);
    const rejected = (await pending()).body.items[0];
    assert.equal((await review(rejected.id, 'reject')).status, 200);
    assert.equal((await review(rejected.id, 'approve')).status, 404);
    assert.equal((await f.call(ratePath)).body.rate.price, 321.79);

    assert.equal((await contribute(330)).status, 201);
    const older = (await pending()).body.items[0];
    assert.equal((await f.call(`/admin${ratePath}`, { price: 425.75 }, f.cookie)).status, 201);
    assert.equal((await review(older.id, 'approve')).status, 200);
    assert.equal((await f.call(ratePath)).body.rate.price, 425.75);
    assert.equal((await pending()).body.total, 0);
    assert.equal((await f.call('/admin/summary', undefined, f.cookie)).body.prices, 0);

    const innPath = `/places/${encodeURIComponent(inn.id)}/nightly-rate`;
    assert.equal((await f.call(`/admin${innPath}`, { price: 150 }, f.cookie)).status, 201);
    assert.equal((await f.call(innPath)).body.rate.price, 150);
    assert.equal((await f.call(`/admin${placePath}`, { confirmed: true }, f.cookie, 'DELETE')).status, 200);
    assert.equal((await f.call(ratePath)).status, 404);
  } finally { await f.close(); }
});

test('SOS prioriza cadastros policiais ativos e só usa o OpenStreetMap onde não há cadastro', async () => {
  const manual = { ...draft, kind: 'police', name: 'Delegacia da Vila', lat: -23.542, lng: -46.66 };
  const imported = { type: 'node', id: 8901, lat: -23.55, lon: -46.66,
    tags: { amenity: 'police', name: 'Posto rodoviário do teste' } };
  const osmReference = (id: number) => ({ reference: `https://www.openstreetmap.org/node/${id}`, expectedKind: 'police' });
  let providerUp = false;
  let discoveryCalls = 0;
  const routedTo: number[] = [];
  const f = await fixture(async (url, options) => {
    if (options?.method === 'POST') {
      const query = new URLSearchParams(String(options.body)).get('data') || '';
      if (query.includes('node(8901)')) return Response.json({ elements: [imported] });
      if (query.includes('node(8902)')) return Response.json({ elements: [
        { ...imported, id: 8902, tags: { amenity: 'restaurant', name: 'Restaurante' } }
      ] });
      if (query.includes('node(8903)')) return Response.json({ elements: [
        { ...imported, id: 8903, tags: { ...imported.tags, access: 'private' } }
      ] });
      discoveryCalls++;
      if (!providerUp) return new Response(null, { status: 503 });
      return Response.json({ elements: [imported, { type: 'node', id: 8904, lat: manual.lat, lon: manual.lng,
        tags: { amenity: 'police', name: 'DELEGACIA DA VILA' } }] });
    }
    const target = new URL(String(url));
    // Any provider's table service (the fallback router lives under a path prefix).
    if (target.pathname.includes('/table/')) return new Response(null, { status: 501 });
    const coords = target.pathname.split('/').at(-1)!.split(';').map(point => point.split(',').map(Number));
    routedTo.push(coords[1][1]);
    const distance = coords[1][1] === manual.lat ? 900 : 1800;
    return Response.json({ code: 'Ok', routes: [{ distance, legs: [{ distance, duration: 60 }],
      geometry: { coordinates: coords } }] });
  });
  const search = () => f.call('/sos/police-route', { originCoords: [-23.54, -46.66] });
  try {
    const manualResult = await f.call('/admin/places', manual, f.cookie);
    assert.equal(manualResult.status, 201);
    const importResult = await f.call('/admin/places', osmReference(8901), f.cookie);
    assert.equal(importResult.status, 201);
    assert.equal(importResult.body.kind, 'police');
    for (const id of [8902, 8903]) assert.equal((await f.call('/admin/places', osmReference(id), f.cookie)).status, 422);
    const places = (await f.call('/admin/places?kind=police', undefined, f.cookie)).body.items;
    assert.equal(places.length, 2);
    assert.ok(places.every((place: any) => place.kind === 'police'));
    const route = await search();
    assert.equal(route.status, 200);
    assert.deepEqual(route.body.station, { name: manual.name, coords: [manual.lat, manual.lng] });
    assert.equal(discoveryCalls, 0, 'uma rota local válida não consulta o Overpass');
    assert.deepEqual(routedTo.sort((a, b) => a - b), [imported.lat, manual.lat]);
    const remove = (id: string) => f.call(`/admin/places/${encodeURIComponent(id)}`, { confirmed: true }, f.cookie, 'DELETE');
    assert.equal((await remove(manualResult.body.id)).status, 200);
    providerUp = true;
    assert.equal((await search()).body.station.name, imported.tags.name);
    assert.equal(discoveryCalls, 0, 'com cadastro ativo, não consulta a fonte externa');
    assert.equal((await remove(importResult.body.id)).status, 200);
    const fallback = await search();
    assert.equal(fallback.status, 200);
    assert.deepEqual(fallback.body.station, { name: 'DELEGACIA DA VILA', coords: [manual.lat, manual.lng], source: 'osm' });
    assert.equal(discoveryCalls, 1, 'sem cadastro ativo, o SOS consulta o OpenStreetMap uma vez por região');
  } finally { await f.close(); }
});

test('pedágio manual publica tarifas por categoria, atualiza posição e respeita exclusão e reativação', async () => {
  const f = await fixture();
  try {
    const place = (await f.call('/admin/places', { ...draft, kind: 'toll', lat: 0, lng: 0.01 }, f.cookie)).body;
    const route = { routePath: [[0, 0], [0, 0.02]], vehicleType: 'car' };
    const observedAt = new Date().toISOString();
    const endpoint = `/admin/places/${encodeURIComponent(place.id)}/tariffs`;
    assert.equal((await f.call(endpoint, { confirmed: true, vehicleType: 'car', price: 12.123, observedAt }, f.cookie)).status, 400);
    assert.equal((await f.call(endpoint, { confirmed: true, vehicleType: 'car', price: 12.5, observedAt }, f.cookie)).status, 201);
    assert.equal((await f.call(endpoint, { confirmed: true, vehicleType: 'motorcycle', price: 0, observedAt }, f.cookie)).status, 201);
    assert.equal((await f.call('/tolls/route', route)).body.knownCost, 12.5);
    assert.equal((await f.call('/tolls/route', { ...route, vehicleType: 'motorcycle' })).body.tolls[0].price, 0);
    const edit = `/admin/places/${encodeURIComponent(place.id)}`;
    const body = { ...draft, kind: 'toll', name: 'Pedágio revisado', active: true, lat: 0, lng: 0.011 };
    assert.equal((await f.call(edit, body, f.cookie, 'PATCH')).status, 200);
    const updated = (await f.call('/tolls/route', route)).body.tolls[0];
    assert.equal(updated.name, body.name); assert.deepEqual(updated.coords, [0, 0.011]);
    assert.equal((await f.call(edit, { confirmed: true }, f.cookie, 'DELETE')).status, 200);
    assert.equal((await f.call('/tolls/route', route)).body.tolls.length, 0);
    assert.equal((await f.call(edit, body, f.cookie, 'PATCH')).status, 200);
    assert.equal((await f.call('/tolls/route', route)).body.knownCost, 12.5);
    assert.equal((f.db.prepare('SELECT COUNT(*) AS count FROM toll_entries').get() as any).count, 2);
  } finally { await f.close(); }
});

test('importação reconhece cachoeira, pedágio, mercado, shopping e pousada', async () => {
  for (const [tags, kind] of [[{ waterway: 'waterfall' }, 'waterfall'], [{ barrier: 'toll_booth' }, 'toll'], [{ highway: 'toll_gantry' }, 'toll'], [{ shop: 'supermarket' }, 'supermarket'], [{ shop: 'mall' }, 'shopping'], [{ tourism: 'guest_house' }, 'inn']] as const) {
    const place = await lookupMapPlace('https://www.openstreetmap.org/node/456', async () => new Response(JSON.stringify({ elements: [{ type: 'node', id: 456, lat: -23.55, lon: -46.63, tags }] })));
    assert.equal(place.kind, kind);
  }
});

test('comentários de pedágio descoberto no mapa aguardam aprovação do admin', async () => {
  const f = await fixture(async () => new Response(JSON.stringify({ elements: [{ type: 'node', id: 986, lat: 0, lon: 0.01, tags: { barrier: 'toll_booth', name: 'Pedágio dos comentários' } }] })));
  try {
    await f.call('/tolls/route', { routePath: [[0, 0], [0, 0.02]], vehicleType: 'car' });
    const traveler = await f.call('/auth/register', { email: 'commenter@example.test', displayName: 'Viajante', password: 'test-password-long-123' });
    const route = '/places/osm%3Anode%3A986/comments';
    assert.equal((await f.call(route, { body: 'Experiência no pedágio' }, traveler.cookie)).status, 201);
    assert.equal((await f.call(route)).body.items.length, 0);
    const pending = (await f.call('/admin/comments', undefined, f.cookie)).body.items[0];
    assert.equal(pending.placeName, 'Pedágio dos comentários');
    assert.equal((await f.call(`/admin/review/comments/${pending.id}`, { action: 'approve' }, f.cookie)).status, 200);
    assert.equal((await f.call(route)).body.items[0].body, 'Experiência no pedágio');
    assert.equal((await f.call(route, { body: 'Sem login' })).status, 401);
  } finally { await f.close(); }
});

test('admin pode cadastrar, filtrar e publicar novos tipos de pontos turísticos', async () => {
  const f = await fixture();
  try {
    for (const kind of ['beach', 'trail', 'landmark', 'historic', 'nature_reserve', 'attraction', 'museum', 'park', 'viewpoint', 'waterfall']) {
      const result = await f.call('/admin/places', { ...draft, kind }, f.cookie);
      assert.equal(result.status, 201, JSON.stringify(result.body));
    }
    const response = await f.call('/admin/places?group=tourist', undefined, f.cookie);
    assert.equal(response.status, 200);
    assert.equal(response.body.total, 10);
    assert.ok(response.body.items.every((item: any) => item.kind !== 'fuel'));
  } finally { await f.close(); }
});

test('troca de categoria preserva identidade, fotos, comentários e histórico de preços', async () => {
  const f = await fixture();
  try {
    const place = (await f.call('/admin/places', draft, f.cookie)).body;
    const path = `/admin/places/${encodeURIComponent(place.id)}`;
    const account = f.db.prepare('SELECT id FROM users').get() as any;
    f.db.prepare('INSERT INTO photos(id,station_id,user_id,filename,created_at,image_data) VALUES(?,?,?,?,?,?)')
      .run('photo-category', place.id, account.id, 'existing.jpg', new Date().toISOString(), Buffer.from([1, 2, 3]));
    assert.equal((await f.call(`/places/${encodeURIComponent(place.id)}/comments`, { body: 'Comentário existente' }, f.cookie)).status, 201);
    assert.equal((await f.call(`/admin/stations/${encodeURIComponent(place.id)}/prices`, {
      confirmed: true, observedAt: new Date().toISOString(), prices: [{ fuelType: 'gasolina_comum', price: 5.99 }]
    }, f.cookie)).status, 201);
    const before = ['photos', 'comments', 'prices'].map(table => f.db.prepare(`SELECT * FROM ${table}`).all());
    for (const kind of ['viewpoint', 'shopping', 'fuel']) {
      const changed = await f.call(path, { ...draft, kind, active: true }, f.cookie, 'PATCH');
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.id, place.id);
      assert.equal(changed.body.kind, kind);
      assert.equal(changed.body.sourceUrl, place.sourceUrl);
      assert.deepEqual([changed.body.lat, changed.body.lng], [place.lat, place.lng]);
      assert.equal((await f.call(`/places/${encodeURIComponent(place.id)}`)).body.kind, kind);
      const stations = (await f.call('/stations/search', { points: [[draft.lat, draft.lng]] })).body.stations;
      assert.equal(stations.some((item: any) => item.id === place.id), kind === 'fuel');
      const places = (await f.call('/places/search', { points: [[draft.lat, draft.lng]] })).body.places;
      assert.equal(places.some((item: any) => item.id === place.id && item.kind === kind), kind !== 'fuel');
    }
    assert.equal((f.db.prepare('SELECT COUNT(*) AS total FROM stations').get() as any).total, 1);
    assert.deepEqual(['photos', 'comments', 'prices'].map(table => f.db.prepare(`SELECT * FROM ${table}`).all()), before);
    assert.equal((await f.call(`${path}/history`, undefined, f.cookie)).body.items[0].price, 5.99);
    const changes = f.db.prepare("SELECT notes FROM moderation_actions WHERE target_type='places' AND target_id=? AND action='update' ORDER BY rowid").all(place.id) as any[];
    assert.deepEqual(changes.map(row => {
      const note = JSON.parse(row.notes); return [note.before.kind, note.after.kind];
    }), [['fuel', 'viewpoint'], ['viewpoint', 'shopping'], ['shopping', 'fuel']]);
  } finally { await f.close(); }
});

test('edição de categoria exige admin, rejeita valores inválidos e evita duplicatas sem alterar dados', async () => {
  const f = await fixture();
  try {
    const place = (await f.call('/admin/places', { ...draft, kind: 'viewpoint' }, f.cookie)).body;
    await f.call('/admin/places', { ...draft, kind: 'shopping' }, f.cookie);
    const path = `/admin/places/${encodeURIComponent(place.id)}`;
    const patch = { ...draft, kind: 'shopping', active: true };
    assert.equal((await f.call(path, patch, '', 'PATCH')).status, 401);
    const traveler = await f.call('/auth/register', { email: 'category-traveler@example.test', displayName: 'Viajante', password: 'test-password-long-123' });
    assert.equal((await f.call(path, patch, traveler.cookie, 'PATCH')).status, 403);
    const before = f.db.prepare('SELECT * FROM stations WHERE id=?').get(place.id);
    for (const kind of ['invalid', '', null, false, 1, {}, []]) {
      assert.equal((await f.call(path, { ...patch, kind, description: 'Não deve ser gravado' }, f.cookie, 'PATCH')).status, 400);
      assert.deepEqual(f.db.prepare('SELECT * FROM stations WHERE id=?').get(place.id), before);
    }
    assert.equal((await f.call(path, patch, f.cookie, 'PATCH')).status, 409);
    assert.deepEqual(f.db.prepare('SELECT * FROM stations WHERE id=?').get(place.id), before);
    assert.equal((f.db.prepare("SELECT COUNT(*) AS total FROM moderation_actions WHERE action='update'").get() as any).total, 0);
    // Uma cópia pode ser reclassificada enquanto desativada, mas não duplicar o ponto ao reativar.
    assert.equal((await f.call(path, { ...patch, active: false }, f.cookie, 'PATCH')).status, 200);
    assert.equal((await f.call(path, patch, f.cookie, 'PATCH')).status, 409);
    const { kind: _kind, ...legacy } = draft;
    const edited = await f.call(path, { ...legacy, name: 'Nome revisado', active: false }, f.cookie, 'PATCH');
    assert.equal(edited.status, 200);
    assert.equal(edited.body.kind, 'shopping', 'clientes anteriores que omitem kind preservam a categoria');
  } finally { await f.close(); }
});

test('pedágio reclassificado deixa a cobrança da rota e recupera as tarifas ao voltar à categoria', async () => {
  const f = await fixture();
  try {
    const place = (await f.call('/admin/places', { ...draft, kind: 'toll', lat: 0, lng: 0.01 }, f.cookie)).body;
    const path = `/admin/places/${encodeURIComponent(place.id)}`;
    assert.equal((await f.call(`${path}/tariffs`, { confirmed: true, vehicleType: 'car', price: 12.5, observedAt: new Date().toISOString() }, f.cookie)).status, 201);
    const route = { routePath: [[0, 0], [0, 0.02]], vehicleType: 'car' };
    assert.equal((await f.call('/tolls/route', route)).body.knownCost, 12.5);
    assert.equal((await f.call(path, { ...place, kind: 'landmark', active: true }, f.cookie, 'PATCH')).status, 200);
    assert.equal((await f.call('/tolls/route', route)).body.tolls.length, 0);
    assert.equal((await f.call(path, { ...place, kind: 'toll', active: true }, f.cookie, 'PATCH')).status, 200);
    assert.equal((await f.call('/tolls/route', route)).body.knownCost, 12.5);
    assert.equal((f.db.prepare('SELECT COUNT(*) AS total FROM toll_entries').get() as any).total, 1);
  } finally { await f.close(); }
});

test('admin registers peak and lighthouse kinds manually', async () => {
  const f = await fixture();
  try {
    for (const kind of ['peak', 'lighthouse']) {
      const created = await f.call('/admin/places', { ...draft, kind, name: `Local ${kind}` }, f.cookie);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.kind, kind);
    }
    const tourist = (await f.call('/admin/places?group=tourist', undefined, f.cookie)).body.items;
    assert.deepEqual(tourist.map((place: any) => place.kind).sort(), ['lighthouse', 'peak']);
  } finally { await f.close(); }
});

test('admin search finds half words with or without accents, including places edited after startup and deactivated ones', async () => {
  const f = await fixture();
  try {
    const insert = f.db.prepare('INSERT INTO stations(id,name,lat,lng,address,source_url,map_updated_at,kind,active) VALUES(?,?,?,?,?,?,?,?,?)');
    insert.run('ativo', 'Praia de Maresias', -23.79, -45.56, 'Maresias, São Sebastião, SP', '', '2026-12-18', 'beach', 1);
    insert.run('inativo', 'Posto Açaí Desativado', -23.79, -45.56, 'Centro, São Sebastião, SP', '', '2026-12-18', 'fuel', 0);
    insert.run('sem-endereco', 'Mirante São João', -23.7, -45.5, '', '', '2026-12-18', 'viewpoint', 1);
    const ids = async (q: string) => (await f.call('/admin/places?q=' + encodeURIComponent(q), undefined, f.cookie)).body.items.map((p: any) => p.id).sort();
    assert.deepEqual(await ids('mares'), ['ativo']);
    assert.deepEqual(await ids('sao sebast'), ['ativo', 'inativo'], 'sem acento acha ativo e desativado');
    assert.deepEqual(await ids('São Sebastião'), ['ativo', 'inativo'], 'com acento também');
    assert.deepEqual(await ids('desativ'), ['inativo'], 'desativado continua encontrável pelo nome');
    assert.deepEqual(await ids('acai'), ['inativo']);
    assert.deepEqual(await ids('mirante joao'), ['sem-endereco'], 'local sem endereço é achado pelo nome');
    f.db.prepare("UPDATE stations SET name='Praia de Maresias Editada' WHERE id='ativo'").run();
    assert.deepEqual(await ids('editada maresias'), ['ativo'], 'edição depois do início do servidor');
    assert.deepEqual(await ids('100%'), []);
  } finally { await f.close(); }
});
