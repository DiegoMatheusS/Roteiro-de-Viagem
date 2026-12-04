import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync,strToU8} from 'fflate';
import {openDatabase} from '../server/db';
import {createApi} from '../server/app';
import {createRadarSync,nextMonthlyRadarCheck,parseRadarCsv,radarAlertsForRoute,radarStatus} from '../server/radars';
import {createOfficialRadarSync,officialRadarStatus} from '../server/officialRadars';
import {upcomingRoadAlert} from '../src/services/roadAlertDistance';
import {roadAlertBannerText,roadAlertTitle} from '../src/services/roadAlertPresentation';
import type {RoadAlert} from '../src/types/roadAlerts';

const header='lat,lng,kind,limit_kmh,source,active,end_lat,end_lng,direction_deg';
const csv=(...rows:string[])=>header+'\n'+rows.join('\n')+'\n';
const east='-23.5,-46.595,FIXED,60,CET-SP+OSM,1,,,90';
const west='-23.5,-46.594,FIXED,50,DNIT,1,,,270';
const noDirection='-23.5,-46.593,FIXED,,OSM,1,,,';
const inactive='-23.5,-46.592,FIXED,40,OSM,0,,,90';
const red='-23.5,-46.591,RED_LIGHT,,CET-SP,1,,,90';
const route:[number,number][]=[[-23.5,-46.6],[-23.5,-46.58]];
const license='Pardal · © colaboradores do OpenStreetMap\nOpen Database License (ODbL) 1.0\nFontes: CET-SP, DNIT e OSM.';
function fixture(text:string,day='2026-11-12'){
  const zip=zipSync({'brasil/radares.csv':strToU8(text),'brasil/LICENCA-DADOS.txt':strToU8(license)});
  const release={tag_name:'dados-'+day,published_at:day+'T12:00:00Z',draft:false,prerelease:false,
    assets:[{name:'pardal-brasil-radares.zip',size:zip.byteLength,digest:'sha256:'+createHash('sha256').update(zip).digest('hex')}]};
  const calls:string[]=[];
  const fetcher=(async(url:string|URL|Request)=>{
    calls.push(String(url));
    if(String(url).endsWith('/releases/latest'))return Response.json(release);
    assert.equal(String(url),`https://github.com/murkiriel/pardal/releases/download/dados-${day}/pardal-brasil-radares.zip`);
    return new Response(zip);
  }) as typeof fetch;
  return {zip,release,calls,fetcher};
}

test('monthly due dates clamp calendar month ends, including leap years',()=>{
  assert.equal(nextMonthlyRadarCheck(Date.parse('2026-01-31T15:10:00Z')),'2026-02-28T15:10:00.000Z');
  assert.equal(nextMonthlyRadarCheck(Date.parse('2028-01-31T15:10:00Z')),'2028-02-29T15:10:00.000Z');
  assert.equal(nextMonthlyRadarCheck(Date.parse('2026-12-13T15:10:00Z')),'2027-01-13T15:10:00.000Z');
});

test('CSV keeps unknown values unknown, excludes malformed imports and merges exact duplicates',()=>{
  const records=parseRadarCsv(csv(east,noDirection,east.replace('CET-SP+OSM','DNIT')));
  assert.equal(records.length,2);
  assert.equal(records[0].source,'CET-SP+DNIT+OSM');
  assert.equal(records[1].limit,null);assert.equal(records[1].direction,null);
  for(const bad of [header,csv(east.replace('60','NaN')),csv(east.replace('-23.5','91')),
    csv(east.replace(',1,,,90',',1,,,360')),csv(east.replace('FIXED','SECTION')),
    csv(east.replace('CET-SP+OSM','<script>')),csv(east.replace(',1,,,90',',yes,,,90'))])
    assert.throws(()=>parseRadarCsv(bad));
});

test('initial import persists in the existing database and checks only once per calendar month across restarts',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'role-radars-')),file=join(folder,'role.sqlite');
  let db=openDatabase(file),time=Date.parse('2026-11-13T15:00:00Z');
  const source=fixture(csv(east,west,noDirection,inactive,red));
  try{
    let service=createRadarSync(db,{fetcher:source.fetcher,clock:()=>time,enabled:true});
    assert.equal((await service.run()).outcome,'updated');assert.equal(source.calls.length,2);
    assert.deepEqual([radarStatus(db,time).total,radarStatus(db,time).active],[5,4]);
    const before=radarStatus(db,time);
    assert.equal(before.nextCheckAt,'2026-12-13T15:00:00.000Z');
    assert.equal((await service.run()).outcome,'not_due');
    await service.close();db.close();db=openDatabase(file);
    service=createRadarSync(db,{fetcher:source.fetcher,clock:()=>time,enabled:true});
    time=Date.parse('2026-12-13T14:59:59Z');
    assert.equal((await service.run()).outcome,'not_due');assert.equal(source.calls.length,2);
    time+=1000;
    assert.equal((await service.run()).outcome,'unchanged');assert.equal(source.calls.length,3,'same hash downloads metadata only');
    assert.equal(radarStatus(db,time).updatedAt,before.updatedAt);
    assert.equal(radarStatus(db,time).nextCheckAt,'2027-01-13T15:00:00.000Z');
    assert.equal((db.prepare('SELECT source_csv FROM radar_sync').get() as any).source_csv.byteLength,
      Buffer.byteLength(csv(east,west,noDirection,inactive,red)));
    await service.close();
  }finally{db.close();rmSync(folder,{recursive:true,force:true});}
});

test('replacement updates identities without duplicates, removes absent points, disables inactive cameras and preserves community reports',async()=>{
  const db=openDatabase(':memory:');let time=Date.parse('2026-11-13T15:00:00Z');
  try{
    const first=fixture(csv(east,west));
    await createRadarSync(db,{fetcher:first.fetcher,clock:()=>time}).run();
    const firstId=radarAlertsForRoute(db,route,time)[0].id;
    db.prepare(`INSERT INTO road_alerts(id,kind,lat,lng,status,created_at,expires_at) VALUES('community','pothole',-23.5,-46.59,'approved',?,?)`)
      .run(new Date(time).toISOString(),'2027-01-01');
    time=Date.parse('2026-12-13T15:00:00Z');
    const next=fixture(csv(east.replace(',60,',',80,'),inactive),'2026-12-12');
    assert.equal((await createRadarSync(db,{fetcher:next.fetcher,clock:()=>time}).run()).outcome,'updated');
    const alerts=radarAlertsForRoute(db,route,time);
    assert.equal(alerts.length,1);assert.equal(alerts[0].id,firstId);assert.equal(alerts[0].limitKmh,80);
    assert.equal(radarStatus(db,time).total,2);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM road_alerts').get() as any).n,1);
    assert.equal((await createRadarSync(db,{fetcher:next.fetcher,clock:()=>time}).run(true)).outcome,'unchanged');
    assert.equal(radarStatus(db,time).total,2);
  }finally{db.close();}
});

test('bad integrity, invalid CSV, provider failures and old releases preserve the last complete dataset and throttle retries',async()=>{
  const db=openDatabase(':memory:');let time=Date.parse('2026-11-13T15:00:00Z');
  const good=fixture(csv(east));
  try{
    await createRadarSync(db,{fetcher:good.fetcher,clock:()=>time}).run();
    time=Date.parse('2026-12-13T15:00:00Z');
    const broken=fixture(csv(west),'2026-12-12');broken.release.assets[0].digest='sha256:'+'a'.repeat(64);
    assert.equal((await createRadarSync(db,{fetcher:broken.fetcher,clock:()=>time}).run()).outcome,'failed');
    const original=radarAlertsForRoute(db,route,time)[0];assert.equal(original.limitKmh,60);
    assert.equal(radarStatus(db,time).lastCheckFailed,true);
    assert.equal((await createRadarSync(db,{fetcher:good.fetcher,clock:()=>time}).run()).outcome,'not_due');
    time+=86400000;
    const invalid=fixture(csv(east.replace('-23.5','999')),'2026-12-12');
    assert.equal((await createRadarSync(db,{fetcher:invalid.fetcher,clock:()=>time}).run()).outcome,'failed');
    assert.equal(radarAlertsForRoute(db,route,time)[0].id,original.id);
    time+=86400000;
    const unavailable=async()=>new Response('offline',{status:503});
    assert.equal((await createRadarSync(db,{fetcher:unavailable as typeof fetch,clock:()=>time}).run()).outcome,'failed');
    assert.equal(radarStatus(db,time).total,1);
    const older=fixture(csv(west),'2026-11-01');
    assert.equal((await createRadarSync(db,{fetcher:older.fetcher,clock:()=>time}).run(true)).outcome,'failed');
    assert.equal(radarAlertsForRoute(db,route,time)[0].id,original.id);
  }finally{db.close();}
});

test('concurrent sync requests share one download and a disabled updater never calls the source',async()=>{
  const db=openDatabase(':memory:'),source=fixture(csv(east));
  try{
    const service=createRadarSync(db,{fetcher:source.fetcher});
    const tasks=await Promise.all([service.run(),service.run(),service.run()]);
    assert.ok(tasks.every(r=>r.outcome==='updated'));assert.equal(source.calls.length,2);
    assert.equal((await createRadarSync(db,{enabled:false,fetcher:source.fetcher}).run(true)).outcome,'disabled');
    assert.equal(source.calls.length,2);
    await service.close();assert.equal((await service.run(true)).outcome,'disabled');
  }finally{db.close();}
});

test('route selection respects active flags, enforced direction, nearby parallel roads and unknown limits',async()=>{
  const db=openDatabase(':memory:'),time=Date.parse('2026-11-13T15:00:00Z');
  try{
    const parallel=east.replace('-23.5','-23.502');
    const source=fixture(csv(east,west,noDirection,inactive,red,parallel));
    await createRadarSync(db,{fetcher:source.fetcher,clock:()=>time}).run();
    const forward=radarAlertsForRoute(db,route,time);
    assert.deepEqual(forward.map(r=>r.lng).sort((a,b)=>a-b),[-46.595,-46.593,-46.591]);
    const unknown=forward.find(r=>r.lng===-46.593);assert.ok(unknown);assert.equal(unknown.limitKmh,null);
    const backward=radarAlertsForRoute(db,[...route].reverse(),time);
    assert.deepEqual(backward.map(r=>r.lng).sort((a,b)=>a-b),[-46.594,-46.593]);
    const upcoming=upcomingRoadAlert(forward,route,route[0],0,2,time,{speedKmH:100});
    assert.ok(upcoming);
    assert.equal(upcoming.alert.lng,-46.595);
    assert.match(roadAlertBannerText(upcoming.alert.kind,upcoming.distanceKm,upcoming.alert),/60 km\/h/);
    const semaphore=forward.find(r=>r.cameraKind==='RED_LIGHT');assert.ok(semaphore);
    assert.equal(roadAlertTitle(semaphore),'Fiscalização de semáforo');
    assert.equal(upcomingRoadAlert([forward[0]],[...route].reverse(),route[1],0,2,time,{speedKmH:100}),null);
    const farParallel:RoadAlert={...forward[0],lat:-23.502,directionDegrees:null};
    assert.equal(upcomingRoadAlert([farParallel],route,route[0],0,2,time,{speedKmH:100}),null);
  }finally{db.close();}
});

test('existing API returns saved radars with attribution, exposes only public exports and never downloads on a read',async()=>{
  const db=openDatabase(':memory:'),source=fixture(csv(east,inactive));
  await createRadarSync(db,{fetcher:source.fetcher}).run();
  const server=createApi({db}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as any).port}/api`;
  try{
    const response=await fetch(base+'/road-alerts/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({routePath:route})});
    assert.equal(response.status,200);
    const body=await response.json() as any;
    assert.equal(body.alerts.length,1);assert.equal(body.alerts[0].source,'pardal');
    assert.equal(body.alerts[0].limitKmh,60);assert.equal(body.radars.license,'ODbL-1.0');
    assert.equal(body.radars.updateFrequency,'monthly');
    const status=await (await fetch(base+'/radars/status')).json() as any;
    assert.equal(status.total,2);assert.equal(status.active,1);assert.equal('source_csv' in status,false);
    const exported=await fetch(base+'/radars/export.csv');
    assert.equal(exported.headers.get('x-data-license'),'ODbL-1.0');
    assert.equal(await exported.text(),csv(east,inactive));
    const attribution=await (await fetch(base+'/radars/license')).text();
    assert.match(attribution,/OpenStreetMap/);assert.match(attribution,/CET-SP/);assert.match(attribution,/ODbL/);
    assert.equal(source.calls.length,2,'client reads must never query Pardal');
    assert.equal((await fetch(base+'/radars/sync',{method:'POST'})).status,404,'no public force-refresh endpoint');
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
});

test('object storage exports the verified CSV and failed uploads preserve the last database generation',async()=>{
  const db=openDatabase(':memory:');let time=Date.parse('2026-11-13T15:00:00Z'),failUploads=false;
  const objects=new Map<string,Uint8Array>();
  const sourceStore={
    async put(key:string,data:Uint8Array){if(failUploads)throw Error('storage unavailable');objects.set(key,Uint8Array.from(data));},
    async get(key:string){return objects.get(key)??null;},
  };
  const firstCsv=csv(east),first=fixture(firstCsv);
  const server=createApi({db,radarSourceStore:sourceStore}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as any).port}/api`;
  try{
    assert.equal((await createRadarSync(db,{sourceStore,fetcher:first.fetcher,clock:()=>time}).run()).outcome,'updated');
    const row=db.prepare('SELECT source_csv,source_object_key,digest FROM radar_sync').get() as any;
    assert.equal(row.source_csv,null,'the potentially large public CSV does not occupy a Durable Object row');
    assert.equal(Buffer.from(objects.get(row.source_object_key)!).toString(),firstCsv);
    const response=await fetch(base+'/radars/export.csv');
    assert.equal(response.status,200);assert.equal(await response.text(),firstCsv);
    time=Date.parse('2026-12-13T15:00:00Z');failUploads=true;
    const next=fixture(csv(west),'2026-12-12');
    assert.equal((await createRadarSync(db,{sourceStore,fetcher:next.fetcher,clock:()=>time}).run()).outcome,'failed');
    const retained=db.prepare('SELECT source_object_key,digest FROM radar_sync').get() as any;
    assert.equal(retained.source_object_key,row.source_object_key);assert.equal(retained.digest,row.digest);
    assert.equal(radarAlertsForRoute(db,route,time)[0].limitKmh,60);
    assert.equal(await (await fetch(base+'/radars/export.csv')).text(),firstCsv);
    objects.clear();assert.equal((await fetch(base+'/radars/export.csv')).status,503,'a missing object is not exported as an empty dataset');
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
});

const derRow=(id:number,sense:string,state:string,lng:string,type='Controlador')=>`<radares>
  <RAD_CODIGO>${id}</RAD_CODIGO><TipoRadar>${type}</TipoRadar><rad_ativo>Ativo</rad_ativo>
  <trc_em_operacao>${state}</trc_em_operacao><Rodovia>SP 055</Rodovia><KmInicial>42,75</KmInicial>
  <Orientacao>${sense}</Orientacao><Latitude>-23,5</Latitude><Longitude>${lng}</Longitude>
  <rad_vel_regul>080/060 Km/h</rad_vel_regul></radares>`;
const anttRoot='https://dados.antt.gov.br/dataset/radar/resource/fixture/download/';
const anttFile=anttRoot+'dados-dos-radares11_2026.json';
const prfRow=(id:string,lng:number,sense:string,status='ATIVO')=>({IDENTIFICADOR:id,CONCESSIONÁRIA:'Operadora',
  ESTADO:status,'TIPO EQUIPAMENTO':'CONTROLADOR',BR:101,LOCAL:42.5,SENTIDO:sense,
  LATITUDE:-23.5,LONGITUDE:lng,'VELOCIDADE LEVE':70});
const officialFixture=()=>{
  let brokenPrf=false;
  const requested:string[]=[];
  const fetcher=(async(input:string|URL|Request)=>{
    const url=String(input);
    requested.push(url);
    if(url.includes('dersp.der.sp.gov.br'))return new Response('<NewDataSet>'+derRow(1,'Leste','true','-46,595')+
      derRow(2,'Oeste','true','-46,595')+derRow(3,'Norte','false','-46,585')+
      derRow(4,'Norte','true','-46,581','Portátil')+'</NewDataSet>');
    if(url.includes('servicos.dnit.gov.br'))return Response.json({type:'FeatureCollection',features:[{
      type:'Feature',geometry:{type:'Point',coordinates:[-46.588,-23.5]},
      properties:{codigo:'SP0123',tipo:1,rodovia:'488',km:'4,840'}
    }]});
    if(url.includes('script.google.com'))return brokenPrf?Response.json({records:[]}):Response.json({records:[
      prfRow('same',-46.59,'CRESCENTE'),prfRow('opposite',-46.59,'DECRESCENTE'),
      prfRow('inactive',-46.584,'CRESCENTE','INOPERANTE'),prfRow('invalid',0,'CRESCENTE')
    ]});
    if(url.includes('package_show'))return Response.json({result:{resources:[
      {format:'JSON',url:anttRoot+'dados-dos-radares9_2026.json',last_modified:'2026-10-10'},
      {format:'JSON',url:anttFile,last_modified:'2026-12-01'},
      {format:'JSON',url:'https://example.invalid/download/dados-dos-radares12_2026.json'}
    ]}});
    assert.equal(url,anttFile);
    return Response.json([{tipo_de_radar:'Controlador',situacao:'Ativo',rodovia:'BR-101',uf:'SP',km_m:'42,5',
      tipo_de_pista:'Principal',sentido:'Crescente',latitude:'-23,5',longitude:'-46,59',velocidade_leve:70}]);
  }) as typeof fetch;
  return {fetcher,requested,breakPrf(){brokenPrf=true;}};
};

test('official fixed cameras use the existing map and route with source, limits and deduplication',async()=>{
  const db=openDatabase(':memory:'),data=officialFixture();
  const sync=createOfficialRadarSync(db,{fetcher:data.fetcher});
  await createRadarSync(db,{fetcher:fixture(csv(east)).fetcher}).run();
  await sync.run();
  const server=createApi({db}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api`;
  const bounds='/road-alerts/map?south=-23.51&north=-23.49&west=-46.61&east=-46.57';
  const routeRequest=(officialRadars:boolean)=>fetch(base+'/road-alerts/route',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({routePath:route,officialRadars})});
  try{
    const {alerts:legacy}=await (await fetch(base+bounds)).json() as {alerts:RoadAlert[]};
    assert.deepEqual(legacy.map(a=>a.source),['pardal']);
    assert.equal(legacy[0].limitKmh,60);
    assert.equal((await (await routeRequest(false)).json() as {alerts:RoadAlert[]}).alerts.length,1);
    const {alerts:map}=await (await fetch(base+bounds+'&officialRadars=1')).json() as {alerts:RoadAlert[]};
    assert.equal(map.length,5);
    assert.deepEqual(map.filter(a=>a.source==='der-sp').map(a=>a.directionLabel).sort(),['Leste','Oeste']);
    assert.equal(map.find(a=>a.source==='prf')?.directionLabel,'Decrescente');
    assert.equal(map.find(a=>a.source==='antt')?.cameraRoad,'BR-101');
    assert.equal(map.find(a=>a.source==='dnit')?.limitKmh,null);
    const {alerts:along}=await (await routeRequest(true)).json() as {alerts:RoadAlert[]};
    const der=along.find(a=>a.source==='der-sp');
    assert.equal(along.filter(a=>a.source==='der-sp').length,1);
    assert.equal(der?.directionDegrees,90);
    assert.equal(der?.cameraKm,42.75);
    assert.equal(der?.limitKmh,80);
    assert.equal(upcomingRoadAlert(along,route,route[0],0,2,Date.now(),{speedKmH:100})?.alert.id,der?.id);
    assert.equal(radarAlertsForRoute(db,[...route].reverse(),Date.now(),true).find(a=>a.source==='der-sp')?.directionDegrees,270);
    assert.equal(await (await fetch(base+'/radars/export.csv')).text(),csv(east));
    const status=await (await fetch(base+'/radars/status')).json() as {officialSources:ReturnType<typeof officialRadarStatus>};
    assert.deepEqual(status.officialSources.map(p=>[p.id,p.active]),[['antt',1],['der-sp',2],['dnit',1],['prf',2]]);
    assert.equal(data.requested.length,5,'application reads do not contact any provider');
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await sync.close();db.close();}
});

test('official sources synchronize independently and retain a saved snapshot on an invalid download',async()=>{
  const db=openDatabase(':memory:'),fixture=officialFixture();
  const week=7*86400000;
  let time=Date.parse('2026-12-02T12:00:00Z');
  const service=createOfficialRadarSync(db,{fetcher:fixture.fetcher,clock:()=>time});
  const status=(id:string)=>officialRadarStatus(db).find(p=>p.id===id)!;
  try{
    await Promise.all([service.run(),service.run()]);
    const prfBefore=status('prf'),derBefore=status('der-sp');
    assert.equal(fixture.requested.length,5);
    assert.ok(fixture.requested.includes(anttFile),'selects the latest JSON on the ANTT catalog');
    await service.run();
    assert.equal(fixture.requested.length,5);
    fixture.breakPrf();time+=week;
    await service.run();
    assert.equal(status('prf').active,prfBefore.active);
    assert.equal(status('prf').updatedAt,prfBefore.updatedAt);
    assert.equal(status('prf').lastCheckFailed,true);
    assert.equal(status('der-sp').checkedAt,new Date(time).toISOString());
    assert.equal(status('der-sp').updatedAt,derBefore.updatedAt);
    assert.equal(service.nextDue(),time+86400000);
  }finally{await service.close();db.close();}
});
