import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type {TripPlan} from '../src/types';
import type {DeviceLocation} from '../src/services/locationService';
import {
  initialOffRouteState,evaluateOffRoute,distanceToRouteMeters,isGpsOutsideRouteCorridor,
  verifiedReroute,eligibleDirectReroute,eligibleAutomaticReroute,
  orderedRerouteStops,remainingRerouteStops,confirmStopArrival,initialStopArrivalState,
  requestAutomaticReroute,requestWaypointReroute,isServerFailureWorthOsrmDirect,
  REROUTE_COOLDOWN_MS,
  canEditStopsWhileStationary,canConfirmStopManually,
  routeNeedsRefreshAfterStop,isReliableStopRefreshFix,canApplyRerouteFromLatestGps
} from '../src/services/autoReroute';

type Point=[number,number];
const path:Point[]=[[-23.5,-46.5],[-23.5,-46.49]];
const now=1_740_000_000_000;
const fix=(age:number,coords:Point,extras:Partial<DeviceLocation>={}):DeviceLocation=>({
  coords,timestamp:now+age,accuracyMeters:9,speedMetersPerSecond:8,headingDegrees:85,...extras
});
const direct={
  id:'trip-test',routingSource:'OSRM',routePath:path,originCoords:path[0],
  destinationCoords:path[1],stops:[],waypointOrder:[...path],
  navigationReroute:undefined
} as unknown as TripPlan;
test('resposta tardia de rota exige GPS ainda recente, preciso e próximo da origem',()=>{
 const origin:Point=[-23.5,-46.5];
 assert.equal(canApplyRerouteFromLatestGps(fix(0,origin),origin,now),true);
 assert.equal(canApplyRerouteFromLatestGps(null,origin,now),false);
 assert.equal(canApplyRerouteFromLatestGps(fix(0,origin),origin,now+7000),false,
   'O sinal vencido durante a espera de rede não deve substituir a rota');
 assert.equal(canApplyRerouteFromLatestGps(fix(0,origin,{accuracyMeters:65}),origin,now),false);
 assert.equal(canApplyRerouteFromLatestGps(fix(0,[-23.495,-46.5]),origin,now),false,
   'Não instalar resposta quando o motorista se afastou da origem');
 assert.equal(canApplyRerouteFromLatestGps(fix(0,[NaN,-46.5]),origin,now),false);
 assert.equal(canApplyRerouteFromLatestGps(fix(0,origin),[NaN,-46.5],now),false);
});

test('projeção usa segmentos, não vértices isolados de uma rota longa',()=>{
  const midpoint:Point=[-23.5,-46.495];
  assert.ok(distanceToRouteMeters(midpoint,path)<1);
  assert.ok(distanceToRouteMeters([-23.498,-46.495],path)>200);
  assert.equal(distanceToRouteMeters(midpoint,[]),Infinity);
  assert.equal(distanceToRouteMeters([NaN,0],path),Infinity);
});
test('recalcula somente após 3 posições boas longe da rua',()=>{
  let state=initialOffRouteState();
  const samples=[
    fix(0,[-23.4985,-46.4995]),
    fix(3200,[-23.4985,-46.4993]),
    fix(6500,[-23.4985,-46.4991])
  ];
  const hits=[];
  for(const sample of samples){
    const action=evaluateOffRoute(state,sample,path,sample.timestamp);
    state=action.state;hits.push(action.trigger);
  }
  assert.deepEqual(hits,[false,false,true]);
  assert.equal(state.lastAttemptAt,samples[2].timestamp);
  assert.equal(state.outsideCount,0);
  const next=evaluateOffRoute(state,fix(10500,[-23.4985,-46.4988]),path,now+10500);
  assert.equal(next.trigger,false,'Sem bombardeamento de solicitações após um recálculo');
});
test('sem rede não reenvia antes de 8 s e permite nova tentativa após confirmação',()=>{
 let state=initialOffRouteState();
 const positions=[0,3500,7000,10500,14000,18000,64000,67500,71000,74500].map(
   (ms,i)=>fix(ms,[-23.4984,-46.4995+i*0.00026]));
 const hits:number[]=[];
 for(const gps of positions){
   const out=evaluateOffRoute(state,gps,path,gps.timestamp);
   state=out.state;
   if(out.trigger)hits.push(gps.timestamp);
 }
 assert.equal(REROUTE_COOLDOWN_MS,8000);
 assert.equal(hits.length,3);
 for(let i=1;i<hits.length;i++)assert.ok(hits[i]-hits[i-1]>=REROUTE_COOLDOWN_MS);
});
test('um ruído, sinal velho, salto GPS e retorno ao traçado nunca iniciam outra rota',()=>{
 const run=(samples:DeviceLocation[])=>{
  let state=initialOffRouteState(),hits=0;
  for(const sample of samples){const decision=evaluateOffRoute(state,sample,path,sample.timestamp);
    state=decision.state;if(decision.trigger)hits++;}
  return hits;
 };
 assert.equal(run([
  fix(0,[-23.4985,-46.4998]),
  fix(4000,[-23.4985,-46.4996],{accuracyMeters:70}),
  fix(8000,[-23.4985,-46.4991]),
  fix(12000,[-23.5,-46.4988])
 ]),0);
 let state=initialOffRouteState();
 state=evaluateOffRoute(state,fix(0,[-23.4985,-46.4999]),path,now).state;
 const stale=evaluateOffRoute(state,fix(1000,[-23.4985,-46.4996]),path,now+9000);
 assert.equal(stale.trigger,false);
 assert.equal(stale.state.outsideCount,0);
 const jump=evaluateOffRoute(state,fix(1000,[-23.48,-46.49]),path,now+1000);
 assert.equal(jump.trigger,false);
 assert.equal(jump.state.outsideCount,0);
 assert.equal(run([
  fix(0,[-23.4985,-46.4999],{speedMetersPerSecond:0}),
  fix(3500,[-23.4985,-46.4998],{speedMetersPerSecond:0}),
  fix(7000,[-23.4985,-46.4996],{speedMetersPerSecond:0})
 ]),0);
});
test('roteiro com paradas ou ajuste manual não pode pular pontos obrigatórios',()=>{
 assert.equal(eligibleDirectReroute(direct),true);
 assert.equal(eligibleDirectReroute({...direct,isCircular:true}),false);
 assert.equal(eligibleDirectReroute({...direct,waypointOrder:[path[0],[-23.51,-46.51],path[1]]}),false);
 assert.equal(eligibleDirectReroute({...direct,stops:[{id:'stop'}] as TripPlan['stops']}),false);
 assert.equal(eligibleDirectReroute({...direct,editedWaypoint:[-23.505,-46.495]}),false);
 assert.equal(eligibleDirectReroute({...direct,routingSource:undefined}),false);
});
test('somente OSRM verdadeiro substitui a rota sem zerar hodômetro acumulado',()=>{
 const origin:Point=[-23.4985,-46.4995];
 const route:[Point,Point,Point]=[origin,[-23.4985,-46.495],path[1]];
 const candidate={routePath:route,routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart',name:''}],
   distanceKm:2.12,drivingMinutes:6,durationMinutes:6,stale:false};
 const next=verifiedReroute(candidate,origin,path[1],31.5,new Date('2026-10-21T12:00:00Z'));
 assert.equal(next.trackedAtKm,31.5);
 assert.equal(next.distanceKm,2.12);
 assert.equal(next.updatedAt,'2026-10-21T12:00:00.000Z');
 assert.throws(()=>verifiedReroute({...candidate,stale:true},origin,path[1],31.5));
 assert.throws(()=>verifiedReroute({...candidate,routePath:[origin,[0,0],path[1]]},origin,path[1],31.5));
 assert.throws(()=>verifiedReroute({...candidate,routePath:[[0,0],path[1]]},origin,path[1],31.5));
 assert.throws(()=>verifiedReroute({...candidate,routePath:[origin,[0,0]]},origin,path[1],31.5));
 assert.throws(()=>verifiedReroute({...candidate,routeSteps:[]},origin,path[1],31.5));
});
test('navegação mantém rota restante e progresso relativo, não reseta distância acumulada',()=>{
 const read=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const hud=read('src/components/ActiveTripModal.tsx');
 const app=read('src/App.tsx');
 const hook=read('src/hooks/useAutoReroute.ts');
 const service=read('src/services/autoReroute.ts');
 assert.match(hud,/const navigationPath=rerouted\?\.routePath\|\|trip\.routePath/);
 assert.match(hud,/distanceTraveledKm-rerouted\.trackedAtKm/);
 assert.match(hud,/travelledDistanceKm=\{routeTravelledKm\} totalRouteKm=\{routeDistanceKm\}/);
 assert.match(hud,/nextNavigationGuidance\(navigationPath,navigationSteps/);
 assert.match(app,/storageService\.setActiveTrip\(updated\)/);
 assert.match(app,/onNavigationReroute=\{handleNavigationReroute\}/);
 assert.match(hook,/inflight\.current\?\.abort\(\)/);
 assert.match(hook,/if\s*\(!canApplyRerouteFromLatestGps\(live,\s*next\.originCoords,\s*Date\.now\(\),\s*next\.routePath\)/);
 assert.match(service,/roundTrip:false/);
 assert.match(service,/\x27\/routes\/itinerary\x27/);
 // Plano B: OSRM direto só como fallback quando o servidor próprio falha.
 assert.match(service,/isServerFailureWorthOsrmDirect/);
});

test('mapa não anuncia conversões antigas quando o GPS confiável sai do corredor',()=>{
 assert.equal(isGpsOutsideRouteCorridor(fix(0,[-23.5,-46.495]),path,now),false);
 assert.equal(isGpsOutsideRouteCorridor(fix(0,[-23.4985,-46.495]),path,now),true);
 assert.equal(isGpsOutsideRouteCorridor(fix(0,[-23.4985,-46.495],{accuracyMeters:80}),path,now),false);
 assert.equal(isGpsOutsideRouteCorridor(fix(0,[-23.4985,-46.495]),path,now+9000),false);
 const hud=readFileSync(new URL('../src/components/ActiveTripModal.tsx',import.meta.url),'utf8');
 // Route scans are memoized on the GPS fix and route; the rule they enforce is unchanged.
 assert.match(hud,/const outsideCorridor=useMemo\(\s*\(\)=>isOpen&&!!gpsFix&&isGpsOutsideRouteCorridor\(gpsFix,navigationPath\)/);
 assert.match(hud,/const nextTurn=useMemo\(\(\)=>\(!isOpen\|\|outsideCorridor\|\|recalculating\|\|refreshingStopRoute\|\|usingLocalRoadGraph\|\|blockedByClosure\)\?null:\s*nextNavigationGuidance/);
 assert.match(hud,/recalculating\?'Recalculando\.\.\.':outsideCorridor\?'Fora da rota':refreshingStopRoute\?'Parada atendida':'Na rota'/);
});

const planStops=[
 {id:'stop-a',location:{id:'catalog-a',name:'Posto A',coords:[-23.5,-46.498] as Point},stayMinutes:5},
 {id:'stop-b',location:{id:'catalog-b',name:'Parque B',coords:[-23.5,-46.494] as Point},stayMinutes:10}
];
const plan={...direct,
  manualStops:planStops,
  acceptedSuggestions:[],
  stops:planStops.map(stop=>({
    id:stop.id,name:stop.location.name,category:'posto' as const,
    lat:stop.location.coords[0],lng:stop.location.coords[1],
    description:'',recommendedMinutes:stop.stayMinutes
  })),
  waypointOrder:[path[0],planStops[0].location.coords,planStops[1].location.coords,path[1]],
  navigationVisitedStopIds:[]
};
test('viagem com paradas cadastradas passa a recalcular, sem descartar ou trocar a ordem',()=>{
 assert.equal(eligibleDirectReroute(plan),false);
 assert.equal(eligibleAutomaticReroute(plan),true);
 assert.deepEqual(orderedRerouteStops(plan)?.map(stop=>stop.id),['stop-a','stop-b']);
 assert.deepEqual(remainingRerouteStops(plan)?.map(stop=>stop.id),['stop-a','stop-b']);
 assert.deepEqual(remainingRerouteStops({...plan,navigationVisitedStopIds:['stop-a']})?.map(stop=>stop.id),['stop-b']);
 assert.equal(eligibleAutomaticReroute({...plan,isCircular:true}),false);
 assert.equal(eligibleAutomaticReroute({...plan,editedWaypoint:[-23.51,-46.51]}),false);
 assert.equal(eligibleAutomaticReroute({...plan,stops:plan.stops.slice(1)}),false);
 assert.equal(eligibleAutomaticReroute({...plan,manualStops:[{...planStops[0],location:{name:'Sem ID'}}]}),false);
 assert.equal(eligibleAutomaticReroute({...plan,waypointOrder:[path[0],path[1]]}),false);
 assert.equal(eligibleAutomaticReroute({...plan,stops:[{id:'unverified'}] as TripPlan['stops']}),false);
});
test('duas sugestões entre paradas preservam a ordem do itinerário',()=>{
 const suggestion={
  id:'suggest-a',location:{id:'catalog-c',name:'Mirante',coords:[-23.5,-46.496] as Point},
  stayMinutes:3,afterIndex:0
 };
 const withSuggestion={...plan,acceptedSuggestions:[suggestion],
   stops:[plan.stops[0],{...plan.stops[0],id:'suggest-a',name:'Mirante'},plan.stops[1]],
   waypointOrder:[path[0],planStops[0].location.coords,suggestion.location.coords,
    planStops[1].location.coords,path[1]]};
 assert.deepEqual(orderedRerouteStops(withSuggestion)?.map(s=>s.id),
  ['stop-a','suggest-a','stop-b']);
 assert.equal(eligibleAutomaticReroute(withSuggestion),true);
 assert.equal(orderedRerouteStops({...withSuggestion,acceptedSuggestions:[{...suggestion,afterIndex:8}]}),null);
});
test('chegada à próxima parada requer 3 leituras GPS, 4 s e boa precisão',()=>{
 let progress=initialStopArrivalState();
 let visited:string|null=null;
 for(const time of [0,2100,4500]){
  const result=confirmStopArrival(progress,plan,
    fix(time,planStops[0].location.coords,{accuracyMeters:7,speedMetersPerSecond:0}),now+time);
  progress=result.state;visited=result.visitedId;
 }
 assert.equal(visited,'stop-a');
 const after={...plan,navigationVisitedStopIds:['stop-a']};
 const next=confirmStopArrival(progress,after,
   fix(8500,planStops[1].location.coords,{speedMetersPerSecond:0}),now+8500);
 assert.equal(next.visitedId,null);
 assert.equal(next.state.candidateId,'stop-b');
 const poor=confirmStopArrival(next.state,after,
   fix(10000,planStops[1].location.coords,{accuracyMeters:90}),now+10000);
 assert.equal(poor.visitedId,null);
 assert.equal(poor.state.candidateId,null);
});
test('API só fornece novo trajeto quando devolve todas as paradas na ordem correta',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 const expected=[origin,planStops[0].location.coords,planStops[1].location.coords,path[1]];
 const payloads:unknown[]=[];
 globalThis.fetch=async(input,init)=>{
  assert.equal(input,'/api/routes/itinerary');
  const body=JSON.parse(String(init?.body)) as {manualStops:{id:string;locationId:string}[]};
  payloads.push(body);
  const waypoints=body.manualStops.length===2?expected:
    [origin,planStops[1].location.coords,path[1]];
  return new Response(JSON.stringify({
    routePath:[origin,path[0],...waypoints.slice(1)],
    routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart',name:''}],
    distanceKm:1.98,drivingMinutes:6,durationMinutes:21,
    waypoints
  }),{status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const updated=await requestAutomaticReroute(plan,origin,23.1);
  assert.deepEqual(updated.remainingStopIds,['stop-a','stop-b']);
  assert.equal(updated.trackedAtKm,23.1);
  assert.deepEqual((payloads[0] as any).manualStops.map((x:{id:string})=>x.id),['stop-a','stop-b']);
  assert.deepEqual((payloads[0] as any).manualStops.map((x:{locationId:string})=>x.locationId),['catalog-a','catalog-b']);
  const after=await requestAutomaticReroute({...plan,navigationVisitedStopIds:['stop-a']},origin,23.4);
  assert.deepEqual(after.remainingStopIds,['stop-b']);
  assert.deepEqual((payloads[1] as any).manualStops.map((x:{id:string})=>x.id),['stop-b']);
 }finally{globalThis.fetch=originalFetch;}
});
test('rota com parada ausente ou deslocada é rejeitada e a anterior é preservada',()=>{
 const origin:Point=[-23.5004,-46.5004];
 const stops=[origin,planStops[0].location.coords,planStops[1].location.coords,path[1]];
 const valid={
  routePath:[origin,path[0],planStops[0].location.coords,planStops[1].location.coords,path[1]],
  routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart',name:''}],
  distanceKm:2,drivingMinutes:7,durationMinutes:22,waypoints:stops
 };
 assert.doesNotThrow(()=>verifiedReroute(valid,origin,path[1],11,new Date(),stops));
 assert.throws(()=>verifiedReroute({...valid,warnings:['Rota recuperada do histórico da sua conta porque o serviço de mapas está indisponível. O percurso pode estar desatualizado.']},origin,path[1],11,new Date(),stops));
 assert.throws(()=>verifiedReroute({...valid,waypoints:stops.slice(1)},origin,path[1],11,new Date(),stops));
 assert.throws(()=>verifiedReroute({...valid,waypoints:[origin,planStops[1].location.coords,planStops[0].location.coords,path[1]]},origin,path[1],11,new Date(),stops));
 assert.throws(()=>verifiedReroute({...valid,
  routePath:[origin,[-23.48,-46.495],path[1]]},origin,path[1],11,new Date(),stops));
});
test('chegada persistida e a próxima parada aparecem sem resetar a viagem',()=>{
 const read=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const app=read('src/App.tsx'),hud=read('src/components/ActiveTripModal.tsx');
 const hook=read('src/hooks/useAutoReroute.ts');
 assert.match(app,/navigationVisitedStopIds:\[\.\.\.\(running\.navigationVisitedStopIds\|\|\[\]\),stopId\]/);
 assert.match(app,/onStopVisited=\{handleNavigationStopVisited\}/);
 assert.match(hud,/const outstandingStops=useMemo\(\(\)=>trip\.stops\.filter/);
 assert.match(hud,/\[trip\.stops,trip\.navigationVisitedStopIds,trip\.navigationSkippedStopIds\]/);
 assert.match(hud,/onStopVisited\}\);/);
 assert.match(hook,/confirmStopArrival\(stopArrival\.current,options\.trip,fix\)/);
 assert.match(hook,/plannedVisitKey/);
 assert.match(hook,/plannedRouteVersion/);
 assert.match(hud,/pendingStopMinutes/);
 assert.match(hud,/plannedStopMinutes/);
});

test('manual stop controls require stopped vehicle and fresh accurate GPS',()=>{
 const position=fix(0,planStops[0].location.coords,{speedMetersPerSecond:0,accuracyMeters:8});
 assert.equal(canEditStopsWhileStationary(position,now),true);
 assert.equal(canConfirmStopManually(plan,'stop-a',position,now),true);
 assert.equal(canConfirmStopManually(plan,'stop-b',position,now),false);
 assert.equal(canConfirmStopManually(plan,'stop-a',fix(0,[-23.51,-46.51],{speedMetersPerSecond:0}),now),false);
 assert.equal(canConfirmStopManually(plan,'stop-a',fix(0,planStops[0].location.coords,{speedMetersPerSecond:2}),now),false);
 assert.equal(canEditStopsWhileStationary(fix(0,planStops[0].location.coords,{speedMetersPerSecond:null}),now),false);
 assert.equal(canEditStopsWhileStationary(fix(0,planStops[0].location.coords,{accuracyMeters:45,speedMetersPerSecond:0}),now),false);
 assert.equal(canEditStopsWhileStationary(position,now+9000),false);
 assert.equal(canConfirmStopManually({...plan,navigationSkippedStopIds:['stop-a']},'stop-a',position,now),false);
 assert.equal(canConfirmStopManually({...plan,navigationVisitedStopIds:['stop-a']},'stop-a',position,now),false);
});
test('skipped stops are recorded independently, other stops keep their original order',()=>{
 const skipped={...plan,navigationSkippedStopIds:['stop-a'],navigationVisitedStopIds:[]};
 assert.deepEqual(remainingRerouteStops(skipped)?.map(stop=>stop.id),['stop-b']);
 assert.deepEqual(orderedRerouteStops(skipped)?.map(stop=>stop.id),['stop-a','stop-b']);
 assert.deepEqual(remainingRerouteStops({...skipped,navigationVisitedStopIds:['stop-b']})?.map(stop=>stop.id),[]);
 assert.equal(eligibleAutomaticReroute(skipped),true);
});
test('explicit skip only requests road geometry for the still pending stops',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 const expected=[origin,planStops[1].location.coords,path[1]];
 const captures:string[][]=[];
 globalThis.fetch=async (_input,options)=>{
  const body=JSON.parse(String(options?.body)) as {manualStops:Array<{id:string}>};
  captures.push(body.manualStops.map(x=>x.id));
  return new Response(JSON.stringify({
    routePath:[origin,path[0],planStops[1].location.coords,path[1]],
    routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart',name:''}],
    distanceKm:1.82,drivingMinutes:6,durationMinutes:16,waypoints:expected
  }),{status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const reroute=await requestAutomaticReroute({...plan,navigationSkippedStopIds:['stop-a']},origin,22.4);
  assert.deepEqual(captures,[['stop-b']]);
  assert.deepEqual(reroute.remainingStopIds,['stop-b']);
  assert.equal(reroute.trackedAtKm,22.4);
 }finally{globalThis.fetch=originalFetch;}
});
test('UI and persistence cannot hide skipped stop without a confirmed reroute',()=>{
 const read=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const app=read('src/App.tsx'),hud=read('src/components/ActiveTripModal.tsx');
 const hook=read('src/hooks/useAutoReroute.ts');
 const fixture=read('tests/fixtures/circular-guidance.tsx');
 assert.match(app,/handleSkipNavigationStop=/);
 assert.match(app,/remainingRerouteStops\(\{\.\.\.running,navigationSkippedStopIds:skipped\}\)/);
 assert.match(app,/navigationReroute:next/);
 assert.match(app,/canConfirmStopManually\(running,stopId,tracking\.position\)/);
 assert.match(hud,/const next=await requestAutomaticReroute\(proposal,tracking\.position\.coords,/);
 assert.match(hud,/if\(!onSkipStop\(targetId,next,routeVersion\)\)/);
 assert.match(hud,/disabled=\{!canSkipNext\}/);
 assert.match(hud,/disabled=\{!canMarkNext\}/);
 assert.match(hook,/plannedSkipKey/);
 assert.match(fixture,/onManualStopComplete=/);
 assert.match(fixture,/onSkipStop=/);
});

test('passar próximo da parada em movimento não contabiliza chegada',()=>{
 let state=initialStopArrivalState();
 const readings=[0,2300,4700,7100].map(t=>
   fix(t,planStops[0].location.coords,{speedMetersPerSecond:8,accuracyMeters:6}));
 for(const gps of readings){
  const result=confirmStopArrival(state,plan,gps,gps.timestamp);
  state=result.state;
  assert.equal(result.visitedId,null,'A passagem sem parada não pode ser concluída');
  assert.equal(result.state.count,0);
 }
 for(const speed of [null,-1,Infinity,1.6]){
  const result=confirmStopArrival(state,plan,
    fix(8500,planStops[0].location.coords,{speedMetersPerSecond:speed}),now+8500);
  assert.equal(result.visitedId,null);
  assert.equal(result.state.count,0);
 }
 let last:string|null=null;
 for(const t of [10_000,12_200,14_500]){
  const result=confirmStopArrival(state,plan,
   fix(t,planStops[0].location.coords,{speedMetersPerSecond:0.3}),now+t);
  state=result.state;last=result.visitedId;
 }
 assert.equal(last,'stop-a','Três leituras parado por quatro segundos confirmam chegada');
});

test('concluir parada exige atualização do itinerário enquanto a rota antiga ainda está visível',()=>{
 assert.equal(routeNeedsRefreshAfterStop(plan),false);
 const arrived={...plan,navigationVisitedStopIds:['stop-a']};
 assert.equal(routeNeedsRefreshAfterStop(arrived),true);
 assert.equal(routeNeedsRefreshAfterStop({
  ...arrived,navigationReroute:{
   originCoords:path[0],routePath:path,routeSteps:[],distanceKm:4,
   drivingMinutes:5,trackedAtKm:10,updatedAt:'2026-10-21T21:00:00Z',
   remainingStopIds:['stop-a','stop-b']
  }
 }),true,'Não aceitar geometria recalculada ainda incluindo a parada concluída');
 assert.equal(routeNeedsRefreshAfterStop({
  ...arrived,navigationReroute:{
   originCoords:path[0],routePath:path,routeSteps:[],distanceKm:4,
   drivingMinutes:5,trackedAtKm:10,updatedAt:'2026-10-21T21:01:00Z',
   remainingStopIds:['stop-b']
  }
 }),false,'A rota verificada que preserva os pontos pendentes encerra o aviso');
 assert.equal(routeNeedsRefreshAfterStop({...plan,isCircular:true,navigationVisitedStopIds:['stop-a']}),false);
 assert.equal(routeNeedsRefreshAfterStop({
  ...arrived,navigationSkippedStopIds:['stop-b'],
  navigationReroute:{
   originCoords:path[0],routePath:path,routeSteps:[],distanceKm:4,
   drivingMinutes:5,trackedAtKm:10,updatedAt:'2026-10-21T21:02:00Z',remainingStopIds:[]
  }
 }),false);
});

test('solicitação de atualização após a parada exige GPS recente e confiável',()=>{
 const gps=fix(0,planStops[0].location.coords,{accuracyMeters:8,speedMetersPerSecond:0});
 assert.equal(isReliableStopRefreshFix(gps,now),true);
 assert.equal(isReliableStopRefreshFix(null,now),false);
 assert.equal(isReliableStopRefreshFix(fix(0,planStops[0].location.coords,{accuracyMeters:75}),now),false);
 assert.equal(isReliableStopRefreshFix(gps,now+8000),false);
 assert.equal(isReliableStopRefreshFix(fix(0,[NaN,-46.498]),now),false);
});

test('o GPS solicita rota após parada mesmo sem desvio e oculta conversões antigas até confirmação',()=>{
 const read=(file:string)=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
 const hook=read('src/hooks/useAutoReroute.ts');
 const hud=read('src/components/ActiveTripModal.tsx');
 assert.match(hook,/const needsStopRefresh=itinerary&&routeNeedsRefreshAfterStop\(options\.trip\)/);
 assert.match(hook,/const canRefresh=\(needsStopRefresh \|\| options\.blockedByClosure\)&&isReliableStopRefreshFix\(fix,now\)&&/);
 assert.match(hook,/now-state\.current\.lastAttemptAt>=REROUTE_COOLDOWN_MS/);
 assert.match(hook,/if\(!canRefresh&&!decision\.trigger\)return/);
 assert.match(hud,/const refreshingStopRoute=useMemo\(\(\)=>routeNeedsRefreshAfterStop\(trip\),\[trip\]\)/);
 assert.match(hud,/const nextTurn=useMemo\(\(\)=>\(!isOpen\|\|outsideCorridor\|\|recalculating\|\|refreshingStopRoute\|\|usingLocalRoadGraph\|\|blockedByClosure\)\?null/);
 assert.match(hud,/Atualizando trajeto para as paradas restantes/);
 assert.match(hud,/Rota anterior mantida até atualizar/);
});

test('destino fora da rua (parque, praia) não faz todo recálculo falhar',async()=>{
 const {rerouteEndMatches,passesThroughPoint,tripSnapping,withRerouteTimeout}=await import('../src/services/autoReroute');
 const park:Point=[-23.5874,-46.6576];
 const roadEnd:Point=[-23.5834,-46.6576]; // ~445 m da coordenada do destino
 const origin:Point=[-23.5614,-46.6559];
 const candidate={routePath:[origin,[-23.57,-46.657],roadEnd] as Point[],
   routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart',name:''}],
   distanceKm:3,drivingMinutes:8,durationMinutes:8,stale:false,waypoints:[origin,park]};
 assert.throws(()=>verifiedReroute(candidate,origin,park,1),'sem a rota original o fim continua exigido a 350 m');
 const trip={...direct,destinationCoords:park,routePath:[[-23.55,-46.65],roadEnd]} as unknown as TripPlan;
 const snapping=tripSnapping(trip);
 assert.doesNotThrow(()=>verifiedReroute(candidate,origin,park,1,new Date(),[origin,park],snapping));
 assert.equal(rerouteEndMatches([-23.60,-46.6576],park,snapping),false,'outro lugar continua recusado');
 assert.equal(passesThroughPoint([-23.57,-46.661],candidate.routePath,{previousPath:[[-23.55,-46.6566],[-23.59,-46.6566]]}),true);
 assert.equal(passesThroughPoint([-23.57,-46.68],candidate.routePath,{previousPath:[[-23.55,-46.6566],[-23.59,-46.6566]]}),false);
 await assert.rejects(withRerouteTimeout(new Promise(()=>{}),20),/demorou/);
});

test('resposta lenta ainda vale se o motorista já está na nova rota',()=>{
 const origin:Point=[-23.5,-46.5];
 const newRoute:Point[]=[origin,[-23.5,-46.49],[-23.5,-46.48]];
 const ahead=fix(0,[-23.5,-46.485]); // ~1 km à frente da origem, sobre a nova linha
 assert.equal(canApplyRerouteFromLatestGps(ahead,origin,now),false);
 assert.equal(canApplyRerouteFromLatestGps(ahead,origin,now,newRoute),true);
 assert.equal(canApplyRerouteFromLatestGps(fix(0,[-23.49,-46.485]),origin,now,newRoute),false,'longe da nova linha');
});

test('falhas seguidas espaçam as tentativas e a voz não repete o erro',()=>{
 const hook=readFileSync(new URL('../src/hooks/useAutoReroute.ts',import.meta.url),'utf8');
 assert.match(hook,/REROUTE_COOLDOWN_MS\*2\*\*\(failures\.current-1\)/);
 assert.match(hook,/withRerouteTimeout\(/);
 const voice=readFileSync(new URL('../src/components/VoiceGuidanceControl.tsx',import.meta.url),'utf8');
 assert.match(voice,/REROUTE_FAILURE_REPEAT_MS/);
});

const osrmPayload=(points:Point[])=>({
  code:'Ok',
  routes:[{
    distance:1980,duration:360,
    geometry:{coordinates:points.map(p=>[p[1],p[0]])},
    legs:points.slice(1).map((_,i)=>({
      distance:660,duration:120,
      steps:[{distance:660,name:'Rua Teste',
        maneuver:{type:i===0?'depart':'turn',modifier:'right',
          location:[points[i][1],points[i][0]]}}]
    }))
  }]
});
test('plano B: servidor fora (503) recalcula direto no OSRM com as paradas',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 const expected=[origin,planStops[0].location.coords,planStops[1].location.coords,path[1]];
 const urls:string[]=[];
 globalThis.fetch=async(input)=>{
  const url=String(input);urls.push(url);
  if(url==='/api/routes/itinerary')
   return new Response(JSON.stringify({error:'O servidor ainda não está configurado.'}),
     {status:503,headers:{'Content-Type':'application/json'}});
  assert.match(url,/^https:\/\/router\.project-osrm\.org\/route\/v1\/driving\//);
  assert.match(url,/overview=full&geometries=geojson&steps=true/);
  const coords=url.split('/driving/')[1].split('?')[0].split(';')
   .map(pair=>pair.split(',').map(Number).reverse() as Point);
  assert.deepEqual(coords,expected,'origem, paradas na ordem e destino');
  return new Response(JSON.stringify(osrmPayload(expected)),
   {status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const updated=await requestAutomaticReroute(plan,origin,23.1);
  assert.deepEqual(updated.remainingStopIds,['stop-a','stop-b']);
  assert.equal(updated.distanceKm,1.98);
  assert.equal(updated.drivingMinutes,6);
  assert.ok(updated.routeSteps.length>=1);
  assert.equal(urls.length,2);
 }finally{globalThis.fetch=originalFetch;}
});
test('plano B não dispara em erro de validação nem rota impossível',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 let osrmCalls=0;
 const respond=(status:number,error:string)=>async(input:unknown)=>{
  if(String(input).includes('project-osrm')){osrmCalls++;
   return new Response(JSON.stringify(osrmPayload([origin,path[1]])),{status:200});}
  return new Response(JSON.stringify({error}),
   {status,headers:{'Content-Type':'application/json'}});
 };
 try{
  globalThis.fetch=respond(400,'Confira as paradas.') as typeof fetch;
  await assert.rejects(requestAutomaticReroute(plan,origin,1),/Confira as paradas/);
  globalThis.fetch=respond(503,'Não foi encontrado um trajeto rodoviário.') as typeof fetch;
  await assert.rejects(requestAutomaticReroute(plan,origin,1),/trajeto rodoviário/);
  assert.equal(osrmCalls,0,'validação legítima não chama OSRM direto');
 }finally{globalThis.fetch=originalFetch;}
});
test('plano B: falha de rede na API própria também cai pro OSRM direto',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 globalThis.fetch=async(input)=>{
  if(String(input)==='/api/routes/itinerary')throw new TypeError('Failed to fetch');
  return new Response(JSON.stringify(osrmPayload([origin,path[1]])),
   {status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const updated=await requestAutomaticReroute(direct,origin,3);
  assert.equal(updated.distanceKm,1.98);
 }finally{globalThis.fetch=originalFetch;}
});
test('plano B na rota cênica passa pelos pontos ainda à frente',async()=>{
 const originalFetch=globalThis.fetch;
 const scenic={...direct,editedWaypoint:[-23.5,-46.495]} as unknown as TripPlan;
 const origin:Point=[-23.5004,-46.5004];
 const waypoint:Point=[-23.5,-46.495];
 globalThis.fetch=async(input)=>{
  const url=String(input);
  if(url==='/api/routes/adjust')
   return new Response(JSON.stringify({error:'Servidor indisponível.'}),
    {status:503,headers:{'Content-Type':'application/json'}});
  assert.match(url,/project-osrm/);
  return new Response(JSON.stringify(osrmPayload([origin,waypoint,path[1]])),
   {status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const updated=await requestWaypointReroute(scenic,origin,[waypoint],5);
  assert.deepEqual(updated.remainingWaypoints,[waypoint]);
  assert.equal(updated.distanceKm,1.98);
 }finally{globalThis.fetch=originalFetch;}
});
test('classificação de falha do servidor para o plano B',async()=>{
 const {FuelApiError}=await import('../src/services/fuelApi');
 assert.equal(isServerFailureWorthOsrmDirect(new FuelApiError('x',503)),true);
 assert.equal(isServerFailureWorthOsrmDirect(new FuelApiError('x',429)),true);
 assert.equal(isServerFailureWorthOsrmDirect(new FuelApiError('x',400)),false);
 assert.equal(isServerFailureWorthOsrmDirect(new FuelApiError('x',401)),false);
 assert.equal(isServerFailureWorthOsrmDirect(
   new FuelApiError('Não foi encontrado um trajeto rodoviário.',503)),false);
 assert.equal(isServerFailureWorthOsrmDirect(new TypeError('Failed to fetch')),true);
 assert.equal(isServerFailureWorthOsrmDirect(new Error('O roteador não confirmou')),false);
});

test('plano B timeout works without AbortSignal.any (older Android WebViews)', async () => {
  const { timeoutSignal } = await import('../src/services/autoReroute');
  const parent = new AbortController();
  const first = timeoutSignal(10_000, parent.signal);
  parent.abort();
  assert.equal(first.signal.aborted, true, 'follows the caller');
  first.done();
  const second = timeoutSignal(5);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(second.signal.aborted, true, 'times out on its own');
  second.done();
});

test('recálculo rápido: servidor lento, OSRM direto entra em paralelo e vence',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 const urls:string[]=[];let serverBody:any=null;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);urls.push(url);
  if(url==='/api/routes/itinerary'){
   serverBody=JSON.parse(String(init?.body));
   // Servidor travado (Worker frio / OSRM lento): só responde ao cancelar.
   return new Promise<Response>((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(new Error('cancelado'))));
  }
  assert.match(url,/bearings=270,60;$/,'rota começa no sentido do carro');
  return new Response(JSON.stringify(osrmPayload([origin,path[1]])),
   {status:200,headers:{'Content-Type':'application/json'}});
 };
 const controller=new AbortController();
 try{
  const started=Date.now();
  const updated=await requestAutomaticReroute(direct,origin,3,controller.signal,{originBearing:270,directHedgeMs:30});
  assert.ok(Date.now()-started<1000,'não espera o servidor');
  assert.equal(updated.distanceKm,1.98);
  assert.equal(serverBody.navigation,true);
  assert.equal(serverBody.originBearing,270);
  assert.equal(urls.filter(u=>u.includes('project-osrm')).length,1);
 }finally{controller.abort();globalThis.fetch=originalFetch;}
});
test('recálculo rápido: servidor responde antes do prazo e o OSRM direto nem é chamado',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 let osrmCalls=0;
 globalThis.fetch=async(input)=>{
  if(String(input).includes('project-osrm')){osrmCalls++;}
  return new Response(JSON.stringify({routePath:[origin,path[1]],
   routeSteps:[{coords:origin,distanceFromStartKm:0,type:'depart'}],
   distanceKm:1.2,drivingMinutes:3,durationMinutes:3,waypoints:[origin,path[1]]}),
   {status:200,headers:{'Content-Type':'application/json'}});
 };
 try{
  const updated=await requestAutomaticReroute(direct,origin,3,undefined,{directHedgeMs:200});
  assert.equal(updated.distanceKm,1.2);
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(osrmCalls,0);
 }finally{globalThis.fetch=originalFetch;}
});
test('recálculo rápido: rua interditada no servidor vence o OSRM direto já em andamento',async()=>{
 const originalFetch=globalThis.fetch;
 const origin:Point=[-23.5004,-46.5004];
 globalThis.fetch=async(input)=>{
  if(String(input).includes('project-osrm'))
   return new Promise<Response>(resolve=>setTimeout(()=>resolve(new Response(
     JSON.stringify(osrmPayload([origin,path[1]])),{status:200})),150));
  await new Promise(resolve=>setTimeout(resolve,60));
  return new Response(JSON.stringify({error:'Rua interditada no trajeto.',code:'ROAD_CLOSED'}),
   {status:422,headers:{'Content-Type':'application/json'}});
 };
 try{
  await assert.rejects(requestAutomaticReroute(direct,origin,3,undefined,{directHedgeMs:10}),/interditada/);
 }finally{globalThis.fetch=originalFetch;}
});
