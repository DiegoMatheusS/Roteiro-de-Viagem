import {runTransaction} from './database';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import type {Express} from 'express';
import type {FuelDatabase} from './db';
import {clientIp,asyncRoute} from './http';
import type {Coordinates} from './maps';
import {RADAR_SOURCES,type RoadAlert,type RadarKind,type RadarSource} from '../src/types/roadAlerts';
import {radarMatchesDirection} from '../src/services/radarDirection';
import {createOfficialRadarSync,initializeOfficialRadarDatabase,officialRadarStatus} from './officialRadars';
import {boundedRadarBytes} from './radarDownloads';

const REPOSITORY=RADAR_SOURCES.pardal.url;
const RELEASE_API='https://api.github.com/repos/murkiriel/pardal/releases/latest';
const ASSET='pardal-brasil-radares.zip';
const DAY=86400000,MAX_CSV=10*1024*1024;
export const RADAR_ATTRIBUTION='Pardal · © colaboradores do OpenStreetMap e fontes públicas indicadas na base';
const columns='lat,lng,kind,limit_kmh,source,active,end_lat,end_lng,direction_deg';
type Camera={id:string;lat:number;lng:number;kind:RadarKind;limit:number|null;source:string;active:number;
  endLat:number|null;endLng:number|null;direction:number|null};
type SyncRow={release_tag:string|null;digest:string|null;checked_at:string|null;updated_at:string|null;
  source_updated_at:string|null;next_check_at:string|null;next_attempt_at:string;last_error:string};

/** Separate public dataset: never mixes imported records with moderated reports or account data. */
export function initializeRadarDatabase(db:FuelDatabase){
  db.exec(`CREATE TABLE IF NOT EXISTS radar_cameras (
    id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('FIXED','SECTION','RED_LIGHT')),
    lat REAL NOT NULL CHECK(lat BETWEEN -90 AND 90),lng REAL NOT NULL CHECK(lng BETWEEN -180 AND 180),
    limit_kmh REAL,source TEXT NOT NULL,active INTEGER NOT NULL CHECK(active IN (0,1)),
    end_lat REAL,end_lng REAL,direction_deg REAL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
    generation TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS radar_cameras_geo ON radar_cameras(active,lat,lng);
  CREATE TABLE IF NOT EXISTS radar_sync (
    id INTEGER PRIMARY KEY CHECK(id=1),release_tag TEXT,digest TEXT,checked_at TEXT,updated_at TEXT,
    source_updated_at TEXT,next_check_at TEXT,next_attempt_at TEXT NOT NULL,last_error TEXT NOT NULL DEFAULT '',
    source_csv BLOB,license_text TEXT NOT NULL DEFAULT ''
  );
  INSERT OR IGNORE INTO radar_sync(id,next_attempt_at) VALUES(1,'1970-01-01T00:00:00.000Z');`);
  if(!(db.prepare('PRAGMA table_info(radar_sync)').all() as {name:string}[]).some(c=>c.name==='source_object_key'))
    db.exec('ALTER TABLE radar_sync ADD COLUMN source_object_key TEXT');
  initializeOfficialRadarDatabase(db);
}
// Metadata reads must not copy the complete CSV BLOB on every navigation request.
const syncRow=(db:FuelDatabase)=>db.prepare(`SELECT release_tag,digest,checked_at,updated_at,
  source_updated_at,next_check_at,next_attempt_at,last_error FROM radar_sync WHERE id=1`).get() as SyncRow;

/** One calendar month after the successful check; clamp Jan 31 to February's last day. */
export function nextMonthlyRadarCheck(timestamp:number):string{
  const date=new Date(timestamp),day=date.getUTCDate();
  date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+1);
  const lastDay=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  date.setUTCDate(Math.min(day,lastDay));return date.toISOString();
}

export function radarStatus(db:FuelDatabase,clock=Date.now()){
  const row=syncRow(db);
  const counts=db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(active),0) AS active FROM radar_cameras').get() as {total:number;active:number};
  return {available:counts.total>0,...counts,release:row.release_tag,checkedAt:row.checked_at,
    updatedAt:row.updated_at,sourceUpdatedAt:row.source_updated_at,nextCheckAt:row.next_check_at,
    stale:!row.next_check_at||Date.parse(row.next_check_at)<=clock,lastCheckFailed:!!row.last_error,
    source:'Pardal',sourceUrl:REPOSITORY,attribution:RADAR_ATTRIBUTION,license:'ODbL-1.0',
    licenseUrl:'/api/radars/license',exportUrl:'/api/radars/export.csv',updateFrequency:'monthly'};
}

/** The source CSV has numeric fields and a short source code, never free text/embedded CSV. */
export function parseRadarCsv(csv:string):Camera[]{
  if(Buffer.byteLength(csv)>MAX_CSV)throw Error('Base de radares acima do limite.');
  const lines=csv.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  if(lines.shift()!==columns||!lines.length||lines.length>100000)throw Error('Formato da base de radares inválido.');
  const cameras=new Map<string,Camera>();
  const number=(value:string,min:number,max:number,optional=false):number|null=>{
    if(optional&&value==='')return null;
    if(!/^-?\d+(?:\.\d+)?$/.test(value))throw Error('Número inválido na base de radares.');
    const n=Number(value);if(!Number.isFinite(n)||n<min||n>max)throw Error('Valor inválido na base de radares.');return n;
  };
  for(const line of lines){
    const v=line.split(',');
    if(v.length!==9||!['FIXED','SECTION','RED_LIGHT'].includes(v[2])||!['0','1'].includes(v[5])||
      !/^[A-Z0-9_+\/-]{1,160}$/.test(v[4]))throw Error('Registro inválido na base de radares.');
    const lat=number(v[0],-90,90)!,lng=number(v[1],-180,180)!,kind=v[2] as RadarKind;
    const limit=number(v[3],1,300,true),endLat=number(v[6],-90,90,true),endLng=number(v[7],-180,180,true);
    const direction=number(v[8],0,359.999,true);
    if((endLat===null)!==(endLng===null)||kind==='SECTION'&&endLat===null)throw Error('Trecho de radar incompleto.');
    // Limit, active flag and source can change without generating another camera identity.
    const id='pardal:'+createHash('sha256').update(JSON.stringify([lat,lng,kind,endLat,endLng,direction])).digest('hex').slice(0,24);
    const previous=cameras.get(id);
    cameras.set(id,{id,lat,lng,kind,limit:limit??previous?.limit??null,
      source:[...new Set([...(previous?.source.split('+')??[]),...v[4].split('+')])].sort().join('+'),
      active:Number(v[5]),endLat,endLng,direction});
  }
  if(!cameras.size)throw Error('Base de radares vazia.');return [...cameras.values()];
}

export interface RadarSourceStore{
  put(key:string,data:Uint8Array):Promise<void>;
  get(key:string):Promise<Uint8Array|null>;
}
export interface RadarSyncOptions{fetcher?:typeof fetch;clock?:()=>number;enabled?:boolean;sourceStore?:RadarSourceStore}
/** Upstream is contacted by this background job only, never by a map/API request. */
export function createRadarSync(db:FuelDatabase,{fetcher=fetch,clock=Date.now,enabled=process.env.PARDAL_ENABLED!=='0',sourceStore}:RadarSyncOptions={}){
  let pending:Promise<{outcome:string}>|null=null,closed=false;
  const abort=new AbortController();
  const run=(force=false):Promise<{outcome:string}>=>{
    if(pending)return pending;
    if(closed||!enabled)return Promise.resolve({outcome:'disabled'});
    const previous=syncRow(db),time=clock();
    if(!force&&(Date.parse(previous.next_attempt_at)>time||previous.next_check_at&&Date.parse(previous.next_check_at)>time))
      return Promise.resolve({outcome:'not_due'});
    // Persist retry throttling before I/O; restarts during a provider failure cannot multiply requests.
    db.prepare('UPDATE radar_sync SET next_attempt_at=? WHERE id=1').run(new Date(time+DAY).toISOString());
    pending=(async()=>{
      await Promise.resolve();
      try{
        const request=async(url:string,max:number)=>boundedRadarBytes(await fetcher(url,{
          headers:{Accept:'application/vnd.github+json','User-Agent':'Role-Radar-Sync'},
          signal:AbortSignal.any([abort.signal,AbortSignal.timeout(45000)])
        }),max);
        const release=JSON.parse((await request(RELEASE_API,2*1024*1024)).toString('utf8'));
        if(!/^dados-\d{4}-\d{2}-\d{2}$/.test(release.tag_name)||release.draft||release.prerelease||
          !Number.isFinite(Date.parse(release.published_at))||Date.parse(release.published_at)>clock()+DAY)
          throw Error('Versão de radares inválida.');
        const asset=release.assets?.find((a:any)=>a.name===ASSET);
        if(!asset||!/^sha256:[a-f0-9]{64}$/.test(asset.digest)||!Number.isSafeInteger(asset.size)||asset.size<1||asset.size>10*1024*1024)
          throw Error('Integridade da base de radares indisponível.');
        if(previous.source_updated_at&&Date.parse(release.published_at)<Date.parse(previous.source_updated_at))
          throw Error('A fonte retornou uma versão anterior dos radares.');
        const checkedAt=new Date(clock()).toISOString(),nextCheck=nextMonthlyRadarCheck(clock());
        if(asset.digest===previous.digest){
          db.prepare(`UPDATE radar_sync SET checked_at=?,next_check_at=?,next_attempt_at=?,last_error='',release_tag=? WHERE id=1`)
            .run(checkedAt,nextCheck,nextCheck,release.tag_name);
          return {outcome:'unchanged'};
        }
        const zip=await request(`${REPOSITORY}/releases/download/${release.tag_name}/${ASSET}`,10*1024*1024);
        if(zip.length!==asset.size||'sha256:'+createHash('sha256').update(zip).digest('hex')!==asset.digest)
          throw Error('Verificação de integridade dos radares falhou.');
        const files=unzipSync(zip,{filter:file=>{
          if(!['brasil/radares.csv','brasil/LICENCA-DADOS.txt'].includes(file.name))return false;
          if(file.originalSize>(file.name.endsWith('.csv')?MAX_CSV:128*1024))throw Error('Arquivo de radares acima do limite.');
          return true;
        }});
        const raw=files['brasil/radares.csv'],license=files['brasil/LICENCA-DADOS.txt'];
        if(!raw||!license)throw Error('Pacote de radares incompleto.');
        const csv=Buffer.from(raw).toString('utf8'),licenseText=Buffer.from(license).toString('utf8');
        if(!/ODbL|Open Database License/i.test(licenseText))throw Error('Licença dos radares ausente.');
        const cameras=parseRadarCsv(csv),updatedAt=new Date(clock()).toISOString();
        const sourceKey=sourceStore?`radars/${asset.digest.slice(7)}/source.csv`:null;
        // Publish the verified public source before its database generation.
        if(sourceKey)await sourceStore!.put(sourceKey,raw);
        const insert=db.prepare(`INSERT INTO radar_cameras(id,kind,lat,lng,limit_kmh,source,active,end_lat,end_lng,direction_deg,created_at,updated_at,generation)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET limit_kmh=excluded.limit_kmh,source=excluded.source,
          active=excluded.active,updated_at=excluded.updated_at,generation=excluded.generation`);
        runTransaction(db,()=>{
          for(const c of cameras)insert.run(c.id,c.kind,c.lat,c.lng,c.limit,c.source,c.active,c.endLat,c.endLng,c.direction,updatedAt,updatedAt,asset.digest);
          db.prepare('DELETE FROM radar_cameras WHERE generation<>?').run(asset.digest);
          db.prepare(`UPDATE radar_sync SET release_tag=?,digest=?,checked_at=?,updated_at=?,source_updated_at=?,
            next_check_at=?,next_attempt_at=?,last_error='',source_csv=?,license_text=?,source_object_key=? WHERE id=1`)
            .run(release.tag_name,asset.digest,checkedAt,updatedAt,release.published_at,nextCheck,nextCheck,sourceKey?null:Buffer.from(raw),licenseText,sourceKey);
        });
        return {outcome:'updated'};
      }catch{
        db.prepare("UPDATE radar_sync SET last_error='Atualização indisponível; última base preservada.' WHERE id=1").run();
        return {outcome:'failed'};
      }finally{pending=null;}
    })();return pending;
  };
  return {run,async close(){closed=true;abort.abort();await pending;}};
}

export function startRadarUpdates(db:FuelDatabase,options:RadarSyncOptions&{officialEnabled?:boolean}={}){
  const sync=createRadarSync(db,options);
  const official=createOfficialRadarSync(db,{enabled:options.officialEnabled??false,fetcher:options.fetcher,clock:options.clock});
  const run=()=>{void Promise.resolve().then(()=>Promise.all([sync.run(),official.run()])).then(([result])=>{
    if(result.outcome==='updated')console.log(`Radares: base Pardal salva no banco (${radarStatus(db).active} ativos); próxima consulta mensal agendada.`);
    if(result.outcome==='failed')console.warn('Radares: fonte indisponível; banco preservado. Nova tentativa em 24 horas.');
  }).catch(()=>console.warn('Radares: falha no agendador; confira o armazenamento persistente.'));};
  run();
  // Local due-date check. No upstream requests until the persisted monthly deadline.
  const timer=setInterval(run,6*3600000);timer.unref();
  return {async close(){clearInterval(timer);await Promise.all([sync.close(),official.close()]);}};
}

interface RadarCameraRow {
  id:string; dataset:RadarSource; kind:RadarKind; lat:number; lng:number;
  limit_kmh:number|null; direction_deg:number|null; created_at:string; updated_at:string;
  data_source?:string; direction_label?:string|null; camera_road?:string|null; camera_km?:number|null;
}
interface CameraBounds {south:number;north:number;west:number;east:number}

function camerasInBounds(db:FuelDatabase,bounds:CameraBounds,includeOfficial:boolean,viewport=false) {
  const where='WHERE active=1 AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?';
  const ordering=viewport?'ORDER BY lat,lng LIMIT 2001':'';
  const args=[bounds.south,bounds.north,bounds.west,bounds.east];
  const pardal=db.prepare(`SELECT id,'pardal' AS dataset,kind,lat,lng,limit_kmh,direction_deg,created_at,updated_at,
    source AS data_source FROM radar_cameras ${where} ${ordering}`).all(...args) as unknown as RadarCameraRow[];
  const official=includeOfficial?db.prepare(`SELECT id,dataset,'FIXED' AS kind,lat,lng,limit_kmh,direction_deg,
    created_at,updated_at,direction_label,camera_road,camera_km FROM official_radar_cameras ${where} ${ordering}`)
    .all(...args) as unknown as RadarCameraRow[]:[];
  return {pardal,official};
}

function asAlert(camera:RadarCameraRow,expiresAt:string):RoadAlert {
  const title=camera.kind==='RED_LIGHT'?'Fiscalização de semáforo':camera.kind==='SECTION'?'Radar de trecho':'Radar fixo';
  return {id:camera.id,kind:'speed_camera',lat:camera.lat,lng:camera.lng,
    note:`${title}${camera.limit_kmh?` · ${camera.limit_kmh} km/h`:''}`,createdAt:camera.created_at,expiresAt,
    source:camera.dataset,cameraKind:camera.kind,limitKmh:camera.limit_kmh,directionDegrees:camera.direction_deg,
    directionLabel:camera.direction_label??undefined,cameraRoad:camera.camera_road??undefined,cameraKm:camera.camera_km??undefined,
    dataSource:camera.data_source,datasetUpdatedAt:camera.updated_at};
}

const sourcePriority:Record<RadarSource,number>={'der-sp':0,antt:1,prf:2,dnit:3,pardal:4};
const compareCatalogCameras=(a:RadarCameraRow,b:RadarCameraRow)=>
  Number(b.limit_kmh!=null)-Number(a.limit_kmh!=null)||Number(b.direction_deg!=null)-Number(a.direction_deg!=null)||
  sourcePriority[a.dataset]-sourcePriority[b.dataset]||a.id.localeCompare(b.id);

/** Nearby copies are only collapsed at read time. Data and attribution stay with their original provider. */
function combineRadarCameras(pardal:RadarCameraRow[],official:RadarCameraRow[]) {
  if(!official.length)return pardal;
  const cellSize=.0005;
  const index=new Map<string,RadarCameraRow[]>();
  const cell=(c:RadarCameraRow)=>[Math.floor(c.lat/cellSize),Math.floor(c.lng/cellSize)] as const;
  const overlaps=(a:RadarCameraRow,b:RadarCameraRow)=>{
    if(a.camera_road&&b.camera_road&&a.camera_road!==b.camera_road)return false;
    if(a.direction_deg!=null&&b.direction_deg!=null&&Math.abs((a.direction_deg-b.direction_deg+540)%360-180)>60)return false;
    if(a.direction_label&&b.direction_label&&a.direction_label!==b.direction_label&&
      a.direction_label!=='Ambos os sentidos'&&b.direction_label!=='Ambos os sentidos')return false;
    const factor=Math.cos(a.lat*Math.PI/180);
    const tolerance=a.dataset===b.dataset ? .001 : .025;
    return Math.hypot((a.lat-b.lat)*111.195,(a.lng-b.lng)*111.195*factor)<=tolerance;
  };
  const hasCopy=(camera:RadarCameraRow)=>{
    const [x,y]=cell(camera);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
      if(index.get(`${x+dx},${y+dy}`)?.some(other=>overlaps(camera,other)))return true;
    }
    return false;
  };
  const filtered=official.sort(compareCatalogCameras).filter(camera=>{
    if(hasCopy(camera))return false;
    const key=cell(camera).join(',');
    const bucket=index.get(key);
    if(bucket)bucket.push(camera);else index.set(key,[camera]);
    return true;
  });
  return [...pardal.filter(camera=>camera.kind!=='FIXED'||!hasCopy(camera)),...filtered];
}

export function radarAlertsForRoute(db:FuelDatabase,path:Coordinates[],clock=Date.now(),includeOfficial=false):RoadAlert[]{
  const minLat=Math.min(...path.map(p=>p[0]))-.002,maxLat=Math.max(...path.map(p=>p[0]))+.002;
  const minLng=Math.min(...path.map(p=>p[1]))-.004,maxLng=Math.max(...path.map(p=>p[1]))+.004;
  const {pardal,official}=camerasInBounds(db,{south:minLat,north:maxLat,west:minLng,east:maxLng},includeOfficial);
  const segments=path.slice(1).map((b,i)=>({a:path[i],b}));
  const onRoute=(c:RadarCameraRow)=>{
    const factor=Math.cos(c.lat*Math.PI/180);
    return segments.some(({a,b})=>{
      if(c.lat<Math.min(a[0],b[0])-.002||c.lat>Math.max(a[0],b[0])+.002||
        c.lng<Math.min(a[1],b[1])-.004||c.lng>Math.max(a[1],b[1])+.004)return false;
      const x=(c.lng-a[1])*111.195*factor,y=(c.lat-a[0])*111.195;
      const dx=(b[1]-a[1])*111.195*factor,dy=(b[0]-a[0])*111.195;
      const t=Math.max(0,Math.min(1,(x*dx+y*dy)/Math.max(dx*dx+dy*dy,1e-12)));
      return Math.hypot(x-t*dx,y-t*dy)<=0.08&&radarMatchesDirection(c.direction_deg,a,b);
    });
  };
  // expiresAt bounds the client's cached response; it does not delete the saved dataset.
  const expiresAt=new Date(clock+DAY).toISOString();
  return combineRadarCameras(pardal.filter(onRoute),official.filter(onRoute)).map(c=>asAlert(c,expiresAt));
}

/** Consulta os radares dentro do retângulo exibido pelo mapa, sem raio em torno do GPS. */
export function radarAlertsForBounds(
  db:FuelDatabase,bounds:CameraBounds,clock=Date.now(),includeOfficial=false
):{alerts:RoadAlert[];truncated:boolean}{
  const {pardal,official}=camerasInBounds(db,bounds,includeOfficial,true);
  const cameras=combineRadarCameras(pardal,official);
  if(official.length)cameras.sort((a,b)=>a.lat-b.lat||a.lng-b.lng||a.id.localeCompare(b.id));
  const expiresAt=new Date(clock+DAY).toISOString();
  return {alerts:cameras.slice(0,2000).map(c=>asAlert(c,expiresAt)),
    truncated:cameras.length>2000||pardal.length>2000||official.length>2000};
}

export function registerRadarRoutes(app:Express,db:FuelDatabase,limit:(key:string,max:number,ms:number)=>void,sourceStore?:RadarSourceStore){
  app.get('/api/radars/status',(req,res)=>{
    limit(`radar-status:${clientIp(req)}`,30,60000);res.json({...radarStatus(db),officialSources:officialRadarStatus(db)});
  });
  app.get('/api/radars/export.csv',asyncRoute(async(req,res)=>{
    limit(`radar-export:${clientIp(req)}`,4,60000);
    const row=db.prepare('SELECT source_csv,source_object_key FROM radar_sync WHERE id=1').get() as {source_csv:Uint8Array|null;source_object_key:string|null};
    const source=row.source_csv??(row.source_object_key&&sourceStore?await sourceStore.get(row.source_object_key):null);
    if(!source){res.status(503).json({error:'Base de radares ainda indisponível.'});return;}
    res.setHeader('X-Data-License','ODbL-1.0');res.setHeader('Link','</api/radars/license>; rel="license"');
    res.type('text/csv').attachment('role-radares-pardal.csv').send(Buffer.from(source));
  }));
  app.get('/api/radars/license',(_req,res)=>{
    const row=db.prepare('SELECT license_text FROM radar_sync WHERE id=1').get() as {license_text:string};
    res.type('text/plain').send(`${RADAR_ATTRIBUTION}\n${REPOSITORY}\nhttps://opendatacommons.org/licenses/odbl/1-0/\n\n${row.license_text}`);
  });
}
