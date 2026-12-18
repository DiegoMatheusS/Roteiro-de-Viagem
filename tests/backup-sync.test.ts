import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { exportDatabaseBackup, restoreDatabaseBackup, backupStatus } from '../server/backup';

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';

async function fixture(backupSecret?: string) {
  const db = openDatabase(':memory:');
  const server = createApi({ db, backupSecret }).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  return {
    db, base,
    close: async () => { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); },
  };
}

function seed(db: ReturnType<typeof openDatabase>) {
  db.prepare("INSERT INTO users (id,email,display_name,password_hash,role,created_at) VALUES ('u1','a@b.test','Ana','hash','admin','2026-12-18T00:00:00.000Z')").run();
  db.prepare("INSERT INTO stations (id,name,kind,lat,lng,address,source_url,map_updated_at) VALUES ('s1','Parque Teste','park',-23.5,-46.6,'São Paulo/SP','','2026-12-18T00:00:00.000Z')").run();
}

test('export e restore substituem o conteúdo da reserva', () => {
  const source = openDatabase(':memory:');
  const target = openDatabase(':memory:');
  try {
    seed(source);
    seed(target);
    target.prepare("UPDATE stations SET name='Nome velho' WHERE id='s1'").run();
    target.prepare("INSERT INTO stations (id,name,kind,lat,lng,address,source_url,map_updated_at) VALUES ('s2','Só na reserva','park',-23.5,-46.6,'São Paulo/SP','','2026-12-18T00:00:00.000Z')").run();

    const backup = exportDatabaseBackup(source);
    assert.equal(backup.format, 'ruavo-sqlite-v1');
    const result = restoreDatabaseBackup(target, JSON.parse(JSON.stringify(backup)));
    assert.ok(result.rows > 0);
    const names = target.prepare('SELECT name FROM stations ORDER BY id').all().map((row: any) => row.name);
    assert.deepEqual(names, ['Parque Teste']);
    const status = backupStatus(target);
    assert.equal(status.stations, 1);
    assert.equal(status.lastRestore?.rows, result.rows);
  } finally { source.close(); target.close(); }
});

test('restore inválido não altera o banco (transação)', () => {
  const db = openDatabase(':memory:');
  try {
    seed(db);
    assert.throws(() => restoreDatabaseBackup(db, { format: 'outro', tables: [] }), /incompatível/);
    const backup = exportDatabaseBackup(db) as any;
    backup.tables[0].rows.push(['linha', 'quebrada']);
    assert.throws(() => restoreDatabaseBackup(db, backup));
    assert.equal(db.prepare('SELECT count(*) AS total FROM stations').get()?.total, 1);
  } finally { db.close(); }
});

test('rotas internas exigem o segredo e sincronizam de ponta a ponta', async () => {
  const source = await fixture(SECRET);
  const target = await fixture(SECRET);
  const unconfigured = await fixture(undefined);
  try {
    seed(source.db);
    const noKey = await fetch(`${source.base}/internal/backup`);
    assert.equal(noKey.status, 401);
    const wrongKey = await fetch(`${source.base}/internal/backup`, { headers: { 'X-Ruavo-Backup-Key': 'x'.repeat(40) } });
    assert.equal(wrongKey.status, 401);
    const off = await fetch(`${unconfigured.base}/internal/backup`, { headers: { 'X-Ruavo-Backup-Key': SECRET } });
    assert.equal(off.status, 503);

    const exported = await fetch(`${source.base}/internal/backup`, { headers: { 'X-Ruavo-Backup-Key': SECRET } });
    assert.equal(exported.status, 200);
    const body = await exported.text();

    const restored = await fetch(`${target.base}/internal/restore`, {
      method: 'POST',
      headers: { 'X-Ruavo-Backup-Key': SECRET, 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(restored.status, 200, await restored.clone().text());
    assert.equal(target.db.prepare('SELECT name FROM stations WHERE id=?').get('s1')?.name, 'Parque Teste');

    const status = await fetch(`${target.base}/internal/backup/status`, { headers: { 'X-Ruavo-Backup-Key': SECRET } });
    assert.equal(status.status, 200);
    assert.equal((await status.json() as any).stations, 1);
  } finally { await source.close(); await target.close(); await unconfigured.close(); }
});

test('restore sem chave é recusado antes de ler o corpo', async () => {
  const api = await fixture(SECRET);
  try {
    seed(api.db);
    // JSON quebrado: se o corpo fosse lido antes da chave, a resposta seria 400.
    const noKey = await fetch(`${api.base}/internal/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quebrado":',
    });
    assert.equal(noKey.status, 401);
    const big = await fetch(`${api.base}/internal/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ruavo-Backup-Key': 'y'.repeat(SECRET.length) },
      body: JSON.stringify({ format: 'ruavo-sqlite-v1', tables: [], filler: 'x'.repeat(2 * 1024 * 1024) }),
    });
    assert.equal(big.status, 401);
    assert.equal(api.db.prepare('SELECT count(*) AS total FROM stations').get()?.total, 1);
  } finally { await api.close(); }
});

test('cache de fotos de lugares vai vazio no backup', () => {
  const db = openDatabase(':memory:');
  try {
    seed(db);
    db.exec('CREATE TABLE IF NOT EXISTS place_photo_cache (id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,expires_at INTEGER NOT NULL)');
    db.prepare("INSERT INTO place_photo_cache VALUES ('s1','f','{}',1)").run();
    const table = exportDatabaseBackup(db).tables.find(entry => entry.name === 'place_photo_cache');
    assert.deepEqual(table?.rows, []);
  } finally { db.close(); }
});
