import React,{useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {AlertCircle,Coffee,Fuel,LifeBuoy,Siren,Toilet,TrafficCone,Utensils,Wrench,X,type LucideIcon} from 'lucide-react';
import {CONVOY_ALERT_TYPES,convoyAlertInfo,type ConvoyAlertKind} from '../services/convoyAlerts';
import {convoyService} from '../services/convoyService';
import '../role-road-alert.css';
import {readVoicePreference} from '../services/voicePreference';
import {speakGuidance} from '../services/voiceGuidanceSpeech';
import {eventPhrase} from '../services/ruavoVoiceClips';

export const CONVOY_ALERT_ICONS:Record<ConvoyAlertKind,LucideIcon>={
  fuel:Fuel,pause:Coffee,vehicle:Wrench,accident:Siren,food:Utensils,restroom:Toilet,traffic:TrafficCone,help:LifeBuoy
};

/**
 * Botão (!) da navegação em comboio: o participante escolhe o que está
 * acontecendo com ele e os demais veem um mini ícone pulsando sobre o
 * marcador dele no mapa, além de receberem uma notificação.
 */
export function ConvoyAlertButton({convoyId,current,sharingLocation}:{
  convoyId:string;current:ConvoyAlertKind|null;sharingLocation:boolean;
}){
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [toast,setToast]=useState('');
  useEffect(()=>{
    if(!open)return;
    const onEscape=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};
    document.addEventListener('keydown',onEscape);return()=>document.removeEventListener('keydown',onEscape);
  },[open]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),3000);return()=>clearTimeout(timer);},[toast]);
  const choose=async(kind:ConvoyAlertKind|null)=>{
    if(busy)return;setBusy(true);setError('');
    try{
      await convoyService.setAlert(convoyId,kind);
      setOpen(false);
      setToast(kind?`Comboio avisado: ${convoyAlertInfo(kind).label}`:'Alerta removido');
      if(!kind&&readVoicePreference())speakGuidance(eventPhrase('comboio_alerta_removido'));
    }catch(err){setError((err as Error).message);}finally{setBusy(false);}
  };
  const CurrentIcon=current?CONVOY_ALERT_ICONS[current]:null;
  const currentInfo=current?convoyAlertInfo(current):null;
  return <>
    <button type="button" aria-label={currentInfo?`Meu alerta no comboio: ${currentInfo.label}`:'Avisar o comboio'}
      aria-haspopup="menu" aria-expanded={open} onClick={()=>setOpen(v=>!v)}
      data-active={Boolean(current)} className="rdv-convoy-alert-button"
      style={currentInfo?{background:currentInfo.color,color:'#fff',borderColor:currentInfo.color}:undefined}>
      {CurrentIcon?<CurrentIcon size={27} strokeWidth={2.3}/>:<AlertCircle size={30} strokeWidth={2.3}/>}
    </button>
    {open&&createPortal(
      <div className="rdv-alert-menu-layer" role="presentation"
        onPointerDown={event=>{if(event.target===event.currentTarget)setOpen(false);}}>
        <div role="menu" aria-label="Avisar o comboio" className="rdv-alert-top-menu">
          <div className="rdv-alert-menu-header">
            <strong>Avisar o comboio</strong>
            <button type="button" onClick={()=>setOpen(false)} aria-label="Fechar alertas do comboio"><X size={20}/></button>
          </div>
          <p className="rdv-convoy-alert-hint">
            {sharingLocation?'Todos do comboio verão o ícone sobre você no mapa e receberão uma notificação.':
              'Todos do comboio receberão uma notificação. Compartilhe sua localização para o ícone aparecer no mapa.'}
          </p>
          <div className="rdv-convoy-alert-grid">
            {CONVOY_ALERT_TYPES.map(item=>{
              const Icon=CONVOY_ALERT_ICONS[item.id],selected=item.id===current;
              return <button key={item.id} type="button" role="menuitemradio" aria-checked={selected}
                disabled={busy} onClick={()=>void choose(item.id)} className="rdv-convoy-alert-option"
                style={{'--rdv-convoy-alert-color':item.color} as React.CSSProperties}>
                <span className="rdv-convoy-alert-option-icon"><Icon size={24} strokeWidth={2.2}/></span>
                <span>{item.label}</span>
              </button>;
            })}
          </div>
          {current&&<button type="button" role="menuitem" disabled={busy} onClick={()=>void choose(null)}
            className="rdv-convoy-alert-clear">Remover meu alerta</button>}
          {error&&<p role="alert" className="text-sm text-rose-700 mt-2">{error}</p>}
        </div>
      </div>,document.body)}
    {toast&&createPortal(
      <div role="status" aria-live="polite" className="rdv-alert-success-toast">{toast}</div>,document.body)}
  </>;
}
