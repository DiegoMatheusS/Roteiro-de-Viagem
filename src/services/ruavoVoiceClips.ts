import type {RoadAlert,RoadAlertType} from '../types/roadAlerts';

/** RUAVO's own navigation voices: short sentences generated once with the
 * Kokoro TTS model (Apache 2.0, voices pf_dora and pm_alex) by
 * scripts/generate-voice-clips.py and bundled in public/voices/<voice>/<id>.mp3
 * (mono 24 kHz 40 kbps), so they play offline. Every voice has the same files.
 * Anything without a clip (street names, odd numbers) falls back to the phone TTS. */
export const RUAVO_VOICES=[
  {id:'ruavo:dora',folder:'dora',label:'Dora (feminina)'},
  {id:'ruavo:alex',folder:'alex',label:'Alex (masculina)'}
] as const;
export type RuavoVoiceId=typeof RUAVO_VOICES[number]['id'];
export const DEFAULT_RUAVO_VOICE:RuavoVoiceId='ruavo:dora';
/** Stored voiceURI for "Padrão do celular" (the phone's default pt-BR voice). */
export const DEVICE_DEFAULT_VOICE='device';

export const isRuavoVoice=(voiceURI:string):voiceURI is RuavoVoiceId=>
  RUAVO_VOICES.some(voice=>voice.id===voiceURI);
export const ruavoVoiceFolder=(voiceURI:string)=>RUAVO_VOICES.find(voice=>voice.id===voiceURI)?.folder;

export type ManeuverDirection='left'|'right'|'straight'|'arrive'|'roundabout';
/** What the driver does at the maneuver, beyond the arrow direction. */
export type ManeuverKind='turn'|'keep'|'exit'|'uturn';
export interface SpokenGuidance{
  meters:number;road:string;direction:ManeuverDirection;
  kind?:ManeuverKind;
  /** Roundabout exit number (OSRM maneuver.exit). */
  exit?:number;
  /** Side of the street where the destination is, for direction 'arrive'. */
  side?:'left'|'right';
}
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
  /** Plays the RUAVO alert chime before the sentence (road alerts, closures, convoy). */
  chime?:boolean;
}

const ORDINALS=['primeira','segunda','terceira'];
/** Exits with a recorded "Na rotatória, pegue a N saída." */
export const ROUNDABOUT_EXIT_CLIPS=3;
/** "Faça o retorno" only makes sense close to the U-turn. */
export const UTURN_ANNOUNCE_METERS=150;

export function turnPhrase(guidance:SpokenGuidance):SpokenPhrase{
  const {direction,road}=guidance;
  const kind=guidance.kind??'turn';
  const meters=Math.max(0,guidance.meters);
  const tail=road&&direction!=='arrive'?`na ${road}`:undefined;
  const withTail=(sentence:string)=>tail?`${sentence.slice(0,-1)} ${tail}.`:sentence;
  const exit=direction==='roundabout'&&guidance.exit&&guidance.exit>=1&&guidance.exit<=ROUNDABOUT_EXIT_CLIPS?guidance.exit:0;
  const exitSentence=exit?`Na rotatória, pegue a ${ORDINALS[exit-1]} saída.`:'';
  const side=direction==='arrive'&&guidance.side?guidance.side:undefined;
  const sideClip=side==='right'?'destino_direita':'destino_esquerda';
  const sideSentence=side?(side==='right'?' Seu destino está à direita.':' Seu destino está à esquerda.'):'';
  if(kind==='uturn'&&direction!=='arrive'&&direction!=='roundabout'){
    if(meters<=UTURN_ANNOUNCE_METERS)return {text:withTail('Faça o retorno.'),clips:['faca_retorno'],tail};
    // No recorded "Em X metros, faça o retorno": the phone voice says it.
    return {text:`Em ${spokenDistance(meters)}, faça o retorno${tail?' '+tail:''}.`,clips:[],tail};
  }
  if(meters<IMMEDIATE_METERS){
    if(exit)return {text:withTail(exitSentence),clips:[`rotatoria_saida_${exit}`],tail};
    if(side)return {text:IMMEDIATE.arrive+sideSentence,clips:['agora_arrive',sideClip]};
    if((kind==='keep'||kind==='exit')&&(direction==='left'||direction==='right')){
      const sentence=kind==='exit'?'Pegue a saída.':direction==='right'?'Mantenha-se à direita.':'Mantenha-se à esquerda.';
      return {text:withTail(sentence),clips:[kind==='exit'?'pegue_saida':`mantenha_${direction==='right'?'direita':'esquerda'}`],tail};
    }
    const sentence=IMMEDIATE[direction];
    return {text:withTail(sentence),clips:[`agora_${direction}`],tail};
  }
  const band=distanceBand(meters);
  const lead=`Em ${spokenDistance(meters)}, ${MANEUVERS[direction]}`;
  if(exit)return {text:`${lead}. ${withTail(exitSentence)}`,clips:[`em_${band}_${direction}`,`rotatoria_saida_${exit}`],tail};
  if(side)return {text:`${lead}.${sideSentence}`,clips:[`em_${band}_${direction}`,sideClip]};
  return {text:`${lead}${tail?' '+tail:''}.`,clips:[`em_${band}_${direction}`],tail};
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
/** Same as roadAlertPhrase, with the alert chime first. */
export function roadAlertWarning(alert:Pick<RoadAlert,'kind'|'cameraKind'|'limitKmh'>):SpokenPhrase{
  return {...roadAlertPhrase(alert),chime:true};
}

export type RerouteNotice='recalculating'|'updated'|'unavailable';
const REROUTE:Record<RerouteNotice,string>={
  recalculating:'Recalculando a rota.',updated:'Rota atualizada.',unavailable:'Não foi possível recalcular. Rota anterior mantida.'
};
export function reroutePhrase(notice:RerouteNotice,offRoute=false):SpokenPhrase{
  return offRoute&&notice==='recalculating'
    ?{text:`Você saiu da rota. ${REROUTE[notice]}`,clips:['saiu_da_rota',`rota_${notice}`]}
    :{text:REROUTE[notice],clips:[`rota_${notice}`]};
}

/** One-off navigation events, each a single recorded sentence. */
const EVENTS={
  saiu_da_rota:'Você saiu da rota.',
  interdicao_frente:'Interdição à frente.',
  buscando_desvio:'Buscando desvio.',
  gps_perdido:'Sinal de GPS perdido.',
  gps_recuperado:'Sinal de GPS recuperado.',
  destino_direita:'Seu destino está à direita.',
  destino_esquerda:'Seu destino está à esquerda.',
  chegou_parada:'Você chegou à parada.',
  vamos_comecar:'Vamos começar!',
  mantenha_direita:'Mantenha-se à direita.',
  mantenha_esquerda:'Mantenha-se à esquerda.',
  faca_retorno:'Faça o retorno.',
  pegue_saida:'Pegue a saída.',
  rotatoria_saida_1:'Na rotatória, pegue a primeira saída.',
  rotatoria_saida_2:'Na rotatória, pegue a segunda saída.',
  rotatoria_saida_3:'Na rotatória, pegue a terceira saída.',
  acima_limite_velocidade:'Atenção, você está acima do limite de velocidade.',
  comboio_alerta_removido:'Alerta do comboio removido.'
} as const;
export type VoiceEvent=keyof typeof EVENTS;
export const eventPhrase=(event:VoiceEvent):SpokenPhrase=>({text:EVENTS[event],clips:[event]});
/** Several events said back to back, e.g. interdição + buscando desvio. */
export const eventsPhrase=(...events:VoiceEvent[]):SpokenPhrase=>
  ({text:events.map(event=>EVENTS[event]).join(' '),clips:[...events]});

/** Convoy alert kinds (src/services/convoyAlerts.ts) and their recorded sentence. */
const CONVOY_ALERTS={
  fuel:['comboio_abastecendo','está abastecendo'],
  pause:['comboio_pausa','está fazendo uma pausa'],
  vehicle:['comboio_problema_veiculo','está com problema no veículo'],
  accident:['comboio_acidente','sofreu um acidente'],
  food:['comboio_comer','parou para comer'],
  restroom:['comboio_banheiro','parou para ir ao banheiro'],
  traffic:['comboio_transito','está parado no trânsito'],
  help:['comboio_ajuda','precisa de ajuda']
} as const;
export type ConvoyVoiceKind=keyof typeof CONVOY_ALERTS;
/** The member's name can't be recorded, so the voice says "Um membro do comboio ...". */
export function convoyAlertPhrase(kind:ConvoyVoiceKind):SpokenPhrase{
  const [clip,verb]=CONVOY_ALERTS[kind];
  return {text:`Um membro do comboio ${verb}.`,clips:[clip],chime:true};
}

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
  for(const [event,text] of Object.entries(EVENTS))catalog[event]=text;
  for(const [clip,verb] of Object.values(CONVOY_ALERTS))catalog[clip]=`Um membro do comboio ${verb}.`;
  catalog.exemplo='Em 300 metros, vire à direita. Esta é a voz do RUAVO.';
  return catalog;
}
