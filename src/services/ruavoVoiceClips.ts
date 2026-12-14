import type {RoadAlert,RoadAlertType} from '../types/roadAlerts';

/** RUAVO's own navigation voice: short sentences generated once with the
 * Kokoro TTS model (Apache 2.0, voice pf_dora) by scripts/generate-voice-clips.py
 * and bundled in public/voices/<voice>/<id>.mp3, so they play offline.
 * Anything without a clip (street names, odd numbers) falls back to the phone TTS. */
export const RUAVO_VOICES=[{id:'ruavo:dora',folder:'dora',label:'RUAVO · Dora (feminina)'}] as const;
export type RuavoVoiceId=typeof RUAVO_VOICES[number]['id'];
export const DEFAULT_RUAVO_VOICE:RuavoVoiceId='ruavo:dora';
/** Stored voiceURI for "Padrão do celular" (the phone's default pt-BR voice). */
export const DEVICE_DEFAULT_VOICE='device';

export const isRuavoVoice=(voiceURI:string):voiceURI is RuavoVoiceId=>
  RUAVO_VOICES.some(voice=>voice.id===voiceURI);
export const ruavoVoiceFolder=(voiceURI:string)=>RUAVO_VOICES.find(voice=>voice.id===voiceURI)?.folder;

export type ManeuverDirection='left'|'right'|'straight'|'arrive'|'roundabout';
/** Spoken form of each distance band, in meters. */
export const DISTANCE_BANDS:ReadonlyArray<readonly [number,string]>=[
  [50,'50 metros'],[100,'100 metros'],[150,'150 metros'],[200,'200 metros'],[300,'300 metros'],[400,'400 metros'],
  [500,'500 metros'],[600,'600 metros'],[800,'800 metros'],[1000,'1 quilômetro'],[1500,'1,5 quilômetro'],
  [2000,'2 quilômetros'],[3000,'3 quilômetros'],[5000,'5 quilômetros'],[10000,'10 quilômetros']
];
const MANEUVERS:Record<ManeuverDirection,string>={
  right:'vire à direita',left:'vire à esquerda',straight:'siga em frente',roundabout:'entre na rotatória',arrive:'você chegará ao destino'
};
const IMMEDIATE:Record<ManeuverDirection,string>={
  right:'Agora, vire à direita.',left:'Agora, vire à esquerda.',straight:'Siga em frente.',
  roundabout:'Agora, entre na rotatória.',arrive:'Você chegou ao destino.'
};
/** Below this the instruction is "Agora, ..." without a distance. */
export const IMMEDIATE_METERS=30;

/** Nearest band, by ratio so 2,4 km says "2 quilômetros" and 130 m says "150 metros". */
export function distanceBand(meters:number):number{
  let best=DISTANCE_BANDS[0][0];
  for(const [band] of DISTANCE_BANDS){
    if(Math.abs(Math.log(meters/band))<Math.abs(Math.log(meters/best)))best=band;
  }
  return best;
}
export function spokenDistance(meters:number){
  if(meters>=1000)return `${(meters/1000).toFixed(1).replace('.',',').replace(/,0$/,'')} quilômetro${meters>=2000?'s':''}`;
  return `${meters} metros`;
}

export interface SpokenPhrase{
  /** Full sentence for the phone TTS. */
  text:string;
  /** Clip ids that say the same thing with the RUAVO voice. */
  clips:string[];
  /** Part no clip can say (the street name), spoken by the phone TTS when enabled. */
  tail?:string;
}

export function turnPhrase(guidance:{meters:number;road:string;direction:ManeuverDirection}):SpokenPhrase{
  const {direction,road}=guidance;
  const meters=Math.max(0,guidance.meters);
  const tail=road&&direction!=='arrive'?`na ${road}`:undefined;
  if(meters<IMMEDIATE_METERS){
    const sentence=IMMEDIATE[direction];
    return {text:tail?`${sentence.slice(0,-1)} ${tail}.`:sentence,clips:[`agora_${direction}`],tail};
  }
  const band=distanceBand(meters);
  const label=DISTANCE_BANDS.find(([value])=>value===band)![1];
  return {
    text:`Em ${spokenDistance(meters)}, ${MANEUVERS[direction]}${tail?' '+tail:''}.`,
    clips:[`em_${band}_${direction}`],tail
  };
}

const ALERT_SENTENCES:Record<RoadAlertType,string>={
  pothole:'Atenção, buraco na pista à frente.',
  broken_vehicle:'Atenção, carro quebrado na pista à frente.',
  accident:'Atenção, acidente na pista à frente.',
  speed_camera:'Radar de velocidade à frente.',
  road_obstruction:'Atenção, obstáculo na pista à frente.',
  flooded_road:'Atenção, alagamento na pista à frente.',
  police_presence:'Policiamento na via à frente.',
  robbery:'Atenção, assalto reportado na via à frente.',
  roadworks:'Atenção, obras na via à frente.',
  congestion:'Congestionamento à frente.',
  heavy_rain:'Atenção, chuva forte à frente.',
  oil_spill:'Atenção, óleo na pista à frente.'
};
export const RADAR_LIMITS=[20,30,40,50,60,70,80,90,100,110,120] as const;

export function roadAlertPhrase(alert:Pick<RoadAlert,'kind'|'cameraKind'|'limitKmh'>):SpokenPhrase{
  if(alert.kind==='speed_camera'&&alert.cameraKind==='RED_LIGHT')
    return {text:'Fiscalização de semáforo à frente.',clips:['radar_semaforo']};
  const section=alert.kind==='speed_camera'&&alert.cameraKind==='SECTION';
  const limit=alert.limitKmh;
  if(alert.kind==='speed_camera'&&limit){
    const lead=section?'Radar de trecho à frente.':'Radar à frente.';
    const text=`${lead} Velocidade máxima, ${limit} quilômetros por hora.`;
    const known=(RADAR_LIMITS as readonly number[]).includes(limit);
    return {text,clips:known?[`${section?'radar_trecho':'radar'}_${limit}`]:[]};
  }
  if(section)return {text:'Radar de trecho à frente.',clips:['radar_trecho']};
  return {text:ALERT_SENTENCES[alert.kind],clips:[`alerta_${alert.kind}`]};
}

export type RerouteNotice='recalculating'|'updated'|'unavailable';
const REROUTE:Record<RerouteNotice,string>={
  recalculating:'Recalculando a rota.',updated:'Rota atualizada.',unavailable:'Não foi possível recalcular. Rota anterior mantida.'
};
export const reroutePhrase=(notice:RerouteNotice):SpokenPhrase=>({text:REROUTE[notice],clips:[`rota_${notice}`]});

/** Every clip the app can ask for, with the sentence to record. */
export function voiceClipCatalog():Record<string,string>{
  const catalog:Record<string,string>={};
  const directions=Object.keys(MANEUVERS) as ManeuverDirection[];
  for(const direction of directions){
    catalog[`agora_${direction}`]=IMMEDIATE[direction];
    for(const [band,label] of DISTANCE_BANDS)
      catalog[`em_${band}_${direction}`]=`Em ${label}, ${MANEUVERS[direction]}.`;
  }
  for(const kind of Object.keys(ALERT_SENTENCES) as RoadAlertType[])catalog[`alerta_${kind}`]=ALERT_SENTENCES[kind];
  catalog.radar_semaforo='Fiscalização de semáforo à frente.';
  catalog.radar_trecho='Radar de trecho à frente.';
  for(const limit of RADAR_LIMITS){
    catalog[`radar_${limit}`]=`Radar à frente. Velocidade máxima, ${limit} quilômetros por hora.`;
    catalog[`radar_trecho_${limit}`]=`Radar de trecho à frente. Velocidade máxima, ${limit} quilômetros por hora.`;
  }
  for(const notice of Object.keys(REROUTE) as RerouteNotice[])catalog[`rota_${notice}`]=REROUTE[notice];
  catalog.exemplo='Em 300 metros, vire à direita. Esta é a voz do RUAVO.';
  return catalog;
}
