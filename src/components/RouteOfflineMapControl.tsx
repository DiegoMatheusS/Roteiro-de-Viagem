import {useEffect,useState} from 'react';
import {CheckCircle2,CloudDownload,X} from 'lucide-react';
import {ROLE_VECTOR_STYLE} from '../services/mapVectorStyle';
import {downloadRouteMap,routeMapStatus,type RouteMapStatus} from '../services/routeMapCache';
import type {RouteMapPoint} from '../services/routeMapTiles';

const km=(value:number)=>value.toLocaleString('pt-BR',{maximumFractionDigits:value<10?1:0});
const mb=(bytes:number)=>bytes<1_000_000?`${Math.max(1,Math.round(bytes/1000))} KB`:
  `${(bytes/1_000_000).toLocaleString('pt-BR',{maximumFractionDigits:1})} MB`;

const ROUTE_MAP_EVENT='ruavo-route-map-changed';
interface RouteMapEvent {routeId:string;busy:boolean;status?:RouteMapStatus;error?:string}
const running=new Set<string>();
const emit=(detail:RouteMapEvent)=>window.dispatchEvent(new CustomEvent(ROUTE_MAP_EVENT,{detail}));
async function startRouteMapDownload(routeId:string,tripId:string,path:readonly RouteMapPoint[]){
  if(running.has(routeId))return;
  running.add(routeId);emit({routeId,busy:true,error:''});
  try{
    const status=await downloadRouteMap({routeId,tripId,path,styleUrl:ROLE_VECTOR_STYLE,
      onProgress:value=>emit({routeId,busy:true,status:value})});
    running.delete(routeId);emit({routeId,busy:false,status});
  }catch(e){
    running.delete(routeId);
    emit({routeId,busy:false,error:(e as Error).message||'Não foi possível salvar o mapa.'});
  }
}

/** One tap saves the street map along the route on the phone. OpenFreeMap
 * allows offline downloads only when the user starts each one, so this is a
 * button and never an automatic background download. */
export function RouteOfflineMapControl({routeId,tripId,path,compact=false,onDismiss}:{
  routeId:string;tripId:string;path:readonly RouteMapPoint[];compact?:boolean;onDismiss?:()=>void;
}){
  const [status,setStatus]=useState<RouteMapStatus|null>(null);
  const [busy,setBusy]=useState(()=>running.has(routeId));
  const [error,setError]=useState('');
  useEffect(()=>{
    let alive=true;setStatus(null);setError('');setBusy(running.has(routeId));
    const refresh=(event?:Event)=>{
      const detail=(event as CustomEvent<RouteMapEvent>|undefined)?.detail;
      if(detail&&detail.routeId!==routeId)return;
      if(detail?.status)setStatus(detail.status);
      else void routeMapStatus(routeId).then(value=>{if(alive)setStatus(value);});
      if(detail){setBusy(detail.busy);if(detail.error!==undefined)setError(detail.error);}
    };
    refresh();
    window.addEventListener(ROUTE_MAP_EVENT,refresh);
    return ()=>{alive=false;window.removeEventListener(ROUTE_MAP_EVENT,refresh);};
  },[routeId]);
  // The download is not tied to this view: the hint can close and the
  // details panel shows the same progress.
  const save=()=>{void startRouteMapDownload(routeId,tripId,path);};
  if(!status)return null;
  const complete=status.state==='complete';
  if(compact&&complete&&!busy)return null;
  const percent=status.totalTiles?Math.min(100,Math.round(status.savedTiles/status.totalTiles*100)):0;
  const label=busy?`Salvando mapa da rota · ${percent}%`:
    complete?'Mapa da rota salvo neste aparelho':
    status.state==='partial'?`Mapa salvo até ${km(status.coveredKm)} km · salvar próximo trecho`:
    'Salvar mapa da rota para usar sem internet';
  if(compact)return <div className="rdv-nav-offline-chip" data-state={busy?'saving':status.state}>
    <button type="button" onClick={()=>void save()} disabled={busy} aria-label={label}>
      <CloudDownload size={16} aria-hidden="true"/><span>{label}</span>
    </button>
    {!busy&&onDismiss&&<button type="button" aria-label="Fechar aviso do mapa sem internet" onClick={onDismiss}
      className="rdv-nav-offline-chip-close"><X size={14} aria-hidden="true"/></button>}
    {error&&<p role="alert">{error}</p>}
  </div>;
  return <div className="rdv-nav-offline-map" aria-label="Mapa sem internet" data-state={busy?'saving':status.state}>
    <strong>Mapa sem internet</strong>
    {complete&&!busy?<p role="status"><CheckCircle2 size={14} aria-hidden="true"/> Salvo neste aparelho
      ({km(status.routeKm)} km · {mb(status.bytes)}). Se o sinal cair, o mapa da rota continua aparecendo.</p>:
      <p>{status.state==='partial'&&!busy?`Salvo até ${km(status.coveredKm)} km de ${km(status.routeKm)} km. `:''}
        Salve o mapa ao longo da rota para ele continuar aparecendo sem sinal. Use o Wi-Fi se puder.</p>}
    {(!complete||busy)&&<button type="button" className="rdv-nav-extra-action" onClick={()=>void save()} disabled={busy}>
      <CloudDownload size={16} aria-hidden="true"/>
      {busy?`Salvando · ${percent}%`:status.state==='partial'?'Salvar próximo trecho':'Salvar mapa da rota'}
    </button>}
    {error&&<p role="alert" className="text-xs text-rose-700">{error}</p>}
  </div>;
}
