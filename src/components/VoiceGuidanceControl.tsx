import {useEffect,useRef} from 'react';
import {useVoicePreference} from '../hooks/useVoicePreference';
import {speakGuidance,stopGuidance,voiceOutputSupported} from '../services/voiceGuidanceSpeech';
import {eventPhrase,eventsPhrase,roadAlertPhrase,reroutePhrase,turnPhrase,type RerouteNotice,type SpokenGuidance} from '../services/ruavoVoiceClips';
import type {RoadAlert} from '../types/roadAlerts';
import {Volume2,VolumeX} from 'lucide-react';

interface VoiceGuidanceProps {
  guidance: (SpokenGuidance&{text:string})|null;
  variant?:'navigation'|'map';
  /** Road alert shown in the banner; spoken once per alert. */
  roadAlert?:Pick<RoadAlert,'id'|'kind'|'cameraKind'|'limitKmh'>|null;
  /** Automatic reroute state; each change away from idle is spoken once. */
  rerouteNotice?:RerouteNotice|'idle';
  /** GPS outside the route corridor: "Você saiu da rota" before recalculating. */
  offRoute?:boolean;
  /** A road closure blocks the route ahead. */
  blockedByClosure?:boolean;
  /** GPS fix state during navigation; undefined outside navigation. */
  gpsReady?:boolean;
  /** Itinerary stops still ahead; a decrease means a stop was reached. */
  stopsRemaining?:number;
}
/** GPS must stay lost this long before "Sinal de GPS perdido" (tunnels, short gaps). */
export const GPS_LOST_SPEAK_MS=10_000;
/** "Iniciando navegação" waits this long for the first instruction to say both together. */
const START_WAIT_MS=2500;

/** Optional spoken guidance: no tracking or microphone permission is required. */
/** A failed recalculation is announced at most once in this interval. */
export const REROUTE_FAILURE_REPEAT_MS=3*60_000;
export function VoiceGuidanceControl({guidance,variant='navigation',roadAlert=null,rerouteNotice='idle',
  offRoute=false,blockedByClosure=false,gpsReady,stopsRemaining}:VoiceGuidanceProps){
  const supported=voiceOutputSupported();
  const {enabled,setEnabled}=useVoicePreference();
  const announced=useRef(new Set<string>());
  const spokenAlerts=useRef(new Set<string>());
  const startPending=useRef(variant==='navigation');
  const announce=(force:boolean)=>{
    if(!guidance || !supported) return;
    const band=guidance.meters>400?'far':guidance.meters>100?'near':guidance.meters>30?'now':'immediate';
    const key=`${guidance.text}|${guidance.road}|${band}`;
    if(!force && announced.current.has(key))return;
    announced.current.add(key);
    const phrase=turnPhrase(guidance);
    if(startPending.current&&phrase.clips.length){
      startPending.current=false;
      speakGuidance({...phrase,text:`Iniciando navegação. ${phrase.text}`,clips:['iniciando_navegacao',...phrase.clips]});
      return;
    }
    startPending.current=false;
    speakGuidance(phrase);
  };
  useEffect(()=>{
    if(!enabled||!supported||!startPending.current)return;
    const timer=window.setTimeout(()=>{
      if(!startPending.current)return;
      startPending.current=false;speakGuidance(eventPhrase('iniciando_navegacao'));
    },START_WAIT_MS);
    return()=>window.clearTimeout(timer);
  },[enabled,supported]);
  const guidanceKey=guidance?`${guidance.text}|${guidance.road}|${Math.floor(guidance.meters/10)}`:'';
  useEffect(()=>{
    if(!enabled||!supported)return;
    if(!guidance){if(rerouteNotice==='idle')stopGuidance();return;}
    announce(false);
    // next speech is allowed only when a maneuver/distance band changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,guidanceKey]);
  useEffect(()=>{
    if(!enabled||!supported||!roadAlert||spokenAlerts.current.has(roadAlert.id))return;
    spokenAlerts.current.add(roadAlert.id);
    speakGuidance(roadAlertPhrase(roadAlert));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,roadAlert?.id]);
  useEffect(()=>{
    if(!enabled||!supported||!blockedByClosure)return;
    speakGuidance(eventsPhrase('interdicao_frente','buscando_desvio'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,blockedByClosure]);
  const lastRerouteSpeech=useRef<{failedAt:number;recalculatingAt:number}>({failedAt:0,recalculatingAt:0});
  useEffect(()=>{
    if(!enabled||!supported||rerouteNotice==='idle')return;
    const now=Date.now(),spoken=lastRerouteSpeech.current;
    // Retries after a failure are silent: say "não foi possível" once, and
    // "recalculando" again only after a working route or a long pause.
    const repeat=rerouteNotice==='unavailable'?now-spoken.failedAt<REROUTE_FAILURE_REPEAT_MS:
      rerouteNotice==='recalculating'?spoken.failedAt>0&&now-spoken.recalculatingAt<REROUTE_FAILURE_REPEAT_MS:false;
    if(rerouteNotice==='updated')lastRerouteSpeech.current={failedAt:0,recalculatingAt:0};
    else if(!repeat){
      if(rerouteNotice==='unavailable')spoken.failedAt=now;
      else spoken.recalculatingAt=now;
    }
    // "Interdição à frente. Buscando desvio." already covers the closure search.
    if(!repeat&&!(blockedByClosure&&rerouteNotice==='recalculating'))speakGuidance(reroutePhrase(rerouteNotice,offRoute));
    // a new route means new maneuvers: let them be announced again
    announced.current.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,rerouteNotice]);
  const gpsLostSpoken=useRef(false);
  const gpsWasReady=useRef(false);
  useEffect(()=>{
    if(gpsReady)gpsWasReady.current=true;
    // Only a fix that was there and went away counts as "perdido".
    if(gpsReady===undefined||!enabled||!supported||!gpsWasReady.current)return;
    if(gpsReady){
      if(gpsLostSpoken.current){gpsLostSpoken.current=false;speakGuidance(eventPhrase('gps_recuperado'));}
      return;
    }
    const timer=window.setTimeout(()=>{gpsLostSpoken.current=true;speakGuidance(eventPhrase('gps_perdido'));},GPS_LOST_SPEAK_MS);
    return()=>window.clearTimeout(timer);
  },[gpsReady,enabled,supported]);
  const lastStopsRemaining=useRef(stopsRemaining);
  useEffect(()=>{
    const before=lastStopsRemaining.current;lastStopsRemaining.current=stopsRemaining;
    if(before===undefined||stopsRemaining===undefined||stopsRemaining>=before||!enabled||!supported)return;
    speakGuidance(eventPhrase('chegou_parada'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[stopsRemaining]);
  useEffect(()=>()=>{if(supported)stopGuidance();},[supported]);
  return <div className="rdv-nav-voice-wrap">
    <button type="button"
      aria-label={supported?'Orientações por voz':'Orientações por voz indisponíveis'}
      aria-pressed={enabled} disabled={!supported}
      title={supported?(enabled?'Desligar voz':'Ativar instruções faladas'):undefined}
      onClick={()=>{
        if(!supported)return;
        setEnabled(!enabled);
        if(enabled){stopGuidance();}
        else{announce(true);}
      }}
      className={variant==='map'
        ?`w-14 h-14 rounded-full border border-slate-200 shadow-[0_4px_18px_rgba(15,23,42,.16)] flex items-center justify-center text-blue-700 disabled:opacity-55 ${enabled?'bg-blue-50':'bg-white'}`
        :`rdv-nav-map-button ${enabled?'is-voice-enabled':''}`}>
      {enabled?<Volume2 size={28}/>:<VolumeX size={28}/>}
      {variant==='navigation'&&<span>Voz</span>}
    </button>
  </div>;
}
