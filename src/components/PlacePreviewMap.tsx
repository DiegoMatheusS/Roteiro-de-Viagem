import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {InteractiveMap} from './InteractiveMap';
import type {RouteStop} from '../types';
import type {LocationSelection, MandatoryStop} from '../types/itinerary';

/** After the user moves or zooms the map, wait this long without touching it before going back to the GPS. */
export const PLACE_MAP_RECENTER_IDLE_MS=8000;

/** "Ver no mapa" in Escolher destino: the app's own map with the passeios (icons) around,
 * plus the destination and stops picked so far. Tapping a place and "Ir" picks it as destination. */
export function PlacePreviewMap({destination,stops,center,userCoords,onPick,onClose}:{
  destination:LocationSelection;
  stops:MandatoryStop[];
  /** Where to open when no destination is chosen yet: usually the GPS position. */
  center?:[number,number];
  userCoords?:[number,number];
  onPick:(place:LocationSelection)=>void;
  onClose:()=>void;
}) {
  const routeStops:RouteStop[]=stops.flatMap((stop,index)=>stop.location.coords?[{
    id:stop.id,name:`${index+1}. ${stop.location.name}`,category:'endereco' as const,
    lat:stop.location.coords[0],lng:stop.location.coords[1],description:stop.location.address||'',
    recommendedMinutes:stop.stayMinutes,type:'mandatory' as const}]:[]);
  // The camera is moved only on purpose: when the map opens, when a destination is picked, and
  // 8 s after the user's last pan/zoom. GPS updates alone never pull the map back to the arrow.
  const latestCenter=useRef(center);latestCenter.current=center;
  const [gpsFocus,setGpsFocus]=useState<[number,number]|undefined>(center);
  const interacted=useRef(false);
  const idleTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  useEffect(()=>{if(!gpsFocus&&center&&!interacted.current)setGpsFocus(center);},[center?.[0],center?.[1]]);
  useEffect(()=>()=>{if(idleTimer.current)clearTimeout(idleTimer.current);},[]);
  const userMovedMap=()=>{
    interacted.current=true;
    if(idleTimer.current)clearTimeout(idleTimer.current);
    idleTimer.current=setTimeout(()=>{
      idleTimer.current=null;
      const point=latestCenter.current;
      if(point&&!destination.coords)setGpsFocus([point[0],point[1]]);
    },PLACE_MAP_RECENTER_IDLE_MS);
  };
  const focus=destination.coords??gpsFocus;
  return createPortal(
    <div className="fixed inset-0 z-[310] bg-white flex flex-col" role="dialog" aria-modal="true" aria-label="Ver no mapa">
      <header className="flex justify-between gap-3 items-center p-3 border-b border-slate-100 shrink-0">
        <div className="min-w-0">
          <h2 className="font-extrabold text-lg text-slate-900">Escolha no mapa</h2>
          <p className="text-xs text-slate-600">Toque num ponto e em <strong>Ir</strong> para usar como destino.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Fechar mapa" className="rounded-lg border px-3 py-2 font-bold shrink-0">Fechar</button>
      </header>
      <div className="relative flex-1 min-h-0" data-testid="place-preview-map"
        onPointerDown={userMovedMap} onPointerUp={userMovedMap} onWheel={userMovedMap} onTouchEnd={userMovedMap}>
        <InteractiveMap roadStyle touristHighlights hidePolicePlaces placeDensityMode="all" followUser={false}
          userLiveCoords={userCoords} destinationCoords={destination.coords} destinationLabel={destination.name||undefined}
          stops={routeStops} focusedCoords={focus} focusedZoom={destination.coords?15:14}
          onGoToPlace={place=>onPick({id:place.id,name:place.name,coords:place.coords})}
          className="w-full h-full"/>
      </div>
      {destination.coords&&<footer className="shrink-0 p-3 border-t border-slate-100 text-sm text-slate-700">
        <strong>Destino:</strong> {destination.name}
        {routeStops.length>0&&<span className="block text-xs text-slate-500">{routeStops.length} parada(s) no caminho</span>}
      </footer>}
    </div>,document.body);
}
