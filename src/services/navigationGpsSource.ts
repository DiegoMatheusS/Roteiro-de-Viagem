import type {DeviceLocation} from './locationService';
import {isFreshGpsFix} from './gpsFreshness';

/** Sem nenhum fix (serviço nativo nem localização do aparelho) por este tempo,
 * a navegação passa a dizer que o GPS está indisponível. Antes disso é só
 * "aguardando sinal": dentro de casa o primeiro fix pode levar dezenas de segundos. */
export const GPS_UNAVAILABLE_AFTER_MS=45_000;
/** Fixes da rede/fused com precisão pior que isto não guiam a seta. */
export const FALLBACK_MAX_ACCURACY_METERS=100;
export const PROLONGED_GPS_ABSENCE_MESSAGE='Sem sinal de GPS. Vá para um local aberto ou toque para tentar novamente.';

/** Erros que só o usuário resolve (permissão, GPS desligado, Parar GPS na
 * notificação). Repetir sozinho reabriria o pedido de permissão em loop ou
 * religaria o GPS que a pessoa desligou. */
export function gpsErrorNeedsUser(error:string|null|undefined):boolean{
  return Boolean(error&&/permi|ative|notifica|negad/i.test(error));
}

export interface NavigationGpsInput{
  /** Fix vivo do serviço Android de viagem (já filtrado por viagem e frescor). */
  nativePosition:DeviceLocation|null;
  /** Erro real do serviço nativo: falha ao iniciar, permissão ou serviço parado. */
  nativeError:string|null;
  /** Mesma localização do Início/Explorar (plugin Geolocation, provedor fused). */
  fallbackPosition:DeviceLocation|null;
  /** Quando a navegação começou a esperar um fix (ou recebeu o último). */
  waitingSince:number;
  now:number;
}

export interface NavigationGpsResult{
  position:DeviceLocation|null;
  status:'ready'|'loading'|'error';
  error:string|null;
  source:'native'|'device'|null;
}

/** Junta o serviço nativo (GPS em segundo plano) com a localização usada no
 * Início/Explorar. Um timeout ou um intervalo sem satélite não é "GPS
 * indisponível": isso fica para permissão negada/serviço parado ou ausência
 * prolongada de qualquer fix. */
export function resolveNavigationGps(input:NavigationGpsInput):NavigationGpsResult{
  const {nativePosition,nativeError,fallbackPosition,now}=input;
  if(nativePosition&&isFreshGpsFix(nativePosition.timestamp,now))
    return {position:nativePosition,status:'ready',error:null,source:'native'};
  const fallbackUsable=fallbackPosition&&isFreshGpsFix(fallbackPosition.timestamp,now)&&
    Number.isFinite(fallbackPosition.accuracyMeters)&&fallbackPosition.accuracyMeters<=FALLBACK_MAX_ACCURACY_METERS;
  if(nativeError&&gpsErrorNeedsUser(nativeError))
    return {position:null,status:'error',error:nativeError,source:null};
  if(fallbackUsable)return {position:fallbackPosition,status:'ready',error:null,source:'device'};
  if(nativeError)return {position:null,status:'error',error:nativeError,source:null};
  if(now-input.waitingSince>=GPS_UNAVAILABLE_AFTER_MS)
    return {position:null,status:'error',error:PROLONGED_GPS_ABSENCE_MESSAGE,source:null};
  return {position:null,status:'loading',error:null,source:null};
}

/** Referência visual (seta cinza) enquanto o primeiro fix não chega: o último
 * fix da viagem ou, ao abrir a navegação, o fix recente do Início/Explorar. */
export function pickLastKnownPosition(...candidates:(DeviceLocation|null|undefined)[]):DeviceLocation|null{
  let best:DeviceLocation|null=null;
  for(const candidate of candidates)
    if(candidate&&Number.isFinite(candidate.timestamp)&&(!best||candidate.timestamp>best.timestamp))best=candidate;
  return best;
}
