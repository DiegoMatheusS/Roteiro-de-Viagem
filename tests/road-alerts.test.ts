import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { distanceToRouteKm } from '../server/roadAlerts';
import { radarAlertDistanceKm, RADAR_ALERT_FAST_SPEED_KMH, upcomingRoadAlert } from '../src/services/roadAlertDistance';
import { roadAlertBannerText } from '../src/services/roadAlertPresentation';
import {roadAlertSeverity,roadAlertLayerPriority} from '../src/services/roadAlertPriority';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const route: [number, number][] = [[-23.5,-46.6],[-23.5,-46.59],[-23.5,-46.58]];
test('map shows all approved hazards inside visible bounds without GPS radius',async()=>{
  const db=openDatabase(':memory:');
  const created=new Date().toISOString(),valid=new Date(Date.now()+3600000).toISOString();
  const expired=new Date(Date.now()-1000).toISOString();
  const insert=db.prepare(`INSERT INTO road_alerts
    (id,kind,lat,lng,note,status,created_at,expires_at)
    VALUES(?,?,?,?,?,?,?,?)`);
  insert.run('near','accident',-23.5,-46.6,'','approved',created,valid);
  insert.run('far','roadworks',-23.5,-46.4,'','approved',created,valid);
  insert.run('outside','accident',-23.5,-45.9,'','approved',created,valid);
  insert.run('pending','robbery',-23.5,-46.55,'','pending',created,valid);
  insert.run('expired','accident',-23.5,-46.56,'','approved',created,expired);
  const server=createApi({db}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as any).port}/api/road-alerts/map`;
  try{
    const response=await fetch(`${base}?south=-23.6&north=-23.4&west=-46.7&east=-46.3`);
    assert.equal(response.status,200);
    const payload=await response.json() as {alerts:{id:string}[]};
    assert.deepEqual(payload.alerts.map(a=>a.id).sort(),['far','near']);
    // Distante do GPS e sem rota, mas dentro da área: permanece visível.
    const invalid=await fetch(`${base}?south=-23.4&north=-23.6&west=-46.7&east=-46.3`);
    assert.equal(invalid.status,400);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    db.close();
  }
});
test('severity changes draw order without filtering alerts by distance',()=>{
  assert.equal(roadAlertSeverity('accident'),'critical');
  assert.equal(roadAlertSeverity('roadworks'),'high');
  assert.equal(roadAlertSeverity('speed_camera'),'info');
  assert.ok(roadAlertLayerPriority('accident')>roadAlertLayerPriority('roadworks'));
  assert.ok(roadAlertLayerPriority('roadworks')>roadAlertLayerPriority('speed_camera'));
});

test('distance to road uses full segments, not only point markers', () => {
  assert.ok(distanceToRouteKm([-23.5, -46.595],route) < 0.01);
  assert.ok(distanceToRouteKm([-23.51, -46.595],route) > 1);
});
test('active alert appears only ahead, expires and ignores other roads', () => {
  const base = { kind: 'pothole' as const, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(), note:'', id:'a',lat:-23.5,lng:-46.585 };
  assert.ok(upcomingRoadAlert([base],route,[-23.5,-46.597],0,2)?.distanceKm);
  assert.equal(upcomingRoadAlert([base],route,[-23.5,-46.581],1.9,2),null);
  assert.equal(upcomingRoadAlert([{...base,lat:-23.52}],route,[-23.5,-46.597],0,2),null);
  assert.equal(upcomingRoadAlert([{...base,expiresAt:new Date(Date.now()-1000).toISOString()}],route,[-23.5,-46.597],0,2),null);
});
test('car breakdown and accident banners describe verified remaining distance',()=>{
  assert.equal(roadAlertBannerText('broken_vehicle',0.24),'Carro quebrado na pista a 240 metros');
  assert.equal(roadAlertBannerText('accident',1.2),'Acidente na pista a 1,2 km');
});

test('upgrading the road hazard categories preserves existing community confirmations',()=>{
  const folder=mkdtempSync(join(tmpdir(),'role-alert-upgrade-'));
  const file=join(folder,'alerts.sqlite');
  try {
    const old=new DatabaseSync(file);
    old.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',created_at TEXT NOT NULL);
      CREATE TABLE road_alerts (id TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK(kind IN ('pothole','broken_vehicle','accident','speed_camera','road_obstruction','flooded_road','police_presence','robbery')),
        lat REAL NOT NULL,lng REAL NOT NULL,note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,expires_at TEXT NOT NULL,reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,reviewed_at TEXT);
      CREATE TABLE road_alert_checks (alert_id TEXT NOT NULL REFERENCES road_alerts(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,present INTEGER NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(alert_id,user_id));
      INSERT INTO users VALUES ('person','person@example.com','Pessoa','hash','user','2026-01-01');
      INSERT INTO road_alerts VALUES ('hazard','person','pothole',-23.5,-46.5,'','active','2026-01-01','2027-01-01',NULL,NULL);
      INSERT INTO road_alert_checks VALUES ('hazard','person',1,'2026-01-01');
    `);
    old.close();
    const upgraded=openDatabase(file);
    try {
      assert.equal((upgraded.prepare('SELECT COUNT(*) AS total FROM road_alert_checks').get() as {total:number}).total,1);
      upgraded.prepare("INSERT INTO road_alerts (id,kind,lat,lng,created_at,expires_at) VALUES ('new','accident',-23.5,-46.6,'2026-01-01','2027-01-01')").run();
      for(const kind of ['roadworks','congestion','heavy_rain','oil_spill'])upgraded.prepare('INSERT INTO road_alerts (id,kind,lat,lng,created_at,expires_at) VALUES (?,?,0,0,?,?)').run(kind,kind,'2026-01-01','2027-01-01');
      assert.equal(upgraded.prepare('PRAGMA foreign_key_check').all().length,0);
    } finally {upgraded.close();}
    const reopened=openDatabase(file);
    try{assert.equal((reopened.prepare('SELECT COUNT(*) AS total FROM road_alerts').get() as any).total,6);
      assert.equal((reopened.prepare('SELECT COUNT(*) AS total FROM road_alert_checks').get() as any).total,1);
      assert.equal(reopened.prepare('PRAGMA foreign_key_check').all().length,0);
    }finally{reopened.close();}
  } finally {rmSync(folder,{recursive:true,force:true});}
});
test('road hazards require signed-in sender and admin approval; public route reveals no contributor', async () => {
  const db = openDatabase(':memory:');
  const server = createApi({db}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as any).port}/api`;
  const call=async (method:string,path:string,body?:unknown,cookie='')=>{
    const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body?JSON.stringify(body):undefined});
    return {status:r.status,data:await r.json() as any,cookie:r.headers.get('set-cookie')?.split(';')[0]||''};
  };
  try{
    const traveler=await call('POST','/auth/register',{email:'traveler-alert@test.example',displayName:'Relator',password:'strong-secret-123'});
    const admin=await call('POST','/auth/register',{email:'admin-alert@test.example',displayName:'Moderador',password:'strong-secret-123'});
    db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.data.user.id);
    const event={kind:'pothole',coords:[-23.5,-46.595],note:'Buraco na direita',accuracyMeters:5,locationTimestamp:Date.now()};
    const anonymous = await call('POST','/road-alerts',event);
    assert.equal(anonymous.status,201,'Relatar uma ocorrência não deve exigir login');
    assert.equal(anonymous.data.status,'pending','Relato anônimo passa por moderação');
    assert.equal((await call('POST','/road-alerts',{...event,accuracyMeters:100})).status,400);
    assert.equal((await call('POST','/road-alerts',{...event,accuracyMeters:100},traveler.cookie)).status,400);
    assert.equal((await call('POST','/road-alerts',{...event,locationTimestamp:Date.now()-70000},traveler.cookie)).status,400);
    const created=await call('POST','/road-alerts',event,traveler.cookie);
    assert.equal(created.status,201);
    assert.equal(created.data.status,'pending');
    const before=await call('POST','/road-alerts/route',{routePath:route});
    assert.deepEqual(before.data.alerts,[]);
    assert.equal((await call('GET','/admin/road-alerts')).status,401);
    assert.equal((await call('GET','/admin/road-alerts',undefined,traveler.cookie)).status,403);
    const queue=await call('GET','/admin/road-alerts',undefined,admin.cookie);
    assert.equal(queue.data.total,2,'Relatos anônimo e identificado passam por moderação');
    assert.equal(queue.data.items.some((item:any)=>item.submittedBy==='Viajante anônimo'),true);
    assert.equal(queue.data.items[0].submittedBy,'Relator');
    assert.equal((await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'approve'},traveler.cookie)).status,403);
    assert.equal((await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'approve'},admin.cookie)).status,200);
    const visible=await call('POST','/road-alerts/route',{routePath:route});
    assert.equal(visible.data.alerts.length,1);
    const longPath=Array.from({length:1000},(_,i)=>[-23.5,-46.6+(i%5)*0.005] as [number,number]);
    const longResult=await call('POST','/road-alerts/route',{routePath:longPath});
    assert.equal(longResult.status,200,'long real routes should load alerts, not fail at 25 points');
    assert.equal(longResult.data.alerts.length,1);
    assert.equal((await call('POST','/road-alerts/route',{routePath:Array.from({length:2501},()=>route[0])})).status,400);
    assert.equal((await call('POST','/road-alerts/route',{routePath:[[0,0],[NaN,0]]})).status,400);
    assert.equal(visible.data.alerts[0].note,event.note);
    assert.equal('submittedBy' in visible.data.alerts[0],false);
    assert.equal('status' in visible.data.alerts[0],false);
    assert.deepEqual((await call('POST','/road-alerts/route',{routePath:[[0,0],[0,0.01]]})).data.alerts,[]);
    assert.equal((await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'reject'},admin.cookie)).status,409);
    const revoked = await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'revoke'},admin.cookie);
    assert.equal(revoked.status,200);
    assert.equal(revoked.data.status,'rejected');
    assert.equal((await call('POST','/road-alerts/route',{routePath:route})).data.alerts.length,0);
    assert.equal((await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'revoke'},admin.cookie)).status,409);
    db.prepare("UPDATE road_alerts SET expires_at=? WHERE id=?").run(new Date(Date.now()-60000).toISOString(),created.data.id);
    assert.equal((await call('POST','/road-alerts/route',{routePath:route})).data.alerts.length,0);
    const mine=await call('GET','/road-alerts/mine',undefined,traveler.cookie);
    assert.equal(mine.data.alerts[0].status,'expired');
    assert.equal((db.prepare("SELECT count(*) AS total FROM moderation_actions WHERE target_type='road_alerts'").get() as any).total,2);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
});
test('stopped vehicle alert expires quickly and rejected reports never appear',async()=>{
  const db=openDatabase(':memory:');
  const server=createApi({db}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${(server.address() as any).port}/api`;
  try {
    const response=await fetch(base+'/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'driver-alert@test.example',displayName:'Motorista',password:'strong-secret-123'})});
    const cookie=response.headers.get('set-cookie')?.split(';')[0]||'';
    const post=await fetch(base+'/road-alerts',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({kind:'broken_vehicle',coords:route[1],locationTimestamp:Date.now(),accuracyMeters:4})});
    assert.equal(post.status,201);
    const {id}=await post.json() as any;
    const row=db.prepare('SELECT expires_at FROM road_alerts WHERE id=?').get(id) as any;
    assert.ok(Date.parse(row.expires_at)-Date.now() <= 2*3600000);
    assert.ok(Date.parse(row.expires_at)-Date.now() >= 2*3600000-10000);
    const alerts=await fetch(base+'/road-alerts/route',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({routePath:route})});
    assert.deepEqual((await alerts.json() as any).alerts,[]);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
});


test('new hazard categories and nearby community checks require three independent reports', async () => {
  const db = openDatabase(':memory:');
  const server = createApi({db}).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const call = async (method: string, path: string, body?: unknown, cookie = '') => {
    const response = await fetch(base + path, {
      method, headers: {'Content-Type':'application/json', Cookie:cookie},
      body: body ? JSON.stringify(body) : undefined
    });
    return {status:response.status, data:await response.json() as any,
      cookie:response.headers.get('set-cookie')?.split(';')[0] || ''};
  };
  try {
    const owner = await call('POST','/auth/register',{email:'alerts-owner@test.example',displayName:'Autor',password:'strong-secret-123'});
    const admin = await call('POST','/auth/register',{email:'alerts-admin@test.example',displayName:'Admin',password:'strong-secret-123'});
    db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.data.user.id);
    const sample = {coords:route[1], accuracyMeters:6, locationTimestamp:Date.now()};
    const ids: string[] = [];
    const kinds=['flooded_road','police_presence','robbery','roadworks','congestion','heavy_rain','oil_spill'];
    for (const kind of kinds) {
      const created = await call('POST','/road-alerts',{...sample,kind},ids.length<3?owner.cookie:'');
      assert.equal(created.status,201);
      ids.push(created.data.id);
      assert.equal((await call('POST',`/admin/road-alerts/${created.data.id}/review`,{action:'approve'},admin.cookie)).status,200);
    }
    assert.deepEqual((await call('POST','/road-alerts/route',{routePath:route})).data.alerts.map((a:any)=>a.kind).sort(),
      [...kinds].sort());
    const voters = [];
    for (let i=0;i<3;i++) {
      voters.push(await call('POST','/auth/register',{email:`alerts-voter-${i}@test.example`,displayName:'Colaborador',password:'strong-secret-123'}));
    }
    const endpoint = `/road-alerts/${ids[0]}/confirm`;
    assert.equal((await call('POST',endpoint,{...sample,present:false})).status,401);
    assert.equal((await call('POST',endpoint,{...sample,present:false},owner.cookie)).status,403);
    assert.equal((await call('POST',endpoint,{...sample,present:false,coords:[0,0]},voters[0].cookie)).status,400);
    assert.equal((await call('POST',endpoint,{...sample,present:false,accuracyMeters:200},voters[0].cookie)).status,400);
    assert.equal((await call('POST',endpoint,{...sample,present:false},voters[0].cookie)).status,200);
    assert.equal((await call('POST',endpoint,{...sample,present:false},voters[0].cookie)).status,409);
    const second = await call('POST',endpoint,{...sample,present:false},voters[1].cookie);
    assert.equal(second.status,200);
    assert.equal(second.data.removed,false);
    const third = await call('POST',endpoint,{...sample,present:false},voters[2].cookie);
    assert.equal(third.status,200);
    assert.equal(third.data.removed,true);
    assert.equal((await call('POST','/road-alerts/route',{routePath:route})).data.alerts.length,kinds.length-1);
    assert.equal((await call('POST',endpoint,{...sample,present:true},admin.cookie)).status,409);
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); db.close(); }
});

test('radar só aparece a 300 m, ou 600 m quando o carro está acima de 80 km/h', () => {
  const radar = { kind: 'speed_camera' as const, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(), note:'', id:'r', lat:-23.5, lng:-46.59 };
  const kmToLng = (km: number) => km / (111.195 * Math.cos(23.5 * Math.PI / 180));
  const at = (km: number): [number, number] => [-23.5, -46.59 - kmToLng(km)];
  const now = Date.now();
  // 1,7 km antes: nada, nem rápido.
  assert.equal(upcomingRoadAlert([radar],route,at(1.7),0,2,now,{speedKmH:110}),null);
  // 450 m antes: só aparece em velocidade.
  assert.equal(upcomingRoadAlert([radar],route,at(0.45),0,2,now,{speedKmH:60}),null);
  assert.equal(upcomingRoadAlert([radar],route,at(0.45),0,2,now),null);
  assert.equal(upcomingRoadAlert([radar],route,at(0.45),0,2,now,{speedKmH:79}),null);
  assert.equal(upcomingRoadAlert([radar],route,at(0.45),0,2,now,{speedKmH:RADAR_ALERT_FAST_SPEED_KMH})?.alert.id,'r');
  // 250 m antes: aparece em qualquer velocidade.
  const near = upcomingRoadAlert([radar],route,at(0.25),0,2,now,{speedKmH:40});
  assert.equal(near?.alert.id,'r');
  assert.ok(Math.abs((near?.distanceKm ?? 0) - 0.25) < 0.02);
  // Já mostrado a 600 m: continua na tela se o motorista frear antes do radar.
  assert.equal(upcomingRoadAlert([radar],route,at(0.45),0,2,now,{speedKmH:50,shownAlertId:'r'})?.alert.id,'r');
  // Radar que ficou para trás não volta.
  assert.equal(upcomingRoadAlert([radar],route,[-23.5,-46.585],0,2,now,{speedKmH:100}),null);
  // Logo depois de passar pelo radar o aviso some (antes ficava 150 m dizendo "logo à frente").
  assert.equal(upcomingRoadAlert([radar],route,at(-0.01),0,2,now,{speedKmH:50,shownAlertId:'r'})?.alert.id,'r');
  assert.equal(upcomingRoadAlert([radar],route,at(-0.05),0,2,now,{speedKmH:50,shownAlertId:'r'}),null);
  assert.equal(upcomingRoadAlert([radar],route,at(-0.14),0,2,now,{speedKmH:50}),null);
  assert.equal(radarAlertDistanceKm(null), 0.3);
  assert.equal(radarAlertDistanceKm(95), 0.6);
});

test('outros alertas continuam avisando a até 3 km', () => {
  const pothole = { kind: 'pothole' as const, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(), note:'', id:'p', lat:-23.5, lng:-46.58 };
  assert.ok((upcomingRoadAlert([pothole],route,[-23.5,-46.599],0,2,Date.now(),{speedKmH:30})?.distanceKm ?? 0) > 1.5);
});
