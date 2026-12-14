import { routeAvoidRequest } from './drivingPreferences';
import { ROAD_CLOSED_CODE } from './roadClosures';
import { FuelApiError, fuelApi } from './fuelApi';
import { createRoadDraft } from './touristCircuit';
import type { NavigationManeuver, TripPlan, Vehicle } from '../types';
import {calculateOfflineRoadRoute,roadDistanceMeters} from './offlineRoadGraph';
import {findOfflineRoadGraph} from './offlineRoadStorage';

export interface VerifiedRouteChoice {
  id: string;
  kind: 'fast' | 'alternative' | 'tourist' | 'panoramic' | 'stroll';
  distanceKm: number;
  durationMinutes: number;
  routePath: [number, number][];
  routeSteps: NavigationManeuver[];
  /** passThrough: a famous street, bridge or scenic road the route drives along, not a stop. */
  scenicStop?: { name: string; kind?: string; coords: [number, number]; passThrough?: boolean; extraMinutes?: number };
  /** live: duration already includes current traffic (TomTom). */
  trafficStatus: 'unavailable' | 'live';
  trafficDelayMinutes?: number;
  tollStatus: 'unchecked';
  /** Driver asked to avoid tolls/motorways: applied, or the router could not honour it (normal route shown). */
  avoidStatus?: 'applied' | 'ignored';
  /** Explicit source; only a genuine server response is marked OSRM. */
  source?:'OSRM'|'offline-graph';
}

export type RoutePreference = 'fast' | 'tourist';

/** Direct address search uses estimated time; planning may prefer real attractions. */
export function prioritizeRoleRoutes(options: VerifiedRouteChoice[], preference:RoutePreference='tourist'): VerifiedRouteChoice[] {
  const byTime=(a:VerifiedRouteChoice,b:VerifiedRouteChoice)=>a.durationMinutes-b.durationMinutes
    || Number(b.kind==='fast')-Number(a.kind==='fast') || a.distanceKm-b.distanceKm;
  // The fast route is a plain road route: one that detours through an
  // attraction is only picked when no plain route exists.
  const withAttraction=(choice:VerifiedRouteChoice)=>Number(Boolean(choice.scenicStop)||
    choice.kind==='tourist'||choice.kind==='panoramic'||choice.kind==='stroll');
  if(preference==='fast')return [...options].sort((a,b)=>withAttraction(a)-withAttraction(b)||byTime(a,b));
  const rank:Record<VerifiedRouteChoice['kind'],number> = {
    panoramic:0,tourist:1,stroll:2,alternative:3,fast:3
  };
  // Without a verified attraction, avoid selecting an arbitrary slower detour.
  return [...options].sort((a,b)=>rank[a.kind]-rank[b.kind] || byTime(a,b));
}

export async function fetchOfflineRouteChoice(originCoords:[number,number],destinationCoords:[number,number],
  signal?:AbortSignal):Promise<VerifiedRouteChoice[]>{
  if(signal?.aborted)throw new Error('Cálculo cancelado.');
  if(typeof indexedDB==='undefined')
    throw new Error('Armazenamento de ruas offline indisponível neste dispositivo.');
  const graph=await findOfflineRoadGraph([originCoords,destinationCoords]);
  if(signal?.aborted)throw new Error('Cálculo cancelado.');
  if(!graph)throw new Error('Nenhuma rede viária offline instalada cobre origem e destino.');
  return [offlineChoiceFromGraph(graph,originCoords,destinationCoords)];
}
/** Pure converter for tests and for a previously verified licensed road graph. */
export function offlineChoiceFromGraph(graph:import('./offlineRoadGraph').OfflineRoadGraph,
  originCoords:[number,number],destinationCoords:[number,number]):VerifiedRouteChoice{
  const path=calculateOfflineRoadRoute(graph,originCoords,destinationCoords);
  if(!path||path.routePath.length<2 ||
    roadDistanceMeters(path.routePath[0],originCoords)>75 ||
    roadDistanceMeters(path.routePath[path.routePath.length-1],destinationCoords)>75)
    throw new Error('Não há um percurso offline conectado para esse destino.');
  return {
    id:'offline-'+graph.regionId,kind:'fast',
    source:'offline-graph',
    distanceKm:Number(path.distanceKm.toFixed(3)),
    durationMinutes:Math.max(1,Math.ceil(path.drivingMinutes)),
    routePath:path.routePath,
    routeSteps:[
      {coords:path.routePath[0],distanceFromStartKm:0,type:'depart',name:'Trajeto local sem instruções de curva'},
      {coords:path.routePath[path.routePath.length-1],distanceFromStartKm:path.distanceKm,
        type:'arrive',name:'Destino'}
    ],
    trafficStatus:'unavailable',tollStatus:'unchecked'
  };
}
export async function fetchRouteChoices(originCoords: [number, number], destinationCoords: [number, number], signal?: AbortSignal,
  preference:RoutePreference='fast') {
  if(typeof navigator!=='undefined' && navigator.onLine===false)
    return fetchOfflineRouteChoice(originCoords,destinationCoords,signal);
  try{
    const data = await fuelApi<{ options: VerifiedRouteChoice[]; trafficDataAvailable: boolean; avoidApplied?: boolean }>('/routes/alternatives', {
      method: 'POST', signal, body: JSON.stringify({ originCoords, destinationCoords, avoid: routeAvoidRequest() })
    });
    return prioritizeRoleRoutes(data.options.filter(option => option.routePath?.length > 1 &&
      Number.isFinite(option.distanceKm) && option.distanceKm > 0 &&
      Number.isFinite(option.durationMinutes) && option.durationMinutes > 0)
      .map(option=>({...option,source:'OSRM' as const,
        ...(typeof data.avoidApplied==='boolean'?{avoidStatus:data.avoidApplied?'applied' as const:'ignored' as const}:{})})),preference);
  }catch(error){
    if(signal?.aborted)throw error;
    if (error instanceof FuelApiError && error.code === ROAD_CLOSED_CODE) throw error;
    try{return await fetchOfflineRouteChoice(originCoords,destinationCoords,signal);}
    catch{throw error;}
  }
}

export function choiceLabel(choice: VerifiedRouteChoice, index: number) {
  if (choice.scenicStop?.passThrough) return 'Rota cênica';
  if (choice.kind === 'panoramic') return 'Rota panorâmica';
  if (choice.kind === 'tourist') return 'Rota turística';
  if (choice.kind === 'stroll') return 'Rolê pela cidade';
  if(choice.source==='offline-graph')return 'Trajeto offline · ruas locais';
  if (choice.kind === 'fast') return 'Rota mais rápida';
  return 'Rota alternativa';
}

export function choiceToTrip(choice: VerifiedRouteChoice, vehicle: Vehicle,
  originCoords: [number, number], destination: { name: string; coords: [number, number] },
  originName='Sua localização atual'): TripPlan {
  const draft = createRoadDraft({
    originName, originCoords,
    destinationName: destination.name, destinationCoords: destination.coords,
    vehicle, circular: false, limits: { mode: 'destination' }
  });
  const consumption = vehicle.consumption.userConfigured || vehicle.consumption.referenceAverage;
  const liters = consumption > 0 ? choice.distanceKm / consumption : 0;
  return {
    ...draft,
    modality: choice.kind === 'panoramic' ? 'panoramica' : ['tourist','stroll'].includes(choice.kind) ? 'turistica' : 'rapida',
    distanceKm: choice.distanceKm, durationMinutes: choice.durationMinutes, drivingMinutes: choice.durationMinutes,
    routePath: choice.routePath, routeSteps: choice.routeSteps,
    routingSource: choice.source==='offline-graph'?'offline-graph':'OSRM',
    waypointOrder: choice.scenicStop ? [originCoords,choice.scenicStop.coords,destination.coords] : [originCoords,destination.coords],
    stops: choice.scenicStop ? [{ id: `scenic-${choice.id}`, name: choice.scenicStop.name, category: 'endereco',
      lat:choice.scenicStop.coords[0],lng:choice.scenicStop.coords[1],description:choice.scenicStop.passThrough?'Passagem turística no caminho':'Atração turística cadastrada',
      recommendedMinutes:0 }] : [],
    estimatedFuelLiters: Number(liters.toFixed(2)),
    tollsStatus: 'unknown',
    routeWarnings:[
      ...(choice.source==='offline-graph'
        ? ['Trajeto offline calculado em ruas armazenadas no aparelho. Sem instruções de curva. Respeite a sinalização.'] : []),
      ...(choice.avoidStatus==='ignored'
        ? ['Não há caminho que evite pedágios ou rodovias, como você escolheu nas Configurações. Mostrando a rota normal.'] : [])
    ]
  };
}

/** "· Passa pela Ponte X (+8 min)" for pass-through routes, "· Via X" for detours to an attraction. */
export function scenicSummary(choice: Pick<VerifiedRouteChoice,'scenicStop'>): string {
  const stop = choice.scenicStop;
  if (!stop) return '';
  if (!stop.passThrough) return ` · Via ${stop.name}`;
  return ` · Passa por ${stop.name}${stop.extraMinutes ? ` (+${stop.extraMinutes} min)` : ''}`;
}
