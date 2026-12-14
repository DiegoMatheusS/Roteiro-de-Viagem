import React,{useEffect,useRef,useState} from 'react';
import {X} from 'lucide-react';
import {convoyService} from '../services/convoyService';
import {convoyAlertInfo,createConvoyAlertTracker,type ConvoyAlertEvent} from '../services/convoyAlerts';
import {CONVOY_ALERT_ICONS} from './ConvoyAlertButton';
import {readVoicePreference} from '../services/voicePreference';
import {speakGuidance} from '../services/voiceGuidanceSpeech';
import {convoyAlertPhrase} from '../services/ruavoVoiceClips';

const SHOW_MS=8000;

/**
 * Notifica no app (com vibração) quando outro participante do comboio marca
 * um alerta. Com o app em segundo plano no Android, o serviço de GPS do
 * comboio mostra a notificação do sistema.
 */
export function ConvoyAlertNotifier({viewerId}:{viewerId?:string}){
  const [items,setItems]=useState<ConvoyAlertEvent[]>([]);
  const tracker=useRef(createConvoyAlertTracker());
  useEffect(()=>{
    tracker.current=createConvoyAlertTracker();setItems([]);
    if(!viewerId)return;
    const check=()=>{
      const fresh:ConvoyAlertEvent[]=[];
      for(const convoy of convoyService.getConvoys()){
        if(convoy.status!=='active')continue;
        fresh.push(...tracker.current(convoy.id,convoy.viewerId||viewerId,convoy.participants));
      }
      if(!fresh.length)return;
      setItems(list=>[...fresh,...list].slice(0,3));
      try{navigator.vibrate?.([180,90,180]);}catch{/* sem vibração */}
      // Com a voz ligada, o alerta mais recente também é falado.
      if(readVoicePreference())speakGuidance(convoyAlertPhrase(fresh[0].kind));
      for(const item of fresh)window.setTimeout(()=>setItems(list=>list.filter(x=>x.key!==item.key)),SHOW_MS);
    };
    check();
    window.addEventListener('rdv:convoys-changed',check);
    return()=>window.removeEventListener('rdv:convoys-changed',check);
  },[viewerId]);
  if(!items.length)return null;
  return <div className="rdv-convoy-alert-toasts" aria-live="assertive">
    {items.map(item=>{
      const info=convoyAlertInfo(item.kind),Icon=CONVOY_ALERT_ICONS[item.kind];
      return <div key={item.key} role="alert" className="rdv-convoy-alert-toast"
        style={{'--rdv-convoy-alert-color':info.color} as React.CSSProperties}>
        <span aria-hidden="true"><Icon size={20} strokeWidth={2.3}/></span>
        <p><strong>{item.name}</strong> {info.verb}<small>Comboio · {info.label}</small></p>
        <button type="button" aria-label="Fechar aviso do comboio"
          onClick={()=>setItems(list=>list.filter(x=>x.key!==item.key))}><X size={18}/></button>
      </div>;
    })}
  </div>;
}
