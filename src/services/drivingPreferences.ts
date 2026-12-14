import {DEFAULT_RUAVO_VOICE} from './ruavoVoiceClips';

/** Driver preferences from Configurações › Direção, saved on this device. */
export const DRIVING_PREFERENCES_KEY='role:driving-preferences:v1';
export const DRIVING_PREFERENCES_EVENT='role:driving-preferences-change';

export type SpeedTolerance=0|5|10;
export type VoiceRate='slow'|'normal'|'fast';
export interface DrivingPreferences{
  /** Route calculation: avoid toll roads (OSRM exclude=toll). */
  avoidTolls:boolean;
  /** Route calculation: avoid motorways/rodovias expressas (OSRM exclude=motorway). */
  avoidMotorways:boolean;
  /** Short beep when the speed goes above the posted limit plus the tolerance. */
  speedAlertSound:boolean;
  /** km/h above the posted limit before the speedometer turns red and alerts. */
  speedToleranceKmh:SpeedTolerance;
  /** 'ruavo:<voz>' = RUAVO's own recorded voice (default); 'device' = the phone's
   * default Portuguese voice; anything else is a speechSynthesis voiceURI. */
  voiceURI:string;
  /** With a RUAVO voice, say the street name afterwards with the phone voice. */
  speakStreetNames:boolean;
  voiceRate:VoiceRate;
}
export const DEFAULT_DRIVING_PREFERENCES:DrivingPreferences=Object.freeze({
  avoidTolls:false,avoidMotorways:false,speedAlertSound:true,speedToleranceKmh:0,voiceURI:DEFAULT_RUAVO_VOICE,speakStreetNames:false,voiceRate:'normal'
}) as DrivingPreferences;
export const VOICE_RATES:Record<VoiceRate,number>={slow:.85,normal:1,fast:1.2};

export function parseDrivingPreferences(raw:unknown):DrivingPreferences{
  const value=raw&&typeof raw==='object'?raw as Record<string,unknown>:{};
  const tolerance=value.speedToleranceKmh;
  const rate=value.voiceRate;
  return {
    avoidTolls:value.avoidTolls===true,
    avoidMotorways:value.avoidMotorways===true,
    speedAlertSound:value.speedAlertSound!==false,
    speedToleranceKmh:tolerance===5||tolerance===10?tolerance:0,
    voiceURI:typeof value.voiceURI==='string'&&value.voiceURI?value.voiceURI.slice(0,300):DEFAULT_RUAVO_VOICE,
    speakStreetNames:value.speakStreetNames===true,
    voiceRate:rate==='slow'||rate==='fast'?rate:'normal'
  };
}

let cachedRaw:string|null|undefined;
let cachedValue:DrivingPreferences=DEFAULT_DRIVING_PREFERENCES;
/** Same object while storage is unchanged, so it is safe for useSyncExternalStore. */
export function readDrivingPreferences():DrivingPreferences{
  let raw:string|null=null;
  try{raw=typeof window!=='undefined'?window.localStorage.getItem(DRIVING_PREFERENCES_KEY):null;}catch{raw=null;}
  if(raw===cachedRaw)return cachedValue;
  cachedRaw=raw;
  try{cachedValue=parseDrivingPreferences(raw?JSON.parse(raw):null);}
  catch{cachedValue=DEFAULT_DRIVING_PREFERENCES;}
  return cachedValue;
}
export function writeDrivingPreferences(patch:Partial<DrivingPreferences>):void{
  if(typeof window==='undefined')return;
  const next=parseDrivingPreferences({...readDrivingPreferences(),...patch});
  try{window.localStorage.setItem(DRIVING_PREFERENCES_KEY,JSON.stringify(next));}
  catch{cachedRaw=null;cachedValue=next;/* storage blocked: keep for this session */}
  window.dispatchEvent(new Event(DRIVING_PREFERENCES_EVENT));
}
/** Body field sent with route requests; undefined when nothing is avoided. */
export function routeAvoidRequest(preferences=readDrivingPreferences()){
  return preferences.avoidTolls||preferences.avoidMotorways
    ?{tolls:preferences.avoidTolls,motorways:preferences.avoidMotorways}:undefined;
}
