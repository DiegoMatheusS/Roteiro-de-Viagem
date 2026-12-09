import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../server/db';
import {createApi} from '../server/app';
import {activeConvoyAlert,createConvoyAlertTracker,CONVOY_ALERT_KINDS,CONVOY_ALERT_TYPES,CONVOY_ALERT_TTL_MS} from '../src/services/convoyAlerts';

const path:[number,number][]=[[0,0],[0,0.01],[0.01,0.01]];
async function setup(){
  const db=openDatabase(':memory:');
  const server=createApi({db,mapFetch:(async()=>{throw Error('sem rede');}) as typeof fetch}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const call=async(path:string,body?:unknown,cookie='',method=body===undefined?'GET':'POST')=>{
    const response=await fetch(`http://127.0.0.1:${(server.address() as any).port}/api${path}`,{
      method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json() as any,cookie:response.headers.get('set-cookie')?.split(';')[0]||''};
  };
  const register=async(email:string,displayName:string)=>{
    const r=await call('/auth/register',{email,displayName,password:'test-password-long'});assert.equal(r.status,201);return {id:r.data.user.id as string,cookie:r.cookie};
  };
  return {db,call,register,close:async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}};
}

test('every alert kind has label, color and icon; includes fuel, pause and accident',()=>{
  assert.deepEqual(CONVOY_ALERT_TYPES.map(t=>t.id),[...CONVOY_ALERT_KINDS]);
  for(const kind of ['fuel','pause','accident','vehicle'])assert.ok(CONVOY_ALERT_KINDS.includes(kind as any),kind);
  for(const t of CONVOY_ALERT_TYPES){assert.ok(t.label&&t.verb&&t.icon.length);assert.match(t.color,/^#[0-9a-f]{6}$/);}
});

test('alerts expire and unknown kinds are ignored',()=>{
  const now=Date.parse('2026-12-09T12:00:00.000Z');
  assert.equal(activeConvoyAlert({alert:'fuel',alertAt:'2026-12-09T11:59:00.000Z'},now),'fuel');
  assert.equal(activeConvoyAlert({alert:'fuel',alertAt:new Date(now-CONVOY_ALERT_TTL_MS-1).toISOString()},now),null);
  assert.equal(activeConvoyAlert({alert:'boom',alertAt:'2026-12-09T11:59:00.000Z'},now),null);
  assert.equal(activeConvoyAlert({},now),null);
});

test('tracker notifies new alerts from others once, never the viewer nor old alerts on first sight',()=>{
  const track=createConvoyAlertTracker(),now=Date.parse('2026-12-09T12:00:00.000Z');
  const people=[
    {id:'me',name:'Diego Teste',alert:'fuel',alertAt:'2026-12-09T11:59:50.000Z'},
    {id:'ana',name:'Ana Souza',alert:'pause',alertAt:'2026-12-09T11:59:30.000Z'},
    {id:'bia',name:'Bia',alert:'vehicle',alertAt:'2026-12-09T11:30:00.000Z'}
  ];
  const first=track('c1','me',people,now);
  assert.deepEqual(first.map(e=>[e.participantId,e.kind,e.name]),[['ana','pause','Ana']]);
  assert.deepEqual(track('c1','me',people,now+5000),[]);
  const changed=track('c1','me',[...people.slice(0,2),{id:'bia',name:'Bia',alert:'accident',alertAt:'2026-12-09T12:00:10.000Z'}],now+15000);
  assert.deepEqual(changed.map(e=>[e.participantId,e.kind]),[['bia','accident']]);
});

test('convoy members set, see and clear personal alerts; invalid kinds are rejected',async()=>{
  const api=await setup();
  try{
    const owner=await api.register('alert-owner@test.example','Organizador'),rider=await api.register('alert-rider@test.example','Motociclista');
    const created=await api.call('/convoys',{trip:{id:'t1',title:'Teste',originName:'A',destinationName:'B',routePath:path},organizerUser:{id:owner.id,name:'Organizador',vehicleType:'car'},meetingPoints:[]},owner.cookie);
    assert.equal(created.status,201);const id=created.data.id;
    assert.equal(created.data.viewerId,owner.id);
    assert.equal((await api.call('/convoys/join',{code:created.data.code,vehicleType:'motorcycle'},rider.cookie)).status,200);
    const set=await api.call(`/convoys/${id}/alert`,{alert:'fuel'},rider.cookie,'PUT');
    assert.equal(set.status,200);
    const seen=await api.call(`/convoys/${id}`,undefined,owner.cookie);
    const person=seen.data.participants.find((p:any)=>p.id===rider.id);
    assert.equal(person.alert,'fuel');assert.ok(Date.now()-Date.parse(person.alertAt)<5000);
    assert.equal(seen.data.participants.find((p:any)=>p.id===owner.id).alert,undefined);
    assert.ok(seen.data.revision>created.data.revision,'other devices pick up the change');
    assert.equal((await api.call(`/convoys/${id}/alert`,{alert:'<script>'},rider.cookie,'PUT')).status,400);
    const cleared=await api.call(`/convoys/${id}/alert`,{alert:null},rider.cookie,'PUT');
    assert.equal(cleared.data.participants.find((p:any)=>p.id===rider.id).alert,undefined);
    // Alertas esquecidos expiram no servidor.
    await api.call(`/convoys/${id}/alert`,{alert:'pause'},rider.cookie,'PUT');
    api.db.prepare('UPDATE convoy_members SET alert_at=? WHERE user_id=?').run(new Date(Date.now()-CONVOY_ALERT_TTL_MS-1000).toISOString(),rider.id);
    assert.equal((await api.call(`/convoys/${id}`,undefined,owner.cookie)).data.participants.find((p:any)=>p.id===rider.id).alert,undefined);
    const outsider=await api.register('alert-out@test.example','Fora');
    assert.equal((await api.call(`/convoys/${id}/alert`,{alert:'fuel'},outsider.cookie,'PUT')).status,404);
  }finally{await api.close();}
});
