import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../server/app';
import { openDatabase } from '../server/db';
import { osrmExclude, parseRouteAvoid } from '../server/maps';
import { classifySpeed } from '../src/services/roadSpeedLimit';
import { shouldSoundSpeedAlert, SPEED_ALERT_REPEAT_MS } from '../src/services/speedAlertSound';
import { parseDrivingPreferences, routeAvoidRequest, DEFAULT_DRIVING_PREFERENCES } from '../src/services/drivingPreferences';

type P=[number,number];
const main:P[]=[[-23.54,-46.63],[-23.54,-46.62]];
const geo=(path:P[])=>path.map(([lat,lon])=>[lon,lat]);
const osrm=(url:string)=>{
  const legs=(url.split('/driving/')[1]?.split('?')[0].split(';').length||2)-1;
  return Response.json({code:'Ok',routes:[{distance:1000,duration:120,
    legs:Array.from({length:legs},()=>({distance:1000/legs,duration:120/legs,steps:[]})),geometry:{type:'LineString',coordinates:geo(main)}}]});
};

test('preferências de rota viram o exclude do OSRM e ignoram valores inválidos',()=>{
  assert.equal(osrmExclude({tolls:true,motorways:true}),'&exclude=toll,motorway');
  assert.equal(osrmExclude({tolls:true}),'&exclude=toll');
  assert.equal(osrmExclude({}),'');
  assert.deepEqual(parseRouteAvoid({tolls:'yes',motorways:true,x:1}),{tolls:false,motorways:true});
  assert.deepEqual(parseRouteAvoid('toll'),{});
});

test('preferências do motorista têm padrões seguros e só enviam avoid quando algo é evitado',()=>{
  assert.deepEqual(parseDrivingPreferences(null),DEFAULT_DRIVING_PREFERENCES);
  assert.deepEqual(parseDrivingPreferences({speedToleranceKmh:7,voiceRate:'turbo',speedAlertSound:false}),
    {...DEFAULT_DRIVING_PREFERENCES,speedAlertSound:false});
  assert.equal(routeAvoidRequest(DEFAULT_DRIVING_PREFERENCES),undefined);
  assert.deepEqual(routeAvoidRequest({...DEFAULT_DRIVING_PREFERENCES,avoidTolls:true}),{tolls:true,motorways:false});
});

test('tolerância de velocidade e repetição do bipe',()=>{
  assert.equal(classifySpeed(64,60),'excess');
  assert.equal(classifySpeed(64,60,5),'attention');
  assert.equal(classifySpeed(71,60,10),'excess');
  assert.equal(shouldSoundSpeedAlert(false,null,0),false);
  assert.equal(shouldSoundSpeedAlert(true,null,0),true);
  assert.equal(shouldSoundSpeedAlert(true,1000,1000+SPEED_ALERT_REPEAT_MS-1),false);
  assert.equal(shouldSoundSpeedAlert(true,1000,1000+SPEED_ALERT_REPEAT_MS),true);
});

test('rotas evitam pedágio/rodovia e voltam à rota normal quando o roteador não consegue',async()=>{
  const urls:string[]=[];let rejectExclude=false;
  const mapFetch=(async(url:string)=>{
    const u=String(url);urls.push(u);
    if(u.includes('exclude=')&&rejectExclude)return Response.json({code:'InvalidValue',message:'Exclude flag combination is not supported.'},{status:400});
    return osrm(u);
  }) as unknown as typeof fetch;
  const server=createApi({db:openDatabase(':memory:'),migrateLocalPhotos:false,mapFetch}).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const post=async(path:string,body:object)=>{
    const response=await fetch(`http://127.0.0.1:${address.port}/api${path}`,{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as any};
  };
  const previous=process.env.TOMTOM_TRAFFIC_API_KEY;delete process.env.TOMTOM_TRAFFIC_API_KEY;
  try{
    const plain=await post('/routes/alternatives',{originCoords:main[0],destinationCoords:main[1]});
    assert.equal(plain.status,200);
    assert.equal(plain.body.avoidApplied,undefined,'sem preferência, nada muda na resposta');
    assert.doesNotMatch(urls.at(-1)!,/exclude=/);

    const avoided=await post('/routes/alternatives',{originCoords:main[0],destinationCoords:main[1],avoid:{tolls:true,motorways:true}});
    assert.equal(avoided.body.avoidApplied,true);
    assert.match(urls.at(-1)!,/&exclude=toll,motorway$/);

    rejectExclude=true;urls.length=0;
    const fallback=await post('/routes/alternatives',{originCoords:main[0],destinationCoords:main[1],avoid:{tolls:true}});
    assert.equal(fallback.status,200);
    assert.equal(fallback.body.avoidApplied,false,'avisa que mostrou a rota normal');
    assert.equal(fallback.body.options.length,1);
    // Com o OSRM reserva, o exclude é tentado nos dois provedores antes de voltar à rota normal.
    assert.deepEqual(urls.map(u=>/exclude=toll/.test(u)),[true,true,false]);

    rejectExclude=false;urls.length=0;
    const adjust=await post('/routes/adjust',{waypoints:[main[0],[-23.541,-46.625],main[1]],avoid:{tolls:true}});
    assert.equal(adjust.status,200,JSON.stringify(adjust.body)+urls.join(' '));
    assert.ok(urls.some(u=>u.includes('/route/v1/driving/')&&u.includes('exclude=toll')),'recálculo/ajuste respeita a preferência');
  }finally{
    server.close();
    if(previous!==undefined)process.env.TOMTOM_TRAFFIC_API_KEY=previous;
  }
});
