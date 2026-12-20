import test from 'node:test';
import assert from 'node:assert/strict';
import type {DeviceLocation} from '../src/services/locationService';
import {
  evaluateOffRoute,initialOffRouteState,eligibleAutomaticReroute,eligibleWaypointReroute,
  canAutoReroute,pendingRouteWaypoints,requestWaypointReroute,projectOnRoute,
  offRouteToleranceMeters,offRouteFarToleranceMeters
} from '../src/services/autoReroute';
import {choiceToTrip,type VerifiedRouteChoice} from '../src/services/routeChoices';

// Simulated drive at 1 Hz in a local metric frame (x east, y north) with
// deterministic GPS noise, through the real off-route decision.
type P=[number,number];
const LAT0=-23.55,LON0=-46.63;
const M_LAT=111195,M_LON=M_LAT*Math.cos(LAT0*Math.PI/180);
const ll=(x:number,y:number):P=>[LAT0+y/M_LAT,LON0+x/M_LON];
let seed=11;const rand=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
const noise=(m:number)=>(rand()*2-1)*m;
const T0=1_760_000_000_000;

interface Sample{x:number;y:number;heading:number}
/** Runs the samples (one per second) and returns the second of the first trigger. */
function drive(route:P[],samples:Sample[],opts:{noiseM?:number;accuracy?:number;
  noHeading?:boolean;speed?:number|null}={}):number|null{
  let state=initialOffRouteState();
  for(let s=0;s<samples.length;s++){
    const {x,y,heading}=samples[s];
    const fix:DeviceLocation={coords:ll(x+noise(opts.noiseM??6),y+noise(opts.noiseM??6)),
      accuracyMeters:opts.accuracy??10,speedMetersPerSecond:opts.speed===undefined?8:opts.speed,
      headingDegrees:opts.noHeading?null:(heading+noise(8)+360)%360,timestamp:T0+s*1000};
    const out=evaluateOffRoute(state,fix,route,fix.timestamp);
    state=out.state;
    if(out.trigger)return s;
  }
  return null;
}
// Route: 600 m east along y=0.
const eastRoute:P[]=[ll(0,0),ll(200,0),ll(400,0),ll(600,0)];

test('vira numa rua fora do trajeto: recalcula em poucos segundos',()=>{
  // 8 m/s east, turns north at x=240 (t=30 s) onto a street not on the route.
  const samples:Sample[]=[];
  for(let s=0;s<70;s++){
    const d=s*8;
    samples.push(d<=240?{x:d,y:0,heading:90}:{x:240,y:d-240,heading:0});
  }
  const hit=drive(eastRoute,samples);
  assert.ok(hit!==null,'precisa detectar o desvio');
  const afterTurn=hit!-30;
  assert.ok(afterTurn<=5,`detectou ${afterTurn}s após a curva (máx. 5 s)`);
});

test('sem rumo do GPS ainda recalcula pela distância',()=>{
  let state=initialOffRouteState();let hit:number|null=null;
  for(let s=0;s<70&&hit===null;s++){
    const d=s*8;const [x,y]=d<=240?[d,0]:[240,d-240];
    const fix:DeviceLocation={coords:ll(x,y),accuracyMeters:10,speedMetersPerSecond:8,
      headingDegrees:null,timestamp:T0+s*1000};
    const out=evaluateOffRoute(state,fix,eastRoute,fix.timestamp);state=out.state;
    if(out.trigger)hit=s;
  }
  assert.ok(hit!==null&&hit-30<=5,`detectou ${hit===null?'nunca':hit-30+'s'} após a curva`);
});

test('curva de 90° do próprio trajeto com GPS ruidoso não recalcula',()=>{
  // Route east 300 m then north 300 m; the car follows it, heading turns early.
  const route:P[]=[ll(0,0),ll(300,0),ll(300,300)];
  for(let run=0;run<20;run++){
    const samples:Sample[]=[];
    for(let s=0;s<75;s++){
      const d=s*8;
      // Heading swings to north 15 m before the corner (cutting the curve).
      samples.push(d<=300?{x:d,y:0,heading:d>285?0:90}:{x:300,y:d-300,heading:0});
    }
    assert.equal(drive(route,samples,{noiseM:12,accuracy:15}),null,`execução ${run}`);
  }
});

test('tolerância escala com a precisão do GPS',()=>{
  assert.equal(offRouteToleranceMeters(5),40);
  assert.equal(offRouteToleranceMeters(10),40);
  assert.equal(offRouteToleranceMeters(15),50);
  assert.equal(offRouteToleranceMeters(25),70);
  assert.equal(offRouteToleranceMeters(40),100);
});

test('rua paralela a 50 m (mesmo sentido) recalcula em poucos segundos',()=>{
  // One block over with a precise fix is genuinely off route: the old
  // 75 m corridor never fired here, however long the driver stayed.
  const samples:Sample[]=[];
  for(let s=0;s<60;s++)samples.push({x:s*8,y:50,heading:90});
  const hit=drive(eastRoute,samples,{noiseM:8,accuracy:12});
  assert.ok(hit!==null&&hit<=6,`detectou em ${hit===null?'nunca':hit+'s'} (máx. 6 s)`);
});

test('saída diagonal (45°) da rota recalcula em até 6 s',()=>{
  // Turns north-east at x=240 (t=30 s): course only 45° across the route.
  const samples:Sample[]=[];
  for(let s=0;s<70;s++){
    const d=s*8;
    samples.push(d<=240?{x:d,y:0,heading:90}
      :{x:240+(d-240)*Math.SQRT1_2,y:(d-240)*Math.SQRT1_2,heading:45});
  }
  const hit=drive(eastRoute,samples);
  assert.ok(hit!==null&&hit-30<=6,`detectou ${hit===null?'nunca':hit-30+'s'} após a virada (máx. 6 s)`);
});

test('GPS impreciso (35 m) não usa o atalho por rumo',()=>{
  const samples:Sample[]=[];
  for(let s=0;s<10;s++)samples.push({x:100,y:50+s*2,heading:0});
  assert.equal(drive(eastRoute,samples,{noiseM:0,accuracy:35}),null);
});

test('a 40 km/h, virando numa rua fora do trajeto, recalcula em até 4 s',()=>{
  // 11 m/s, turns north at x=242 (t=22 s); GPS bearing present, noise 5 m.
  for(let run=0;run<20;run++){
    const samples:Sample[]=[];
    for(let s=0;s<50;s++){const d=s*11;samples.push(d<=242?{x:d,y:0,heading:90}:{x:242,y:d-242,heading:0});}
    const hit=drive(eastRoute,samples,{noiseM:5,accuracy:8});
    assert.ok(hit!==null&&hit-22<=4,`execução ${run}: ${hit===null?'nunca':hit-22+'s'} após a curva`);
  }
});

test('curva de 90° do próprio trajeto sem rumo do GPS (só deslocamento) não recalcula',()=>{
  const route:P[]=[ll(0,0),ll(300,0),ll(300,300)];
  for(let run=0;run<30;run++){
    const samples:Sample[]=[];
    for(let s=0;s<75;s++){const d=s*8;samples.push(d<=300?{x:d,y:0,heading:90}:{x:300,y:d-300,heading:0});}
    assert.equal(drive(route,samples,{noiseM:10,accuracy:15,noHeading:true,speed:null}),null,`execução ${run}`);
  }
});

test('parado a 30 m do trajeto com GPS oscilando não recalcula',()=>{
  for(let run=0;run<30;run++){
    const samples:Sample[]=[];
    for(let s=0;s<120;s++)samples.push({x:200,y:30,heading:0});
    assert.equal(drive(eastRoute,samples,{noiseM:8,accuracy:10,noHeading:true,speed:null}),null,`sem velocidade ${run}`);
    assert.equal(drive(eastRoute,samples,{noiseM:8,accuracy:10,speed:0}),null,`velocidade 0 ${run}`);
  }
});

test('pista do outro lado da avenida (30 m, paralela) não dispara recálculo',()=>{
  for(let run=0;run<20;run++){
    const samples:Sample[]=[];
    for(let s=0;s<70;s++)samples.push({x:s*8,y:30,heading:90});
    assert.equal(drive(eastRoute,samples,{noiseM:8,accuracy:10}),null,`com rumo ${run}`);
    assert.equal(drive(eastRoute,samples,{noiseM:8,accuracy:10,noHeading:true,speed:null}),null,`sem rumo ${run}`);
  }
});

test('seguindo o trajeto reto com GPS ruidoso nunca recalcula',()=>{
  for(let run=0;run<30;run++){
    const samples:Sample[]=[];
    for(let s=0;s<70;s++)samples.push({x:s*8,y:0,heading:90});
    assert.equal(drive(eastRoute,samples,{noiseM:12,accuracy:15}),null,`com rumo ${run}`);
    assert.equal(drive(eastRoute,samples,{noiseM:12,accuracy:15,noHeading:true,speed:null}),null,`sem rumo ${run}`);
  }
});

const choice=(extra:Partial<VerifiedRouteChoice>):VerifiedRouteChoice=>({
  id:'c1',kind:'fast',distanceKm:1.2,durationMinutes:4,routePath:[ll(0,0),ll(300,0),ll(600,0)],
  routeSteps:[{coords:ll(0,0),distanceFromStartKm:0,type:'depart'} as never],...extra
} as VerifiedRouteChoice);
const vehicle={id:'v',consumption:{userConfigured:10,referenceAverage:10}} as never;

test('rota turística (padrão da busca) agora pode ser recalculada',()=>{
  const tourist=choiceToTrip(choice({kind:'tourist',scenicStop:{name:'Praça',coords:ll(300,0)}}),
    vehicle,ll(0,0),{name:'Destino',coords:ll(600,0)});
  assert.equal(eligibleAutomaticReroute(tourist),false,'roteiro sem paradas verificáveis');
  assert.equal(eligibleWaypointReroute(tourist),true);
  assert.equal(canAutoReroute(tourist),true);
  const fast=choiceToTrip(choice({}),vehicle,ll(0,0),{name:'Destino',coords:ll(600,0)});
  assert.equal(eligibleAutomaticReroute(fast),true);
  assert.equal(eligibleWaypointReroute(fast),false,'rota rápida continua no caminho original');
});

test('pontos de passagem: mantém o que está à frente e descarta o já passado',()=>{
  const trip=choiceToTrip(choice({kind:'tourist',scenicStop:{name:'Praça',coords:ll(300,0)}}),
    vehicle,ll(0,0),{name:'Destino',coords:ll(600,0)});
  const path=trip.routePath;
  assert.deepEqual(pendingRouteWaypoints(trip,path,100,ll(100,60)),[ll(300,0)]);
  assert.deepEqual(pendingRouteWaypoints(trip,path,400,ll(400,60)),[]);
  assert.deepEqual(pendingRouteWaypoints(trip,path,null,ll(300,40)),[],'chegou perto do ponto');
});

test('projeção em circuito de ida e volta prefere a passagem à frente',()=>{
  const loop:P[]=[ll(0,0),ll(500,0),ll(500,20),ll(0,20)];
  const p=projectOnRoute(ll(250,8),loop,600)!;
  assert.ok(p.alongMeters>520,`along=${p.alongMeters}`);
  assert.ok(projectOnRoute(ll(250,8),loop,0)!.alongMeters<500);
});

test('recálculo da rota turística pede /routes/adjust pela posição atual e pela praça',async()=>{
  const trip=choiceToTrip(choice({kind:'tourist',scenicStop:{name:'Praça',coords:ll(300,0)}}),
    vehicle,ll(0,0),{name:'Destino',coords:ll(600,0)});
  const origin=ll(150,80);
  const calls:{url:string;body:any}[]=[];
  const original=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    const body=JSON.parse(String(init?.body));calls.push({url:String(input),body});
    return new Response(JSON.stringify({
      routePath:[origin,ll(150,0),ll(300,0),ll(600,0)],
      routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart'}],
      distanceKm:.7,drivingMinutes:3,routingSource:'OSRM',stale:false
    }),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const next=await requestWaypointReroute(trip,origin,[ll(300,0)],4.2);
    assert.match(calls[0].url,/\/routes\/adjust$/);
    assert.deepEqual(calls[0].body.waypoints,[origin,ll(300,0),ll(600,0)]);
    assert.deepEqual(next.remainingWaypoints,[ll(300,0)]);
    assert.equal(next.trackedAtKm,4.2);
    // A route that skips the scenic point is rejected (original kept).
    globalThis.fetch=async()=>new Response(JSON.stringify({
      routePath:[origin,ll(150,400),ll(600,0)],
      routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart'}],
      distanceKm:.9,drivingMinutes:3,routingSource:'OSRM'
    }),{status:200,headers:{'Content-Type':'application/json'}});
    await assert.rejects(requestWaypointReroute(trip,origin,[ll(300,0)],4.2));
  }finally{globalThis.fetch=original;}
});

test('outra pista da avenida a 65 m com GPS de prédio (precisão 20 m) não recalcula',()=>{
  // Driving the other carriageway / GPS reflected between buildings: 65 m
  // off the line for a whole minute, but the fix is not precise enough.
  const samples:Sample[]=[];
  for(let s=0;s<60;s++)samples.push({x:s*8,y:65,heading:90});
  assert.equal(drive(eastRoute,samples,{noiseM:10,accuracy:20}),null);
});

test('reflexo curto de GPS a 50 m (3 s) não recalcula',()=>{
  // Precise-looking fixes jump 50 m sideways for three seconds, then return.
  const samples:Sample[]=[];
  for(let s=0;s<40;s++)samples.push({x:s*8,y:s>=10&&s<13?50:0,heading:90});
  assert.equal(drive(eastRoute,samples,{noiseM:3,accuracy:8}),null);
});

test('faixa longe (75 m+) continua confirmando em 2 s',()=>{
  assert.equal(offRouteFarToleranceMeters(10),75);
  assert.equal(offRouteFarToleranceMeters(40),120);
  const samples:Sample[]=[];
  for(let s=0;s<20;s++)samples.push({x:s*8,y:90,heading:90});
  const hit=drive(eastRoute,samples,{noiseM:4,accuracy:20});
  assert.ok(hit!==null&&hit<=3,`detectou em ${hit}`);
});

test('contramão no próprio trajeto recalcula em poucos segundos',()=>{
  // Route east; the car is on it but driving west (U-turn / sentido oposto).
  const samples:Sample[]=[];
  for(let s=0;s<40;s++){
    const d=s*8;
    samples.push(d<=200?{x:d,y:0,heading:90}:{x:400-d,y:0,heading:270});
  }
  // Turns around at t=25 s (x=200).
  const hit=drive(eastRoute,samples,{noiseM:4});
  assert.ok(hit!==null,'precisa detectar a contramão');
  assert.ok(hit!-25<=4,`detectou ${hit!-25}s após virar (máx. 4 s)`);
});
test('contramão sem rumo do GPS (só deslocamento) também recalcula',()=>{
  let state=initialOffRouteState();let hit:number|null=null;
  for(let s=0;s<40&&hit===null;s++){
    const d=s*8;const x=d<=200?d:400-d;
    const fix:DeviceLocation={coords:ll(x,0),accuracyMeters:8,speedMetersPerSecond:8,
      headingDegrees:null,timestamp:T0+s*1000};
    const out=evaluateOffRoute(state,fix,eastRoute,fix.timestamp);state=out.state;
    if(out.trigger)hit=s;
  }
  assert.ok(hit!==null&&hit-25<=5,`detectou ${hit===null?'nunca':hit-25+'s'} após virar`);
});
test('rota de ida e volta pela mesma rua: a volta não é contramão',()=>{
  const route:P[]=[ll(0,0),ll(300,0),ll(0,1)];
  for(let run=0;run<10;run++){
    const samples:Sample[]=[];
    for(let s=0;s<70;s++){
      const d=s*8;
      samples.push(d<=300?{x:d,y:0,heading:90}:{x:600-d,y:0,heading:270});
    }
    assert.equal(drive(route,samples,{noiseM:4}),null,`execução ${run}`);
  }
});
test('manobra devagar (ré, estacionando) não conta como contramão',()=>{
  const samples:Sample[]=[];
  for(let s=0;s<30;s++)samples.push({x:200-s*1.5,y:0,heading:270});
  assert.equal(drive(eastRoute,samples,{noiseM:2,speed:1.5}),null);
});
test('GPS virando o rumo por um instante no trajeto não recalcula',()=>{
  // Heading flips 180° for one second only (reflection), car keeps going east.
  const samples:Sample[]=[];
  for(let s=0;s<60;s++)samples.push({x:s*8,y:0,heading:s%15===7?270:90});
  for(let run=0;run<10;run++)assert.equal(drive(eastRoute,samples,{noiseM:5}),null,`execução ${run}`);
});
