import {useEffect,useRef} from 'react';
import {useVoicePreference} from '../hooks/useVoicePreference';
import {speakGuidance,stopGuidance,voiceOutputSupported} from '../services/voiceGuidanceSpeech';
import {roadAlertPhrase,reroutePhrase,turnPhrase,type ManeuverDirection,type RerouteNotice} from '../services/ruavoVoiceClips';
import type {RoadAlert} from '../types/roadAlerts';
import {Volume2,VolumeX} from 'lucide-react';

interface VoiceGuidanceProps {
  guidance: {text:string;road:string;meters:number;direction:ManeuverDirection}|null;
  variant?:'navigation'|'map';
  /** Road alert shown in the banner; spoken once per alert. */
  roadAlert?:Pick<RoadAlert,'id'|'kind'|'cameraKind'|'limitKmh'>|null;
  /** Automatic reroute state; each change away from idle is spoken once. */
  rerouteNotice?:RerouteNotice|'idle';
}

/** Optional spoken guidance: no tracking or microphone permission is required. */
export function VoiceGuidanceControl({guidance,variant='navigation',roadAlert=null,rerouteNotice='idle'}:VoiceGuidanceProps){
  const supported=voiceOutputSupported();
  const {enabled,setEnabled}=useVoicePreference();
  const announced=useRef(new Set<string>());
  const spokenAlerts=useRef(new Set<string>());
  const announce=(force:boolean)=>{
    if(!guidance || !supported) return;
    const band=guidance.meters>400?'far':guidance.meters>100?'near':guidance.meters>30?'now':'immediate';
    const key=`${guidance.text}|${guidance.road}|${band}`;
    if(!force && announced.current.has(key))return;
    announced.current.add(key);
    speakGuidance(turnPhrase(guidance));
  };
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
    if(!enabled||!supported||rerouteNotice==='idle')return;
    speakGuidance(reroutePhrase(rerouteNotice));
    // a new route means new maneuvers: let them be announced again
    announced.current.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[enabled,rerouteNotice]);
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
