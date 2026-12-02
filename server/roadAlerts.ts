import {runTransaction} from './database';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { FuelDatabase } from './db';
import { ApiError, administrator, auth, clientIp, now, user, validate } from './http';
import { validateCoordinates, type Coordinates } from './maps';
import { ROAD_ALERT_TTL_MS, ROAD_ALERT_TYPES, type RoadAlert, type RoadAlertType } from '../src/types/roadAlerts';
import {radarAlertsForBounds,radarAlertsForRoute,radarStatus} from './radars';

function distanceToSegmentKm(point: Coordinates, a: Coordinates, b: Coordinates): number {
  const factor = Math.max(0.01, Math.abs(Math.cos(point[0] * Math.PI / 180)));
  const x = (point[1] - a[1]) * 111.195 * factor;
  const y = (point[0] - a[0]) * 111.195;
  const dx = (b[1] - a[1]) * 111.195 * factor;
  const dy = (b[0] - a[0]) * 111.195;
  const t = Math.max(0, Math.min(1, (x * dx + y * dy) / Math.max(dx * dx + dy * dy, 1e-12)));
  return Math.hypot(x - t * dx, y - t * dy);
}
export function distanceToRouteKm(point: Coordinates, path: Coordinates[]): number {
  let nearest = Infinity;
  for (let i = 1; i < path.length; i++) {
    nearest = Math.min(nearest, distanceToSegmentKm(point, path[i - 1], path[i]));
  }
  return nearest;
}

const toPublic = (row: any) => ({
  id: row.id as string, kind: row.kind as RoadAlertType, lat: row.lat as number,
  lng: row.lng as number, note: row.note as string, createdAt: row.created_at as string,
  expiresAt: row.expires_at as string
});
const toAdmin = (row: any) => ({
  ...toPublic(row), status: row.status as string, submittedBy: row.submitter as string,
  reviewedAt: row.reviewed_at as string | null
});
const withoutRadarCopies=(reports:RoadAlert[],radars:RoadAlert[])=>reports.filter(alert=>
  alert.kind!=='speed_camera'||!radars.some(radar=>
    distanceToSegmentKm([alert.lat,alert.lng],[radar.lat,radar.lng],[radar.lat,radar.lng])<0.03));

/** Apenas coordenadas e ocorrências verificáveis. Nunca publica relatos pendentes como fatos. */
export function registerRoadAlertRoutes(app: Express, db: FuelDatabase, limit: (key: string, max: number, ms: number) => void) {
  // Relatos públicos não exigem login. Continua obrigatório GPS recente e preciso,
  // limitação por IP, moderação e limites adicionais para usuários autenticados.
  app.post('/api/road-alerts', (req, res) => {
    const reporter = user(res);
    if (reporter) limit(`road-alert-submit:${reporter.id}`, 4, 3600000);
    limit(`road-alert-ip:${clientIp(req)}`, 8, 3600000);
    const kind: RoadAlertType = req.body?.kind;
    if (!ROAD_ALERT_TYPES.some(item => item.id === kind)) throw new ApiError('Selecione uma ocorrência válida.');
    const [[lat, lng]] = validate(() => validateCoordinates([req.body?.coords]));
    const note = req.body?.note ?? '';
    if (typeof note !== 'string' || note.length > 200) throw new ApiError('A descrição deve ter até 200 caracteres.');
    // A posição deve vir de GPS com sinal recente; o servidor não pode confiar em alegações de precisão.
    const accuracy = req.body?.accuracyMeters, timestamp = req.body?.locationTimestamp;
    if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 80 ||
      typeof timestamp !== 'number' || !Number.isFinite(timestamp) ||
      timestamp > Date.now() + 5000 || Date.now() - timestamp > 60000) {
      throw new ApiError('Para informar, ative o GPS preciso e obtenha uma localização recente.');
    }
    if (reporter) {
      const count = db.prepare("SELECT count(*) AS n FROM road_alerts WHERE user_id=? AND created_at>?")
        .get(reporter.id, new Date(Date.now() - 86400000).toISOString()) as { n: number };
      if (count.n >= 12) throw new ApiError('Limite diário de alertas atingido.', 429);
    }
    const id = randomUUID(), createdAt = now();
    const expiresAt = new Date(Date.now() + ROAD_ALERT_TTL_MS[kind]).toISOString();
    db.prepare(`INSERT INTO road_alerts(id,user_id,kind,lat,lng,note,status,created_at,expires_at)
      VALUES(?,?,?,?,?,?,'pending',?,?)`)
      .run(id, reporter?.id ?? null, kind, lat, lng, note.trim(), createdAt, expiresAt);
    res.status(201).json({ id, status: 'pending', message: 'Alerta enviado para análise. Ainda não aparece publicamente.' });
  });

  /** Marcadores do mapa inicial e da navegação: somente viewport, nunca raio do GPS. */
  app.get('/api/road-alerts/map', (req, res) => {
    limit(`road-alert-map:${clientIp(req)}`,60,60000);
    const number=(key:'south'|'north'|'west'|'east',min:number,max:number)=>{
      const raw=req.query[key];
      if(typeof raw!=='string'||!raw.trim())throw new ApiError('Limites do mapa inválidos.');
      const value=Number(raw);
      if(!Number.isFinite(value)||value<min||value>max)throw new ApiError('Limites do mapa inválidos.');
      return value;
    };
    const south=number('south',-90,90),north=number('north',-90,90);
    const west=number('west',-180,180),east=number('east',-180,180);
    if(south>=north||west>=east)throw new ApiError('Área visível do mapa inválida.');
    const rows=db.prepare(`SELECT * FROM road_alerts WHERE status='approved'
      AND expires_at>? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
      ORDER BY created_at DESC LIMIT 1201`).all(now(),south,north,west,east) as any[];
    // Older APKs only recognize Pardal as a catalog radar.
    const includeOfficial=req.query.officialRadars==='1';
    const cameras=radarAlertsForBounds(db,{south,north,west,east},Date.now(),includeOfficial);
    const reports=rows.slice(0,1200).map(toPublic);
    const alerts=[...(includeOfficial?withoutRadarCopies(reports,cameras.alerts):reports),...cameras.alerts];
    res.json({alerts,truncated:rows.length>1200||cameras.truncated,updatedAt:now()});
  });

  app.post('/api/road-alerts/route', (req, res) => {
    limit(`road-alert-read:${clientIp(req)}`, 30, 60000);
    const path = validate(() => validateCoordinates(req.body?.routePath, 2500));
    if (path.length < 2 || path.length > 2500) throw new ApiError('Informe uma rota válida de 2 a 2500 coordenadas.');
    const latitudes = path.map(p => p[0]), longitudes = path.map(p => p[1]);
    // Filtra por caixa delimitadora antes da checagem exata por distância da geometria.
    const minLat = Math.max(-90, Math.min(...latitudes) - 0.02);
    const maxLat = Math.min(90, Math.max(...latitudes) + 0.02);
    const minLng = Math.max(-180, Math.min(...longitudes) - 0.04);
    const maxLng = Math.min(180, Math.max(...longitudes) + 0.04);
    const entries = db.prepare(`SELECT * FROM road_alerts
      WHERE status='approved' AND expires_at>? AND lat BETWEEN ? AND ?
      AND lng BETWEEN ? AND ? ORDER BY created_at DESC LIMIT 500`)
      .all(now(), minLat, maxLat, minLng, maxLng) as any[];
    const alerts = entries.filter(entry => distanceToRouteKm([entry.lat, entry.lng], path) <= 0.35)
      .slice(0, 100).map(toPublic);
    const radars=radarAlertsForRoute(db,path,Date.now(),req.body?.officialRadars===true);
    // Keep the imported identity and metadata when a community report covers the same camera.
    const community=withoutRadarCopies(alerts,radars);
    res.json({ alerts:[...community,...radars], source: radars.length
      ?`${radars.some(radar=>radar.source!=='pardal')?'Catálogos de radares':'Pardal'} e contribuições verificadas pelo administrador`
      :'Contribuições verificadas pelo administrador',
      radars:radarStatus(db),updatedAt:now() });
  });

  // Confirmações feitas no local: três relatos independentes de ausência retiram o marcador.
  app.post('/api/road-alerts/:id/confirm', auth, (req, res) => {
    const reporter = user(res);
    limit(`road-alert-check:${reporter.id}`, 12, 3600000);
    limit(`road-alert-check-ip:${clientIp(req)}`, 24, 3600000);
    if (typeof req.body?.present !== 'boolean') throw new ApiError('Confirme se a ocorrência ainda está lá.');
    const accuracy = req.body?.accuracyMeters, timestamp = req.body?.locationTimestamp;
    if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 80 ||
      typeof timestamp !== 'number' || !Number.isFinite(timestamp) ||
      timestamp > Date.now() + 5000 || Date.now() - timestamp > 60000) {
      throw new ApiError('Confirme apenas com GPS preciso e atualizado.');
    }
    const [[lat,lng]] = validate(() => validateCoordinates([req.body?.coords]));
    const alert = db.prepare("SELECT id,user_id,lat,lng FROM road_alerts WHERE id=? AND status='approved' AND expires_at>?")
      .get(req.params.id, now()) as {id:string;user_id:string|null;lat:number;lng:number}|undefined;
    if (!alert) throw new ApiError('Ocorrência não está mais ativa.', 409);
    if (alert.user_id === reporter.id) throw new ApiError('O autor não pode confirmar o próprio alerta.', 403);
    if (distanceToRouteKm([lat,lng], [[alert.lat,alert.lng], [alert.lat,alert.lng]]) > 0.7)
      throw new ApiError('Aproxime-se do local da ocorrência para confirmar.');
    const present = req.body.present ? 1 : 0;
    let removed = false, yes = 0, no = 0;
    runTransaction(db,()=>{
      const inserted = db.prepare('INSERT OR IGNORE INTO road_alert_checks(alert_id,user_id,present,created_at) VALUES(?,?,?,?)')
        .run(alert.id, reporter.id, present, now());
      if (inserted.changes !== 1) throw new ApiError('Você já respondeu sobre esta ocorrência.', 409);
      const counts = db.prepare('SELECT SUM(CASE WHEN present=1 THEN 1 ELSE 0 END) AS yes, SUM(CASE WHEN present=0 THEN 1 ELSE 0 END) AS no FROM road_alert_checks WHERE alert_id=?')
        .get(alert.id) as {yes:number|null;no:number|null};
      yes = counts.yes || 0; no = counts.no || 0;
      if (no >= 3 && no >= yes * 2) {
        removed = db.prepare("UPDATE road_alerts SET status='expired', expires_at=? WHERE id=? AND status='approved'")
          .run(now(),alert.id).changes === 1;
      }
    });
    res.json({ok:true,removed,yes,no});
  });

  app.get('/api/road-alerts/mine', auth, (_req, res) => {
    const entries = db.prepare('SELECT * FROM road_alerts WHERE user_id=? ORDER BY created_at DESC LIMIT 30')
      .all(user(res).id) as any[];
    res.json({ alerts: entries.map(entry => ({
      ...toPublic(entry), status: entry.expires_at <= now() ? 'expired' : entry.status
    })) });
  });

  app.get('/api/admin/road-alerts', auth, administrator, (req, res) => {
    const status = String(req.query.status || 'pending');
    if (!['pending', 'approved', 'rejected'].includes(status)) throw new ApiError('Estado inválido.');
    const page = Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new ApiError('Página inválida.');
    const offset = (page - 1) * 20;
    const total = (db.prepare('SELECT COUNT(*) AS n FROM road_alerts WHERE status=? AND expires_at>?')
      .get(status, now()) as { n: number }).n;
    const rows = db.prepare(`SELECT a.*,COALESCE(u.display_name,'Viajante anônimo') AS submitter FROM road_alerts a
      LEFT JOIN users u ON u.id=a.user_id WHERE a.status=? AND a.expires_at>?
      ORDER BY a.created_at DESC LIMIT 20 OFFSET ?`)
      .all(status, now(), offset) as any[];
    res.json({ items: rows.map(toAdmin), total, page, pageSize: 20 });
  });

  app.post('/api/admin/road-alerts/:id/review', auth, administrator, (req, res) => {
    limit(`road-alert-review:${user(res).id}`, 90, 60000);
    const action = req.body?.action;
    if (!['approve', 'reject', 'revoke'].includes(action)) throw new ApiError('Escolha aprovar, rejeitar ou retirar um alerta publicado.');
    const previousStatus = action === 'revoke' ? 'approved' : 'pending';
    const row = db.prepare('SELECT id,expires_at,status FROM road_alerts WHERE id=?')
      .get(req.params.id) as { id: string; expires_at: string; status: string } | undefined;
    if (!row || row.status !== previousStatus) throw new ApiError('Alerta indisponível para revisão.', 409);
    if (action !== 'revoke' && row.expires_at <= now()) throw new ApiError('A ocorrência expirou. Peça um novo registro.', 409);
    const reviewedAt = now();
    runTransaction(db,()=>{
      const updated = db.prepare(`UPDATE road_alerts SET status=?,reviewed_by=?,reviewed_at=?
        WHERE id=? AND status=?`)
        .run(action === 'approve' ? 'approved' : 'rejected', user(res).id, reviewedAt, row.id, previousStatus);
      if (updated.changes !== 1) throw new ApiError('Este alerta já foi analisado.', 409);
      db.prepare('INSERT INTO moderation_actions VALUES(?,?,?,?,?,?,?)')
        .run(randomUUID(), user(res).id, 'road_alerts', row.id, action, '', reviewedAt);
    });
    res.json({ ok: true, status: action === 'approve' ? 'approved' : 'rejected' });
  });
}
