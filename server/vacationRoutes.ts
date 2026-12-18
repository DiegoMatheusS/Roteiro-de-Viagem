import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { runTransaction } from './database';
import type { FuelDatabase } from './db';
import { ApiError, auth, administrator, now, user } from './http';
import { VACATION_ROUTE_ICONS, type VacationRoute, type VacationRouteStop } from '../src/types/vacationRoutes';

/** Rotas prontas "Para passear nas férias": cadastro no admin, leitura
 * pública no Explorar e avaliação por estrelas dos viajantes. */

const text = (value: unknown, max: number, required = false) => {
  if (typeof value !== 'string' || value.trim().length > max || required && !value.trim())
    throw new ApiError(`Informe um texto válido de até ${max} caracteres.`);
  return value.trim();
};

interface StopDraft { id?: string; placeId?: string; name: string; address: string; lat: number; lng: number; stayMinutes: number }

function parseStops(db: FuelDatabase, value: unknown): StopDraft[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 12)
    throw new ApiError('Monte a rota com 2 a 12 paradas, na ordem da viagem.');
  return value.map((raw: any) => {
    // Código da parada já salva: mantido na edição para não quebrar viagens
    // salvas/compartilhadas que apontam para ele (saveStops confere a rota).
    const id = typeof raw?.id === 'string' && raw.id.startsWith('vacation-stop:') && raw.id.length <= 80 ? raw.id : undefined;
    const stayMinutes = raw?.stayMinutes === undefined ? 0 : raw.stayMinutes;
    // Mesmo teto do cálculo da viagem (/routes/itinerary aceita até 1440):
    // acima disso a rota pronta seria salva e depois daria erro no app.
    if (!Number.isInteger(stayMinutes) || stayMinutes < 0 || stayMinutes > 1440)
      throw new ApiError('Informe o tempo de parada em minutos (0 a 1440).');
    if (raw?.placeId) {
      const place = db.prepare('SELECT id,name,address,lat,lng FROM stations WHERE id=? AND active=1').get(String(raw.placeId)) as any;
      if (!place) throw new ApiError('Um lugar escolhido para a rota não está mais cadastrado. Escolha outro.', 404);
      return { id, placeId: place.id, name: text(raw.name || place.name, 150, true),
        address: text(raw.address ?? place.address ?? '', 250), lat: place.lat, lng: place.lng, stayMinutes };
    }
    const lat = raw?.lat, lng = raw?.lng;
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw new ApiError('Cada parada precisa de um lugar cadastrado ou de coordenada válida.');
    return { id, name: text(raw?.name, 150, true), address: text(raw?.address || '', 250), lat, lng, stayMinutes };
  });
}

function parseRoute(db: FuelDatabase, body: any) {
  const icon = text(body?.icon || 'luggage', 30, true);
  if (!VACATION_ROUTE_ICONS.some(option => option.id === icon)) throw new ApiError('Escolha um ícone válido para a rota.');
  if (typeof body?.published !== 'boolean') throw new ApiError('Confirme se a rota fica publicada no aplicativo.');
  const sortOrder = body?.sortOrder === undefined ? 0 : body.sortOrder;
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) throw new ApiError('Informe a ordem da rota (0 a 9999).');
  return {
    title: text(body?.title, 120, true),
    description: text(body?.description || '', 600),
    state: text(body?.state || '', 30),
    icon, published: body.published, sortOrder,
    stops: parseStops(db, body?.stops),
  };
}

function routeDto(db: FuelDatabase, row: any, viewer?: string): VacationRoute {
  const stops = (db.prepare('SELECT * FROM vacation_route_stops WHERE route_id=? ORDER BY position').all(row.id) as any[])
    .map((stop): VacationRouteStop => ({ id: stop.id, ...(stop.place_id ? { placeId: stop.place_id } : {}),
      name: stop.name, address: stop.address, lat: stop.lat, lng: stop.lng, stayMinutes: stop.stay_minutes }));
  const summary = db.prepare(`SELECT AVG(r.rating) AS average,COUNT(*) AS count FROM vacation_route_ratings r
    JOIN users u ON u.id=r.user_id WHERE r.route_id=? AND u.blocked_at IS NULL AND u.deleted_at IS NULL`)
    .get(row.id) as { average: number | null; count: number };
  const mine = viewer ? db.prepare('SELECT rating,comment,comment_removed FROM vacation_route_ratings WHERE route_id=? AND user_id=?')
    .get(row.id, viewer) as any : undefined;
  return { id: row.id, title: row.title, description: row.description, state: row.state, icon: row.icon,
    published: Boolean(row.published), sortOrder: row.sort_order, stops,
    ratingAverage: summary.average === null ? null : Number(summary.average.toFixed(1)), ratingCount: summary.count,
    ...(viewer ? { myRating: mine?.rating ?? null, myComment: mine && !mine.comment_removed ? mine.comment : '' } : {}) };
}

function saveStops(db: FuelDatabase, routeId: string, stops: StopDraft[]) {
  // Só reaproveita código que já era desta rota, uma vez cada.
  const owned = new Set((db.prepare('SELECT id FROM vacation_route_stops WHERE route_id=?').all(routeId) as { id: string }[])
    .map(row => row.id));
  db.prepare('DELETE FROM vacation_route_stops WHERE route_id=?').run(routeId);
  const insert = db.prepare(`INSERT INTO vacation_route_stops(id,route_id,position,place_id,name,address,lat,lng,stay_minutes)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  stops.forEach((stop, index) => {
    const id = stop.id && owned.delete(stop.id) ? stop.id : `vacation-stop:${randomUUID()}`;
    insert.run(id, routeId, index, stop.placeId || null, stop.name, stop.address, stop.lat, stop.lng, stop.stayMinutes);
  });
}

export function registerVacationRouteRoutes(app: Express, options: {
  db: FuelDatabase; limit: (key: string, max: number, windowMs: number) => void;
}) {
  const { db, limit } = options;
  const audit = (actor: string, id: string, action: string, notes = '') =>
    db.prepare('INSERT INTO moderation_actions VALUES(?,?,?,?,?,?,?)').run(randomUUID(), actor, 'vacation_routes', id, action, notes, now());
  const findRoute = (id: string) => {
    const row = db.prepare('SELECT * FROM vacation_routes WHERE id=?').get(id) as any;
    if (!row) throw new ApiError('Rota de férias não encontrada.', 404);
    return row;
  };

  // Leitura pública: só rotas publicadas, na ordem definida no admin.
  app.get('/api/vacation-routes', (req, res) => {
    const items = (db.prepare('SELECT * FROM vacation_routes WHERE published=1 ORDER BY sort_order,title,id').all() as any[])
      .map(row => routeDto(db, row, user(res)?.id));
    res.json({ items });
  });

  // Avaliação: uma por usuário por rota, editável (padrão de place_ratings).
  app.post('/api/vacation-routes/:id/rating', auth, (req, res) => {
    const route = findRoute(req.params.id);
    if (!route.published) throw new ApiError('Rota de férias não encontrada.', 404);
    const rating = req.body?.rating;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
      throw new ApiError('Escolha uma avaliação de 1 a 5 estrelas.');
    const comment = text(req.body?.comment || '', 500);
    limit(`vacation-rating:${user(res).id}`, 20, 3600000);
    const stamp = now();
    db.prepare(`INSERT INTO vacation_route_ratings(route_id,user_id,rating,comment,comment_removed,created_at,updated_at)
      VALUES(?,?,?,?,0,?,?) ON CONFLICT(route_id,user_id) DO UPDATE SET
        rating=excluded.rating,comment=excluded.comment,comment_removed=0,updated_at=excluded.updated_at`)
      .run(route.id, user(res).id, rating, comment, stamp, stamp);
    res.json(routeDto(db, route, user(res).id));
  });
  app.get('/api/vacation-routes/:id/ratings', (req, res) => {
    const route = findRoute(req.params.id);
    if (!route.published) throw new ApiError('Rota de férias não encontrada.', 404);
    const items = (db.prepare(`SELECT r.route_id AS routeId,r.user_id AS userId,u.display_name AS displayName,
        r.rating,CASE WHEN r.comment_removed THEN '' ELSE r.comment END AS comment,
        r.comment_removed AS commentRemoved,r.updated_at AS updatedAt
      FROM vacation_route_ratings r JOIN users u ON u.id=r.user_id
      WHERE r.route_id=? AND u.blocked_at IS NULL AND u.deleted_at IS NULL
      ORDER BY r.updated_at DESC LIMIT 50`).all(route.id) as any[])
      .map(item => ({ ...item, commentRemoved: Boolean(item.commentRemoved) }));
    res.json({ items });
  });

  // Cadastro no admin.
  app.get('/api/admin/vacation-routes', auth, administrator, (req, res) => {
    const items = (db.prepare('SELECT * FROM vacation_routes ORDER BY sort_order,title,id').all() as any[])
      .map(row => routeDto(db, row));
    res.json({ items });
  });
  app.post('/api/admin/vacation-routes', auth, administrator, (req, res) => {
    const draft = parseRoute(db, req.body);
    const id = `vacation:${randomUUID()}`;
    runTransaction(db, () => {
      db.prepare(`INSERT INTO vacation_routes(id,title,description,state,icon,published,sort_order,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id, draft.title, draft.description, draft.state, draft.icon,
        Number(draft.published), draft.sortOrder, now(), now());
      saveStops(db, id, draft.stops);
      audit(user(res).id, id, 'create', draft.title);
    });
    res.status(201).json(routeDto(db, findRoute(id)));
  });
  app.patch('/api/admin/vacation-routes/:id', auth, administrator, (req, res) => {
    findRoute(req.params.id);
    const draft = parseRoute(db, req.body);
    runTransaction(db, () => {
      db.prepare(`UPDATE vacation_routes SET title=?,description=?,state=?,icon=?,published=?,sort_order=?,updated_at=? WHERE id=?`)
        .run(draft.title, draft.description, draft.state, draft.icon, Number(draft.published), draft.sortOrder, now(), req.params.id);
      saveStops(db, req.params.id, draft.stops);
      audit(user(res).id, req.params.id, 'update', draft.title);
    });
    res.json(routeDto(db, findRoute(req.params.id)));
  });
  app.delete('/api/admin/vacation-routes/:id', auth, administrator, (req, res) => {
    if (req.body?.confirmed !== true) throw new ApiError('Confirme a exclusão da rota de férias.');
    const route = findRoute(req.params.id);
    runTransaction(db, () => {
      db.prepare('DELETE FROM vacation_routes WHERE id=?').run(route.id);
      audit(user(res).id, route.id, 'delete', route.title);
    });
    res.json({ ok: true });
  });
  // Moderação das avaliações: ver todas e apagar comentário inadequado
  // (a estrela continua contando; só o texto some).
  app.get('/api/admin/vacation-routes/:id/ratings', auth, administrator, (req, res) => {
    const route = findRoute(req.params.id);
    const items = (db.prepare(`SELECT r.route_id AS routeId,r.user_id AS userId,u.display_name AS displayName,
        r.rating,r.comment,r.comment_removed AS commentRemoved,r.updated_at AS updatedAt
      FROM vacation_route_ratings r JOIN users u ON u.id=r.user_id
      WHERE r.route_id=? ORDER BY r.updated_at DESC LIMIT 100`).all(route.id) as any[])
      .map(item => ({ ...item, commentRemoved: Boolean(item.commentRemoved) }));
    res.json({ items });
  });
  app.post('/api/admin/vacation-routes/:id/ratings/:userId/remove-comment', auth, administrator, (req, res) => {
    const route = findRoute(req.params.id);
    const result = db.prepare('UPDATE vacation_route_ratings SET comment_removed=1,updated_at=? WHERE route_id=? AND user_id=?')
      .run(now(), route.id, req.params.userId);
    if (!result.changes) throw new ApiError('Avaliação não encontrada.', 404);
    audit(user(res).id, route.id, 'remove_rating_comment', req.params.userId);
    res.json({ ok: true });
  });
}

/** Conteúdo inicial: os 10 roteiros SP/MG combinados com o Diego. Paradas são
 * cidades (sede do município, catálogo IBGE do servidor) e pontos conhecidos;
 * o admin edita, despublica ou apaga depois. Só semeia com a tabela vazia,
 * para não ressuscitar rota que o Diego apagou. */
const city = (name: string, uf: string, lat: number, lng: number, stayMinutes = 0): StopDraft =>
  ({ name, address: `${name}, ${uf}`, lat, lng, stayMinutes });
const point = (name: string, address: string, lat: number, lng: number, stayMinutes = 0): StopDraft =>
  ({ name, address, lat, lng, stayMinutes });

const SEED_ROUTES: { title: string; description: string; state: string; icon: string; stops: StopDraft[] }[] = [
  { title: 'Litoral Norte', state: 'SP', icon: 'waves',
    description: 'Praias e faróis de São Sebastião a Ubatuba, com Maresias e Ilhabela no caminho.',
    stops: [city('São Sebastião', 'SP', -23.7951, -45.4143), point('Maresias', 'Maresias, São Sebastião, SP', -23.7925, -45.5667),
      city('Ilhabela', 'SP', -23.7785, -45.3552), city('Ubatuba', 'SP', -23.4332, -45.0834)] },
  { title: 'Serra da Mantiqueira', state: 'SP', icon: 'mountain',
    description: 'Campos do Jordão, Santo Antônio do Pinhal e a Pedra do Baú em São Bento do Sapucaí.',
    stops: [city('Campos do Jordão', 'SP', -22.7296, -45.5833), city('Santo Antônio do Pinhal', 'SP', -22.827, -45.663),
      point('Pedra do Baú', 'São Bento do Sapucaí, SP', -22.6889, -45.6644)] },
  { title: 'Interior das Águas', state: 'SP', icon: 'droplets',
    description: 'Águas de Lindóia, Serra Negra e Socorro, fechando nas flores de Holambra.',
    stops: [city('Águas de Lindóia', 'SP', -22.4733, -46.6314), city('Serra Negra', 'SP', -22.6139, -46.7033),
      city('Socorro', 'SP', -22.5903, -46.5251), city('Holambra', 'SP', -22.6405, -47.0487)] },
  { title: 'Vale do Ribeira', state: 'SP', icon: 'trees',
    description: 'Cananéia, Ilha do Cardoso e Iguape: o litoral mais selvagem de São Paulo.',
    stops: [city('Cananéia', 'SP', -25.0144, -47.9341), point('Ilha do Cardoso', 'Cananéia, SP', -25.09, -47.97),
      city('Iguape', 'SP', -24.699, -47.5537)] },
  { title: 'Estrada Real', state: 'MG', icon: 'landmark',
    description: 'Ouro Preto, Mariana, Congonhas, Tiradentes e São João del-Rei: o clássico das cidades históricas.',
    stops: [city('Ouro Preto', 'MG', -20.3796, -43.512), city('Mariana', 'MG', -20.3765, -43.414),
      city('Congonhas', 'MG', -20.4958, -43.851), city('Tiradentes', 'MG', -21.1102, -44.1744),
      city('São João del Rei', 'MG', -21.1311, -44.2526)] },
  { title: 'Circuito das Águas', state: 'MG', icon: 'droplets',
    description: 'Poços de Caldas, São Lourenço, Caxambu e Lambari pelas águas minerais do sul de Minas.',
    stops: [city('Poços de Caldas', 'MG', -21.78, -46.5692), city('São Lourenço', 'MG', -22.1166, -45.0506),
      city('Caxambu', 'MG', -21.9753, -44.9319), city('Lambari', 'MG', -21.9671, -45.3498)] },
  { title: 'Canastra e Furnas', state: 'MG', icon: 'waves',
    description: 'Capitólio e o Lago de Furnas, São Roque de Minas e a Casca d’Anta na Serra da Canastra.',
    stops: [city('Capitólio', 'MG', -20.6164, -46.0493), city('São Roque de Minas', 'MG', -20.249, -46.3639),
      point('Casca d’Anta', 'Serra da Canastra, São Roque de Minas, MG', -20.2833, -46.5167)] },
  { title: 'Serra do Cipó e Diamantina', state: 'MG', icon: 'mountain',
    description: 'De Belo Horizonte às cachoeiras da Serra do Cipó e à cidade histórica de Diamantina.',
    stops: [city('Belo Horizonte', 'MG', -19.9102, -43.9266), point('Serra do Cipó', 'Santana do Riacho, MG', -19.1662, -43.722),
      city('Diamantina', 'MG', -18.2413, -43.6031)] },
  { title: 'Mantiqueira Mineira', state: 'MG', icon: 'mountain',
    description: 'Monte Verde, São Tomé das Letras, Aiuruoca e Itamonte na serra mineira.',
    stops: [point('Monte Verde', 'Camanducaia, MG', -22.8625, -46.0358), city('São Tomé das Letras', 'MG', -21.7218, -44.9849),
      city('Aiuruoca', 'MG', -21.9736, -44.6042), city('Itamonte', 'MG', -22.2859, -44.868)] },
  { title: 'São Thomé das Letras e cachoeiras', state: 'MG', icon: 'sparkles',
    description: 'A cidade mística de pedra, mirante e gruta, seguindo pras cachoeiras de Carrancas e Aiuruoca.',
    stops: [point('Mirante do Cruzeiro', 'São Thomé das Letras, MG', -21.7225, -44.984),
      point('Gruta do Carimbado', 'São Thomé das Letras, MG', -21.7078, -44.9818),
      point('Cachoeira Véu de Noiva', 'Estrada São Thomé x Cruzília, km 11, São Thomé das Letras, MG', -21.753, -44.9865),
      city('Carrancas', 'MG', -21.4878, -44.6428), city('Aiuruoca', 'MG', -21.9736, -44.6042)] },
];

export function seedVacationRoutes(db: FuelDatabase) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM vacation_routes').get() as { count: number };
  if (existing.count > 0) return;
  runTransaction(db, () => {
    SEED_ROUTES.forEach((route, index) => {
      const id = `vacation:seed-${index + 1}`;
      db.prepare(`INSERT INTO vacation_routes(id,title,description,state,icon,published,sort_order,created_at,updated_at)
        VALUES(?,?,?,?,?,1,?,?,?)`).run(id, route.title, route.description, route.state, route.icon, index, now(), now());
      saveStops(db, id, route.stops);
    });
  });
}
