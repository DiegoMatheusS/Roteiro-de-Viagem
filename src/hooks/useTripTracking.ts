import { useEffect, useRef, useState } from 'react';
import { createGpsTrackingState, recordGpsPosition } from '../services/gpsTracking';
import { storageService } from '../services/storageService';
import { isNativeApp, TravelNative } from '../services/nativeApp';
import { getRecentDeviceLocation, type DeviceLocation } from '../services/locationService';
import { gpsErrorNeedsUser, pickLastKnownPosition, resolveNavigationGps } from '../services/navigationGpsSource';
import { useDeviceLocation } from './useDeviceLocation';
import { activeNativeTripPosition } from '../services/activeNativeTripPosition';
import { gpsStoppedByNotification,mergeNativeTrackingState } from '../services/nativeTrackingState';
import { whilePageVisible } from '../services/whilePageVisible';
export function useTripTracking(tripId?: string) {
  const native = isNativeApp();
  const nativeKey = tripId ? `${storageService.getScope() || 'guest'}:${tripId}` : '';
  // No Android o serviço nativo continua sendo a fonte principal (segue em
  // segundo plano), mas a mesma localização do Início/Explorar roda junto:
  // dentro de casa o provedor só-GPS do serviço pode nunca responder.
  const location = useDeviceLocation(!!tripId, tripId);
  const [nativeState, setNativeState] = useState<{ tripId?: string; distanceKm: number; position: DeviceLocation | null; error: string | null; running: boolean;stoppedByUser:boolean;deviceHeadingDegrees?:number|null }>({ distanceKm: 0, position: null, error: null, running: false, stoppedByUser:false });
  const [attempt, setAttempt] = useState(0);
  const [autoRetries, setAutoRetries] = useState(0);
  const [, setClock] = useState(0);
  const waitingSince = useRef({ key: '', at: Date.now() });
  const lastNativeFix=useRef<{key:string;position:DeviceLocation}|null>(null);
  const initial = () => ({ tripId, ...createGpsTrackingState(), distanceKm: storageService.getActiveTrip()?.id === tripId ? storageService.getActiveTrip()?.trackedDistanceKm || 0 : 0 });
  const [tracking, setTracking] = useState(initial);
  useEffect(() => {
    if (!native) return;
    if (!tripId) { void TravelNative.stopTracking().catch(() => {}); return; }
    let disposed = false, ready = false;
    // Erro ao iniciar (ex.: permissão negada) vence o "GPS interrompido"
    // genérico das consultas seguintes: é ele que diz o que o usuário deve fazer.
    let startError: string | null = null;
    setNativeState({ tripId, distanceKm: storageService.getActiveTrip()?.trackedDistanceKm || 0, position: null, error: null, running: false, stoppedByUser:false });
    let inFlight=false;
    const read = () => { if (!ready || document.hidden || disposed || inFlight) return;
      inFlight=true;
      void TravelNative.state().then(state => {
      if(disposed)return;
      const stoppedByUser=gpsStoppedByNotification(state,nativeKey);
      if(state.tripId!==nativeKey){setNativeState(current=>({...current,position:null,running:false,stoppedByUser,distanceKm:state.lastTripId===nativeKey?Math.max(current.distanceKm,state.distanceKm):current.distanceKm,error:startError??'GPS interrompido. Toque em tentar novamente para retomá-lo.'}));return;}
      const livePosition=activeNativeTripPosition(state,nativeKey);
      // Skip the render when the poll brought nothing new (see mergeNativeTrackingState).
      setNativeState(current => mergeNativeTrackingState(current, { tripId, distanceKm: state.distanceKm, position: livePosition, running: state.running, stoppedByUser,
        deviceHeadingDegrees:livePosition?state.deviceHeadingDegrees??null:null,
        // Serviço rodando sem fix recente é espera, não erro: quem decide
        // "indisponível" é resolveNavigationGps, depois de um tempo sem sinal.
        error: !state.running ? startError ?? 'GPS interrompido. Toque em tentar novamente para retomá-lo.' : null }));
    }).catch(error => { if (!disposed) setNativeState(current => ({ ...current, error: error.message })); })
      .finally(()=>{inFlight=false;}); };
    void TravelNative.startTracking({ tripId: nativeKey, distanceKm: storageService.getActiveTrip()?.trackedDistanceKm || 0, resume:attempt>0 }).then(() => { ready = true; read(); }).catch(error => { if (!disposed) { startError = error.message; setNativeState(current => ({ ...current, error: error.message })); ready = true; read(); } });
    // Polling curto deixa a seta acompanhar os updates do serviço Android sem
    // aguardar os antigos 2 s; mudança só de azimute preserva o fix GPS.
    const stopPolling=whilePageVisible(()=>{read();const timer=window.setInterval(read,250);return()=>clearInterval(timer);});
    return () => { disposed = true; stopPolling(); void TravelNative.stopTracking().catch(() => {}); };
  }, [native, tripId, nativeKey, attempt]);
  useEffect(() => {
    if (native) return;
    setTracking(current => {
      const base = current.tripId === tripId ? current : initial();
      if (location.status !== 'ready') return { ...base, lastPosition: null };
      return location.position ? { tripId, ...recordGpsPosition(base, location.position) } : base;
    });
  }, [tripId, location.position, location.status, native]);
  const distanceKm = native ? nativeState.tripId === tripId ? nativeState.distanceKm : 0 : tracking.tripId === tripId ? tracking.distanceKm : 0;
  useEffect(() => {
    if (!tripId) return;
    const persist = () => { const active = storageService.getActiveTrip(); if (active?.id === tripId && distanceKm > (active.trackedDistanceKm || 0)) storageService.setActiveTrip({ ...active, trackedDistanceKm: distanceKm }); };
    const timer = window.setTimeout(persist, 2000); return () => { clearTimeout(timer); persist(); };
  }, [tripId, distanceKm]);
  const now = Date.now();
  const nativePosition = native ? activeNativeTripPosition(nativeState,tripId,now) : null;
  const waitKey = `${nativeKey}:${attempt}`;
  if (waitingSince.current.key !== waitKey) waitingSince.current = { key: waitKey, at: Date.now() };
  const resolved = native && tripId ? resolveNavigationGps({ nativePosition,
    nativeError: nativeState.tripId === tripId ? nativeState.error : null,
    fallbackPosition: location.status === 'ready' ? location.position : null,
    waitingSince: waitingSince.current.at, now }) : null;
  if (resolved?.position) waitingSince.current = { key: waitKey, at: now };
  const position = native ? resolved?.position ?? null : location.position;
  const status = native ? !tripId ? 'idle' as const : resolved!.status : location.status;
  const stoppedByUser = native && nativeState.tripId === tripId && nativeState.stoppedByUser;
  // Sem fix vivo, reavalie a cada segundo: frescor do último fix e o prazo
  // para "GPS indisponível" dependem do relógio, não de um novo evento.
  useEffect(() => {
    if (!native || !tripId) return;
    const timer = window.setInterval(() => setClock(v => v + 1), 1000);
    return () => window.clearInterval(timer);
  }, [native, tripId]);
  // Falha passageira do serviço (não permissão nem "Parar GPS"): tenta de novo
  // sozinho, com espera crescente, antes de pedir o toque do usuário.
  const nativeError = native && nativeState.tripId === tripId ? nativeState.error : null;
  useEffect(() => { setAutoRetries(0); }, [tripId]);
  useEffect(() => { if (nativePosition) setAutoRetries(0); }, [Boolean(nativePosition)]);
  useEffect(() => {
    if (!native || !tripId || !nativeError || stoppedByUser || gpsErrorNeedsUser(nativeError) || autoRetries >= 3) return;
    const timer = window.setTimeout(() => { setAutoRetries(v => v + 1); setAttempt(v => v + 1); }, 2000 * (autoRetries + 1));
    return () => window.clearTimeout(timer);
  }, [native, tripId, nativeError, stoppedByUser, autoRetries]);
  // Retain a visual reference only. Guidance, distance and speed still receive
  // exclusively the fresh position and the running trip's status.
  if(lastNativeFix.current?.key!==nativeKey||!tripId)lastNativeFix.current=null;
  if(native&&position)lastNativeFix.current={key:nativeKey,position};
  const lastKnownPosition=native?pickLastKnownPosition(lastNativeFix.current?.position,location.lastKnownPosition,
    tripId?getRecentDeviceLocation(5*60_000,now):null):location.lastKnownPosition;
  return { position, lastKnownPosition, status, deviceHeadingDegrees:native&&status==='ready'?nativeState.deviceHeadingDegrees??null:null,
    error: native ? resolved?.error ?? null : location.error, gpsStoppedByUser:stoppedByUser,
    retry: native ? () => { setAutoRetries(0); setAttempt(v => v + 1); location.retry(); } : location.retry, distanceKm,
    speedKmH: status === 'ready' && position?.speedMetersPerSecond != null ? Math.round(position.speedMetersPerSecond * 3.6) : null };
}
