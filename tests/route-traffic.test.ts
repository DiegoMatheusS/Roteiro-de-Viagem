import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../server/app';
import { openDatabase } from '../server/db';
import { liveTrafficSeconds } from '../server/routeTraffic';

type P=[number,number];
// Short distances (< 1.5 km) so no scenic option is added.
const main:P[]=[[-23.54,-46.63],[-23.54,-46.62]];
const side:P[]=[main[0],[-23.544,-46.63],[-23.544,-46.62],main[1]];
const geo=(path:P[])=>path.map(([lat,lon])=>[lon,lat]);

test('sem chave de trânsito não consulta o provedor',async()=>{
  let calls=0;
  assert.equal(await liveTrafficSeconds([main],async()=>{calls++;return Response.json({});},''),null);
  assert.equal(calls,0);
});

test('tempo com trânsito reconstrói o próprio trajeto e exige todos os tempos',async()=>{
  const bodies:any[]=[];const urls:string[]=[];
  const fetcher=(async(url:string,init:RequestInit)=>{
    urls.push(String(url));bodies.push(JSON.parse(String(init.body)));
    return Response.json({routes:[{summary:{travelTimeInSeconds:bodies.length*100}}]});
  }) as unknown as typeof fetch;
  assert.deepEqual(await liveTrafficSeconds([main,side],fetcher,'k'),[100,200]);
  assert.match(urls[0],/^https:\/\/api\.tomtom\.com\/routing\/1\/calculateRoute\/-23\.540000,-46\.630000:-23\.540000,-46\.620000\/json\?/);
  assert.match(urls[0],/traffic=true/);
  assert.equal(bodies[1].supportingPoints.length,side.length);
  const partial=(async(url:string)=>String(url).includes('-46.620000')&&urls.length++%2?
    new Response('x',{status:500}):Response.json({routes:[{summary:{travelTimeInSeconds:60}}]})) as unknown as typeof fetch;
  urls.length=0;
  assert.equal(await liveTrafficSeconds([main,side],partial,'k'),null,'sem todos os tempos, não compara');
});

test('rota rápida usa o trânsito quando disponível e volta ao tempo normal sem ele',async()=>{
  let trafficUp=true;
  const mapFetch=(async(url:string)=>{
    const u=String(url);
    if(u.startsWith('https://api.tomtom.com/')){
      if(!trafficUp)return new Response('down',{status:503});
      // The main avenue is jammed: 15 min; the side street: 6 min.
      const isSide=u.includes('calculateRoute')&&tomtomCall++%2===1;
      return Response.json({routes:[{summary:{travelTimeInSeconds:isSide?360:900}}]});
    }
    return Response.json({code:'Ok',routes:[main,side].map((path,i)=>({
      distance:1000+i*400,duration:120+i*60,legs:[{distance:1000+i*400,duration:120+i*60,steps:[]}],
      geometry:{type:'LineString',coordinates:geo(path)}}))});
  }) as unknown as typeof fetch;
  let tomtomCall=0;
  const previous=process.env.TOMTOM_TRAFFIC_API_KEY;
  process.env.TOMTOM_TRAFFIC_API_KEY='test-key';
  const server=createApi({db:openDatabase(':memory:'),migrateLocalPhotos:false,mapFetch}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const call=async()=>(await fetch(`http://127.0.0.1:${address.port}/api/routes/alternatives`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({originCoords:main[0],destinationCoords:main[1]})})).json();
  try{
    const live=await call();
    assert.equal(live.trafficDataAvailable,true);
    const byKind=(body:any,kind:string)=>body.options.find((o:any)=>o.kind===kind);
    assert.deepEqual([byKind(live,'fast').durationMinutes,byKind(live,'fast').trafficStatus],[6,'live']);
    assert.deepEqual(byKind(live,'fast').routePath,side,'a rua com menos trânsito vira a rota rápida');
    assert.deepEqual([byKind(live,'alternative').durationMinutes,byKind(live,'alternative').trafficDelayMinutes],[15,13]);
    trafficUp=false;
    const plain=await call();
    assert.equal(plain.trafficDataAvailable,false);
    assert.deepEqual([byKind(plain,'fast').durationMinutes,byKind(plain,'fast').trafficStatus],[2,'unavailable']);
    assert.deepEqual(byKind(plain,'fast').routePath,main,'sem trânsito: rota mais rápida normal (km e minutos)');
  }finally{
    server.close();
    if(previous===undefined)delete process.env.TOMTOM_TRAFFIC_API_KEY;else process.env.TOMTOM_TRAFFIC_API_KEY=previous;
  }
});
