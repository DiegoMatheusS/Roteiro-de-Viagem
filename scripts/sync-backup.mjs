// Sincroniza o banco do backend principal (Cloudflare) para o reserva
// (Railway): baixa o backup protegido e restaura por cima da reserva.
// Uso: RUAVO_BACKUP_SOURCE_URL=https://ruavo-api...workers.dev \
//      RUAVO_BACKUP_TARGET_URL=https://...up.railway.app \
//      RUAVO_BACKUP_SECRET=... node scripts/sync-backup.mjs [--dry-run]
const source = process.env.RUAVO_BACKUP_SOURCE_URL;
const target = process.env.RUAVO_BACKUP_TARGET_URL;
const secret = process.env.RUAVO_BACKUP_SECRET;
const dryRun = process.argv.includes('--dry-run');

if (!source || !secret || (!target && !dryRun)) {
  console.error('Defina RUAVO_BACKUP_SOURCE_URL, RUAVO_BACKUP_TARGET_URL e RUAVO_BACKUP_SECRET.');
  process.exit(1);
}
const headers = { 'X-Ruavo-Backup-Key': secret };

const download = await fetch(new URL('/api/internal/backup', source), {
  headers, signal: AbortSignal.timeout(120000),
});
if (!download.ok) {
  console.error(`Export do principal falhou: HTTP ${download.status} ${await download.text()}`);
  process.exit(1);
}
const body = await download.text();
const backup = JSON.parse(body);
if (backup.format !== 'ruavo-sqlite-v1' || !Array.isArray(backup.tables)) {
  console.error('Backup em formato inesperado; nada foi restaurado.');
  process.exit(1);
}
const rows = backup.tables.reduce((sum, table) => sum + table.rows.length, 0);
console.log(`Backup de ${backup.exportedAt}: ${rows} registros, ${(body.length / 1024).toFixed(0)} KB.`);
if (dryRun) process.exit(0);

const restore = await fetch(new URL('/api/internal/restore', target), {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body,
  signal: AbortSignal.timeout(180000),
});
const result = await restore.json().catch(() => ({}));
if (!restore.ok) {
  console.error(`Restore na reserva falhou: HTTP ${restore.status} ${result.error || ''}`);
  process.exit(1);
}
console.log(`Reserva sincronizada: ${result.rows} registros restaurados.`);
