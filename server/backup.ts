import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import { runTransaction, type FuelDatabase } from './database';
import { clientIp } from './http';

/**
 * Backup/sincronização entre os dois backends (Cloudflare = principal,
 * Railway = reserva). O formato é o mesmo já usado na restauração para o
 * Durable Object (`ruavo-sqlite-v1`, ver cloudflare/restore.ts): JSON com
 * tabelas em ordem pai -> filho, blobs em base64.
 *
 * A sincronização é de mão única: exporta do principal e restaura por cima
 * da reserva, substituindo o conteúdo. Escrita feita na reserva durante um
 * failover NÃO volta sozinha — ver docs/backup-railway.md.
 */
// Parent tables before child tables. FTS shadow tables are maintained by
// the existing address-index triggers.
export const backupTables = [
  'users', 'sessions', 'google_traveler_sessions', 'stations', 'map_queries',
  'photos', 'prices', 'votes', 'reports', 'moderation_actions', 'road_alerts',
  'road_alert_checks', 'comments', 'place_ratings', 'place_feedback_mail',
  'locations', 'geocoding_queries', 'user_saved_locations', 'user_route_cache',
  'shared_routes', 'traveler_states', 'photo_uploads', 'user_address_history',
  'convoys', 'convoy_members', 'toll_places', 'toll_entries', 'place_photo_cache',
  'radar_cameras', 'radar_sync', 'address_index', 'lodging_rates', 'place_suggestion_mail',
  // Tabelas criadas depois da lista original de restauração.
  'admin_recovery_codes', 'official_radar_cameras', 'official_radar_sync',
  'osm_police_cache', 'route_support_cells', 'vacation_routes',
  'vacation_route_stops', 'vacation_route_ratings',
] as const;

export const BACKUP_FORMAT = 'ruavo-sqlite-v1';
export const MAX_BACKUP_BYTES = 24 * 1024 * 1024;

const generatedTables = new Set<string>(['address_index']);
// Cache puro (refeito sozinho ao abrir o lugar): vai vazio no backup para
// não gastar o teto de 24 MB com dado descartável.
const cacheOnlyTables = new Set<string>(['place_photo_cache']);
/** A partir desta fração do teto, o sync avisa que o formato precisa mudar. */
export const BACKUP_WARNING_RATIO = 0.8;
const quote = (identifier: string) => '"' + identifier.replaceAll('"', '""') + '"';

export interface DatabaseBackup {
  format: typeof BACKUP_FORMAT;
  exportedAt: string;
  tables: { name: string; columns: string[]; rows: unknown[][] }[];
}

const tableColumns = (db: FuelDatabase, name: string) =>
  db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(column => String(column.name));

export function exportDatabaseBackup(db: FuelDatabase): DatabaseBackup {
  const tables = backupTables.map(name => {
    const columns = tableColumns(db, name);
    // Tabelas criadas só no registro das rotas podem não existir ainda.
    if (!columns.length || cacheOnlyTables.has(name)) return { name, columns, rows: [] };
    const rows = (db.prepare(`SELECT ${columns.map(quote).join(',')} FROM ${quote(name)}`).all() as Record<string, unknown>[])
      .map(row => columns.map(column => {
        const value = row[column];
        if (value instanceof Uint8Array) return { base64: Buffer.from(value).toString('base64') };
        if (typeof value === 'bigint') return Number(value);
        return value ?? null;
      }));
    return { name, columns, rows };
  });
  return { format: BACKUP_FORMAT, exportedAt: new Date().toISOString(), tables };
}

function restoreValue(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'base64' in value && typeof value.base64 === 'string') {
    const binary = Buffer.from(value.base64, 'base64');
    if (binary.toString('base64') === value.base64) return binary;
  }
  throw new Error('Valor incompatível no arquivo de restauração.');
}

/**
 * Substitui todo o conteúdo do banco pelo backup, numa transação só:
 * ou entra tudo, ou nada muda. Retorna o total de registros restaurados.
 */
export function restoreDatabaseBackup(db: FuelDatabase, backup: unknown): { rows: number; exportedAt: string | null } {
  const data = backup as { format?: unknown; exportedAt?: unknown; tables?: unknown } | null;
  if (!data || data.format !== BACKUP_FORMAT || !Array.isArray(data.tables) ||
    data.tables.length < backupTables.indexOf('lodging_rates') || data.tables.length > backupTables.length)
    throw new Error('Formato de restauração incompatível.');
  const tables = data.tables;
  let total = 0;
  runTransaction(db, () => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    // Apaga filho -> pai para não esbarrar nas referências.
    for (const name of [...backupTables].reverse()) if (tableColumns(db, name).length) db.exec(`DELETE FROM ${quote(name)}`);
    for (const [i, name] of backupTables.entries()) {
      if (i >= tables.length) break; // Backups antigos podem omitir as tabelas mais novas.
      const table = tables[i] as { name?: unknown; columns?: unknown; rows?: unknown } | null;
      if (!table || table.name !== name || !Array.isArray(table.columns) || !Array.isArray(table.rows))
        throw new Error(`Tabela ausente ou inválida no backup: ${name}.`);
      const targetColumns = tableColumns(db, name);
      if (!targetColumns.length && !(table.rows as unknown[]).length) continue;
      const columns = new Set(table.columns as string[]);
      const requiredColumns = name === 'stations' && !columns.has('tourism_purpose')
        ? targetColumns.filter(column => column !== 'tourism_purpose') : targetColumns;
      if (columns.size !== table.columns.length || columns.size !== requiredColumns.length ||
        !requiredColumns.every(column => columns.has(column)))
        throw new Error(`Colunas incompatíveis no backup: ${name}.`);
      // Triggers de endereço repovoam address_index ao inserir estações etc.;
      // limpa antes de inserir as linhas originais (o FTS se reconstrói).
      if (generatedTables.has(name)) db.exec(`DELETE FROM ${quote(name)}`);
      const insert = db.prepare(`INSERT INTO ${quote(name)} (${(table.columns as string[]).map(quote).join(',')}) VALUES (${table.columns.map(() => '?').join(',')})`);
      for (const values of table.rows as unknown[][]) {
        if (!Array.isArray(values) || values.length !== columns.size) throw new Error(`Linha inválida em ${name}.`);
        insert.run(...values.map(restoreValue));
      }
      const count = db.prepare(`SELECT count(*) AS total FROM ${quote(name)}`).get();
      if (count?.total !== table.rows.length) throw new Error(`Contagem divergente após restaurar ${name}.`);
      total += table.rows.length;
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Referências inválidas no banco restaurado.');
    db.exec('CREATE TABLE IF NOT EXISTS ruavo_backup_meta (id INTEGER PRIMARY KEY CHECK(id=1), exported_at TEXT, restored_at TEXT NOT NULL, rows INTEGER NOT NULL)');
    db.prepare('INSERT INTO ruavo_backup_meta (id, exported_at, restored_at, rows) VALUES (1, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET exported_at=excluded.exported_at, restored_at=excluded.restored_at, rows=excluded.rows')
      .run(typeof data.exportedAt === 'string' ? data.exportedAt : null, new Date().toISOString(), total);
  });
  return { rows: total, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null };
}

export function backupStatus(db: FuelDatabase) {
  const meta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ruavo_backup_meta'").get()
    ? db.prepare('SELECT exported_at, restored_at, rows FROM ruavo_backup_meta WHERE id=1').get() as
      { exported_at: string | null; restored_at: string; rows: number } | undefined
    : undefined;
  return {
    lastRestore: meta ? { exportedAt: meta.exported_at, restoredAt: meta.restored_at, rows: meta.rows } : null,
    stations: Number(db.prepare('SELECT count(*) AS total FROM stations').get()?.total ?? 0),
  };
}

/**
 * Rotas internas de backup. Protegidas por segredo próprio
 * (RUAVO_BACKUP_SECRET, mínimo 32 caracteres) no cabeçalho
 * X-Ruavo-Backup-Key — sem o segredo configurado, respondem 503 e
 * nada é exportado nem restaurado.
 */
export function registerBackupRoutes(
  app: Express,
  db: FuelDatabase,
  options: { secret?: string; limit: (key: string, max: number, windowMs: number) => void },
) {
  // Confere segredo e limite ANTES de ler o corpo: sem a chave, ninguém faz
  // o servidor ler e montar um JSON de 32 MB (o principal é um Durable
  // Object só; corpos grandes em série o derrubariam).
  const authorized = (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const secret = options.secret ?? process.env.RUAVO_BACKUP_SECRET ?? '';
    if (secret.length < 32) {
      res.status(503).json({ error: 'Backup não configurado neste servidor.' });
      return;
    }
    try {
      options.limit(`backup:${clientIp(req)}`, 30, 3600000);
    } catch {
      res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
      return;
    }
    const provided = Buffer.from(req.get('X-Ruavo-Backup-Key') || '');
    const expected = Buffer.from(secret);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      res.status(401).json({ error: 'Chave de backup inválida.' });
      return;
    }
    next();
  };

  app.get('/api/internal/backup', authorized, (req, res) => {
    const backup = exportDatabaseBackup(db);
    const body = JSON.stringify(backup);
    if (Buffer.byteLength(body) > MAX_BACKUP_BYTES) {
      res.status(413).json({ error: 'Backup acima do limite de 24 MB; sincronização precisa de outro formato.' });
      return;
    }
    res.setHeader('X-Ruavo-Backup-Bytes', String(Buffer.byteLength(body)));
    res.type('application/json').send(body);
  });

  app.get('/api/internal/backup/status', authorized, (req, res) => {
    res.json(backupStatus(db));
  });

  // Parser próprio: o limite global de JSON (1,5 MB) não comporta o backup.
  app.post('/api/internal/restore', authorized, express.json({ limit: '32mb' }), (req, res) => {
    try {
      const result = restoreDatabaseBackup(db, req.body);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Falha ao restaurar o backup.' });
    }
  });
}
