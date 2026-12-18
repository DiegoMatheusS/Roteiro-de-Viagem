import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { seedVacationRoutes } from '../server/vacationRoutes';

const emptyMap: typeof fetch = async () => new Response('{"elements":[]}');
// OSRM falso: reta entre os pontos pedidos, para o itinerário calcular.
const osrm: typeof fetch = async (url: any) => {
  if (!String(url).includes('/driving/')) return emptyMap(url);
  const coordinates = String(url).split('/driving/')[1].split('?')[0].split(';').map((p: string) => p.split(',').map(Number));
  const legs = coordinates.slice(1).map(() => ({ distance: 1000, duration: 60 }));
  return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: legs.length * 1000, duration: legs.length * 60, legs,
    geometry: { type: 'LineString', coordinates } }] }));
};

async function fixture(mapFetch: typeof fetch = emptyMap) {
  const db = openDatabase(':memory:');
  const server = createApi({ db, mapFetch }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const call = async (route: string, body?: unknown, cookie = '', method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + route, { method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any,
      cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  };
  const register = async (email: string, admin = false) => {
    const account = await call('/auth/register',
      { email, displayName: email.split('@')[0], password: 'test-password-long-123' });
    if (admin) db.prepare("UPDATE users SET role='admin' WHERE id=?").run(account.body.user.id);
    return { cookie: account.cookie, id: account.body.user.id as string };
  };
  const admin = await register('admin-ferias@example.test', true);
  return { db, call, admin,
    close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); } };
}

const draft = { title: 'Rota de teste', description: 'Trajeto de férias', state: 'SP', icon: 'waves',
  published: true, sortOrder: 5,
  stops: [
    { name: 'São Sebastião', address: 'São Sebastião, SP', lat: -23.7951, lng: -45.4143, stayMinutes: 60 },
    { name: 'Ubatuba', address: 'Ubatuba, SP', lat: -23.4332, lng: -45.0834, stayMinutes: 0 },
  ] };

test('seed brings the 10 SP/MG vacation routes once and admin CRUD publishes/unpublishes', async () => {
  const f = await fixture();
  try {
    seedVacationRoutes(f.db);
    seedVacationRoutes(f.db);
    const seeded = (await f.call('/vacation-routes')).body.items;
    assert.equal(seeded.length, 10);
    assert.deepEqual(seeded.map((route: any) => route.title), [
      'Litoral Norte', 'Serra da Mantiqueira', 'Interior das Águas', 'Vale do Ribeira',
      'Estrada Real', 'Circuito das Águas', 'Canastra e Furnas',
      'Serra do Cipó e Diamantina', 'Mantiqueira Mineira', 'São Thomé das Letras e cachoeiras']);
    assert.deepEqual(seeded[9].stops.map((stop: any) => stop.name),
      ['Mirante do Cruzeiro', 'Gruta do Carimbado', 'Cachoeira Véu de Noiva', 'Carrancas', 'Aiuruoca']);
    assert.deepEqual(seeded[4].stops.map((stop: any) => stop.name),
      ['Ouro Preto', 'Mariana', 'Congonhas', 'Tiradentes', 'São João del Rei']);

    // Sem login de admin não cadastra.
    assert.equal((await f.call('/admin/vacation-routes', draft)).status, 401);
    const created = await f.call('/admin/vacation-routes', draft, f.admin.cookie);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.stops.length, 2);
    assert.ok(created.body.stops[0].id.startsWith('vacation-stop:'));

    // Parada inválida e rota com uma parada só são recusadas.
    assert.equal((await f.call('/admin/vacation-routes',
      { ...draft, stops: [draft.stops[0]] }, f.admin.cookie)).status, 400);
    assert.equal((await f.call('/admin/vacation-routes',
      { ...draft, stops: [{ name: 'X', lat: 999, lng: 0 }, draft.stops[1]] }, f.admin.cookie)).status, 400);

    // Despublicar some da leitura pública, continua no admin.
    const edited = await f.call(`/admin/vacation-routes/${encodeURIComponent(created.body.id)}`,
      { ...draft, published: false, title: 'Rota de teste editada' }, f.admin.cookie, 'PATCH');
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.ok(!(await f.call('/vacation-routes')).body.items
      .some((route: any) => route.id === created.body.id));
    assert.ok((await f.call('/admin/vacation-routes', undefined, f.admin.cookie)).body.items
      .some((route: any) => route.title === 'Rota de teste editada' && !route.published));

    // Apagar exige confirmação e não ressuscita no seed.
    assert.equal((await f.call(`/admin/vacation-routes/${encodeURIComponent(created.body.id)}`,
      {}, f.admin.cookie, 'DELETE')).status, 400);
    assert.equal((await f.call(`/admin/vacation-routes/${encodeURIComponent(created.body.id)}`,
      { confirmed: true }, f.admin.cookie, 'DELETE')).status, 200);
    seedVacationRoutes(f.db);
    assert.equal((await f.call('/vacation-routes')).body.items.length, 10);
  } finally { await f.close(); }
});

test('stop can point to a registered place and keeps its snapshot', async () => {
  const f = await fixture();
  try {
    const place = await f.call('/admin/places', { name: 'Praia cadastrada', kind: 'beach',
      lat: -23.79, lng: -45.56, address: 'Maresias, São Sebastião/SP' }, f.admin.cookie);
    assert.equal(place.status, 201, JSON.stringify(place.body));
    const created = await f.call('/admin/vacation-routes', { ...draft, stops: [
      { placeId: place.body.id, stayMinutes: 120 }, draft.stops[1]] }, f.admin.cookie);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.stops[0].placeId, place.body.id);
    assert.equal(created.body.stops[0].name, 'Praia cadastrada');
    assert.equal(created.body.stops[0].stayMinutes, 120);
    assert.equal((await f.call('/admin/vacation-routes', { ...draft, stops: [
      { placeId: 'nao-existe' }, draft.stops[1]] }, f.admin.cookie)).status, 404);
  } finally { await f.close(); }
});

test('rating is one per user, editable, averaged on the route and moderated in admin', async () => {
  const f = await fixture();
  try {
    seedVacationRoutes(f.db);
    const route = (await f.call('/vacation-routes')).body.items[0];
    const ana = await f.call('/auth/register',
      { email: 'ana@example.test', displayName: 'Ana', password: 'test-password-long-123' });
    const beto = await f.call('/auth/register',
      { email: 'beto@example.test', displayName: 'Beto', password: 'test-password-long-123' });

    assert.equal((await f.call(`/vacation-routes/${route.id}/rating`, { rating: 5 })).status, 401);
    assert.equal((await f.call(`/vacation-routes/${route.id}/rating`, { rating: 6 }, ana.cookie)).status, 400);

    let updated = await f.call(`/vacation-routes/${route.id}/rating`,
      { rating: 5, comment: 'Praias lindas!' }, ana.cookie);
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.ratingAverage, 5);
    assert.equal(updated.body.ratingCount, 1);
    assert.equal(updated.body.myRating, 5);

    // Editar a própria não duplica; média junta os dois usuários.
    await f.call(`/vacation-routes/${route.id}/rating`, { rating: 3, comment: 'Bom, mas cheio.' }, ana.cookie);
    updated = await f.call(`/vacation-routes/${route.id}/rating`,
      { rating: 4, comment: 'comentário inadequado' }, beto.cookie);
    assert.equal(updated.body.ratingCount, 2);
    assert.equal(updated.body.ratingAverage, 3.5);

    const listed = (await f.call(`/vacation-routes/${route.id}/ratings`)).body.items;
    assert.equal(listed.length, 2);

    // Admin vê e apaga o comentário inadequado; a estrela continua.
    const adminList = (await f.call(`/admin/vacation-routes/${route.id}/ratings`,
      undefined, f.admin.cookie)).body.items;
    const betoRating = adminList.find((item: any) => item.displayName === 'Beto');
    assert.equal((await f.call(
      `/admin/vacation-routes/${route.id}/ratings/${betoRating.userId}/remove-comment`,
      {}, f.admin.cookie)).status, 200);
    const after = (await f.call(`/vacation-routes/${route.id}/ratings`)).body.items;
    assert.equal(after.find((item: any) => item.displayName === 'Beto').comment, '');
    assert.equal(after.find((item: any) => item.displayName === 'Beto').rating, 4);
    const card = (await f.call('/vacation-routes', undefined, ana.cookie)).body.items[0];
    assert.equal(card.ratingAverage, 3.5);
    assert.equal(card.myRating, 3);
    assert.equal(card.myComment, 'Bom, mas cheio.');
  } finally { await f.close(); }
});

test('editing a route keeps stop ids, so saved trips still find them (even unpublished)', async () => {
  const f = await fixture(osrm);
  try {
    const created = await f.call('/admin/vacation-routes', draft, f.admin.cookie);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const [first, second] = created.body.stops;
    // Admin reorders, renames and adds a stop, sending the saved ids back.
    const edited = await f.call(`/admin/vacation-routes/${encodeURIComponent(created.body.id)}`, { ...draft, published: false,
      stops: [{ ...draft.stops[1], id: second.id }, { ...draft.stops[0], id: first.id, name: 'São Sebastião (centro)' },
        { name: 'Ilhabela', address: 'Ilhabela, SP', lat: -23.7785, lng: -45.3552 },
        // An id from another route (or invented) is never taken over.
        { name: 'Caraguá', address: 'Caraguatatuba, SP', lat: -23.62, lng: -45.41, id: 'vacation-stop:de-outra-rota' }] },
      f.admin.cookie, 'PATCH');
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual(edited.body.stops.slice(0, 2).map((stop: any) => stop.id), [second.id, first.id]);
    assert.notEqual(edited.body.stops[3].id, 'vacation-stop:de-outra-rota');
    assert.ok(edited.body.stops[2].id.startsWith('vacation-stop:'));

    // A trip saved before the edit (and the route now unpublished) still calculates.
    const itinerary = await f.call('/routes/itinerary', { originCoords: [-23.55, -46.63], destinationCoords: [-23.43, -45.08],
      manualStops: [{ id: 'parada-1', locationId: first.id, stayMinutes: 30 }], limits: { mode: 'destination' } });
    assert.equal(itinerary.status, 200, JSON.stringify(itinerary.body));
    assert.ok(JSON.stringify(itinerary.body).includes('São Sebastião (centro)'), JSON.stringify(itinerary.body).slice(0, 300));
  } finally { await f.close(); }
});

test('stay time is limited to what the trip calculation accepts (24 h)', async () => {
  const f = await fixture();
  try {
    const tooLong = await f.call('/admin/vacation-routes', { ...draft,
      stops: [{ ...draft.stops[0], stayMinutes: 1441 }, draft.stops[1]] }, f.admin.cookie);
    assert.equal(tooLong.status, 400);
  } finally { await f.close(); }
});
