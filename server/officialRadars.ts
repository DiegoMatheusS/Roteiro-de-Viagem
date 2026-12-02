import {createHash} from 'node:crypto';
import {RADAR_SOURCES,type OfficialRadarSource} from '../src/types/roadAlerts';
import {runTransaction,type FuelDatabase} from './database';
import {fetchOfficialRadars,OFFICIAL_RADAR_SOURCES} from './officialRadarSources';

const DAY = 86400000;
const CHECK_INTERVAL = 7 * DAY;

export function initializeOfficialRadarDatabase(db: FuelDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS official_radar_cameras (
    id TEXT PRIMARY KEY, dataset TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
    active INTEGER NOT NULL CHECK(active IN (0,1)), limit_kmh REAL, direction_deg REAL,
    direction_label TEXT, camera_road TEXT, camera_km REAL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS official_radar_cameras_geo ON official_radar_cameras(active,lat,lng);
  CREATE INDEX IF NOT EXISTS official_radar_cameras_dataset ON official_radar_cameras(dataset);
  CREATE TABLE IF NOT EXISTS official_radar_sync (
    dataset TEXT PRIMARY KEY, digest TEXT, source_updated_at TEXT, checked_at TEXT, updated_at TEXT,
    next_attempt_at INTEGER NOT NULL DEFAULT 0, last_check_failed INTEGER NOT NULL DEFAULT 0
  );`);
  const insert = db.prepare('INSERT OR IGNORE INTO official_radar_sync(dataset) VALUES(?)');
  for (const source of OFFICIAL_RADAR_SOURCES) insert.run(source);
}

interface SyncState {
  dataset: OfficialRadarSource;
  digest: string | null;
  source_updated_at: string | null;
  checked_at: string | null;
  updated_at: string | null;
  next_attempt_at: number;
  last_check_failed: number;
}

export function officialRadarStatus(db: FuelDatabase) {
  const states = db.prepare(`SELECT s.dataset,s.source_updated_at,s.checked_at,s.updated_at,s.next_attempt_at,s.last_check_failed,
    COUNT(c.id) AS total, COALESCE(SUM(c.active),0) AS active FROM official_radar_sync s
    LEFT JOIN official_radar_cameras c ON c.dataset=s.dataset GROUP BY s.dataset ORDER BY s.dataset`)
    .all() as unknown as Array<SyncState & {total:number;active:number}>;
  return states.map(row => ({id:row.dataset, source:RADAR_SOURCES[row.dataset].label, sourceUrl:RADAR_SOURCES[row.dataset].url,
    total:row.total, active:row.active, sourceUpdatedAt:row.source_updated_at, checkedAt:row.checked_at,
    updatedAt:row.updated_at, nextCheckAt:row.next_attempt_at ? new Date(row.next_attempt_at).toISOString() : null,
    lastCheckFailed:Boolean(row.last_check_failed)}));
}

interface OfficialRadarSyncOptions {
  enabled?: boolean;
  fetcher?: typeof fetch;
  clock?: () => number;
}

/** Each provider publishes independently. Requests from the app only read SQLite. */
export function createOfficialRadarSync(db: FuelDatabase, {enabled = true, fetcher = fetch, clock = Date.now}: OfficialRadarSyncOptions = {}) {
  const abort = new AbortController();
  let pending: Promise<void> | undefined;
  const sync = async (state: SyncState) => {
    db.prepare('UPDATE official_radar_sync SET next_attempt_at=? WHERE dataset=?').run(clock() + DAY, state.dataset);
    try {
      const {records, date} = await fetchOfficialRadars(state.dataset, fetcher, abort.signal);
      abort.signal.throwIfAborted();
      const timestamp = Date.parse(date ?? '');
      const updatedAt = new Date(clock()).toISOString();
      const sourceUpdatedAt = Number.isFinite(timestamp) && timestamp <= clock() + DAY ? new Date(timestamp).toISOString() : null;
      if (sourceUpdatedAt && state.source_updated_at && sourceUpdatedAt < state.source_updated_at)
        throw new Error('A fonte retornou uma edição anterior.');
      const digest = createHash('sha256').update(JSON.stringify(records)).digest('hex');
      runTransaction(db, () => {
        if (digest !== state.digest) {
          db.prepare('DELETE FROM official_radar_cameras WHERE dataset=?').run(state.dataset);
          const insert = db.prepare(`INSERT INTO official_radar_cameras(id,dataset,lat,lng,active,limit_kmh,
            direction_deg,direction_label,camera_road,camera_km,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
          for (const radar of records) insert.run(radar.id,state.dataset,radar.lat,radar.lng,Number(radar.active),radar.limit,
            radar.direction,radar.directionLabel,radar.road,radar.km,updatedAt,updatedAt);
        }
        db.prepare(`UPDATE official_radar_sync SET digest=?,source_updated_at=?,checked_at=?,updated_at=?,
          next_attempt_at=?,last_check_failed=0 WHERE dataset=?`)
          .run(digest,sourceUpdatedAt ?? state.source_updated_at,updatedAt,digest === state.digest ? state.updated_at : updatedAt,
            clock() + CHECK_INTERVAL,state.dataset);
      });
    } catch {
      if (!abort.signal.aborted) {
        db.prepare('UPDATE official_radar_sync SET last_check_failed=1 WHERE dataset=?').run(state.dataset);
        console.warn(`Radares ${RADAR_SOURCES[state.dataset].label}: fonte indisponível; próxima tentativa em 24 horas.`);
      }
    }
  };
  return {
    nextDue(): number | null {
      return enabled ? (db.prepare('SELECT MIN(next_attempt_at) AS due FROM official_radar_sync').get() as {due:number|null}).due : null;
    },
    run(): Promise<void> {
      if (pending) return pending;
      if (!enabled || abort.signal.aborted) return Promise.resolve();
      const due = db.prepare('SELECT * FROM official_radar_sync WHERE next_attempt_at<=?').all(clock()) as unknown as SyncState[];
      // Reserve the due times before I/O so an interrupted run can be retried safely.
      pending = Promise.allSettled(due.map(sync)).then(results => {
        if (results.some(result => result.status === 'rejected')) console.warn('Radares oficiais: falha no armazenamento da atualização.');
      }).finally(() => { pending = undefined; });
      return pending;
    },
    async close() { abort.abort(); await pending; }
  };
}
