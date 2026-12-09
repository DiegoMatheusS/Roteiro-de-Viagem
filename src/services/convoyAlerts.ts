/**
 * Alertas pessoais do comboio: o participante marca o que está acontecendo
 * com ele (abastecendo, problema no veículo...) e os outros veem um mini
 * ícone pulsando sobre o marcador dele no mapa. Módulo puro: também é usado
 * pelo servidor para validar o tipo enviado.
 */
export const CONVOY_ALERT_KINDS=['fuel','pause','vehicle','accident','food','restroom','traffic','help'] as const;
export type ConvoyAlertKind=typeof CONVOY_ALERT_KINDS[number];

/** Um alerta esquecido some sozinho depois deste tempo. */
export const CONVOY_ALERT_TTL_MS=2*60*60*1000;

type IconNode=readonly (readonly ['path',string]|readonly ['circle',number,number,number])[];
export interface ConvoyAlertInfo {
  id:ConvoyAlertKind;
  label:string;
  /** Texto curto para notificação: "Diego está abastecendo". */
  verb:string;
  color:string;
  icon:IconNode;
}

// Traços dos ícones Lucide (ISC) para desenhar o selo também fora do React.
export const CONVOY_ALERT_TYPES:readonly ConvoyAlertInfo[]=[
  {id:'fuel',label:'Abastecendo',verb:'está abastecendo',color:'#ea580c',icon:[
    ['path','M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5'],
    ['path','M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16'],['path','M2 21h13'],['path','M3 9h11']]},
  {id:'pause',label:'Fazendo uma pausa',verb:'está fazendo uma pausa',color:'#0369a1',icon:[
    ['path','M10 2v2'],['path','M14 2v2'],
    ['path','M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1'],['path','M6 2v2']]},
  {id:'vehicle',label:'Problema no veículo',verb:'está com problema no veículo',color:'#dc2626',icon:[
    ['path','M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z']]},
  {id:'accident',label:'Acidente',verb:'sofreu um acidente',color:'#991b1b',icon:[
    ['path','M7 18v-6a5 5 0 1 1 10 0v6'],['path','M5 21a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2z'],
    ['path','M21 12h1'],['path','M18.5 4.5 18 5'],['path','M2 12h1'],['path','M12 2v1'],['path','m4.929 4.929.707.707'],['path','M12 12v6']]},
  {id:'food',label:'Parada para comer',verb:'parou para comer',color:'#0d9488',icon:[
    ['path','M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2'],['path','M7 2v20'],
    ['path','M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7']]},
  {id:'restroom',label:'Parada para banheiro',verb:'parou para ir ao banheiro',color:'#7c3aed',icon:[
    ['path','M7 12h13a1 1 0 0 1 1 1 5 5 0 0 1-5 5h-.598a.5.5 0 0 0-.424.765l1.544 2.47a.5.5 0 0 1-.424.765H5.402a.5.5 0 0 1-.424-.765L7 18'],
    ['path','M8 18a5 5 0 0 1-5-5V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8']]},
  {id:'traffic',label:'Parado no trânsito',verb:'está parado no trânsito',color:'#ca8a04',icon:[
    ['path','M16.05 10.966a5 2.5 0 0 1-8.1 0'],
    ['path','m16.923 14.049 4.48 2.04a1 1 0 0 1 .001 1.831l-8.574 3.9a2 2 0 0 1-1.66 0l-8.574-3.91a1 1 0 0 1 0-1.83l4.484-2.04'],
    ['path','M16.949 14.14a5 2.5 0 1 1-9.9 0L10.063 3.5a2 2 0 0 1 3.874 0z'],['path','M9.194 6.57a5 2.5 0 0 0 5.61 0']]},
  {id:'help',label:'Preciso de ajuda',verb:'precisa de ajuda',color:'#be123c',icon:[
    ['circle',12,12,10],['path','m4.93 4.93 4.24 4.24'],['path','m14.83 9.17 4.24-4.24'],
    ['path','m14.83 14.83 4.24 4.24'],['path','m9.17 14.83-4.24 4.24'],['circle',12,12,4]]}
];

export const isConvoyAlertKind=(value:unknown):value is ConvoyAlertKind=>
  typeof value==='string'&&(CONVOY_ALERT_KINDS as readonly string[]).includes(value);
export const convoyAlertInfo=(kind:ConvoyAlertKind):ConvoyAlertInfo=>
  CONVOY_ALERT_TYPES.find(item=>item.id===kind)!;

/** Alerta ainda válido de um participante (ou null). */
export function activeConvoyAlert(person:{alert?:unknown;alertAt?:string}|null|undefined,now=Date.now()):ConvoyAlertKind|null {
  if(!person||!isConvoyAlertKind(person.alert)||!person.alertAt)return null;
  const at=Date.parse(person.alertAt);
  if(!Number.isFinite(at)||now-at>CONVOY_ALERT_TTL_MS||at-now>60000)return null;
  return person.alert;
}

/** SVG do ícone criado via DOM (sem HTML interpretado). */
export function convoyAlertSvg(kind:ConvoyAlertKind,size=14):SVGSVGElement {
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:String(size),height:String(size),fill:'none',
    stroke:'currentColor','stroke-width':'2.4','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
  for(const node of convoyAlertInfo(kind).icon){
    if(node[0]==='path'){const p=document.createElementNS(ns,'path');p.setAttribute('d',node[1]);svg.append(p);}
    else{const c=document.createElementNS(ns,'circle');c.setAttribute('cx',String(node[1]));c.setAttribute('cy',String(node[2]));c.setAttribute('r',String(node[3]));svg.append(c);}
  }
  return svg;
}

/** Selo pulsante (com círculos que se expandem) acima do marcador do participante. */
export function convoyAlertBadge(kind:ConvoyAlertKind):HTMLSpanElement {
  const info=convoyAlertInfo(kind),badge=document.createElement('span');
  badge.className='rdv-convoy-alert-badge';badge.dataset.alert=kind;
  badge.style.setProperty('--rdv-convoy-alert-color',info.color);
  badge.setAttribute('role','img');badge.setAttribute('aria-label',info.label);badge.title=info.label;
  for(const delay of [0,1]){const ring=document.createElement('span');ring.className='rdv-convoy-alert-ring';
    ring.style.animationDelay=`${delay*.9}s`;badge.append(ring);}
  const core=document.createElement('span');core.className='rdv-convoy-alert-core';core.append(convoyAlertSvg(kind,16));
  badge.append(core);return badge;
}

export interface ConvoyAlertEvent {key:string;participantId:string;name:string;kind:ConvoyAlertKind;at:string}
/**
 * Novos alertas de OUTROS participantes desde a última chamada. Na primeira
 * vez que um comboio é visto, só avisa o que foi marcado há pouco, para não
 * despejar alertas antigos ao abrir o app.
 */
export function createConvoyAlertTracker(freshMs=90_000){
  const seen=new Set<string>(),known=new Set<string>();
  return (convoyId:string,viewerId:string|undefined,people:readonly {id:string;name:string;alert?:unknown;alertAt?:string}[],now=Date.now()):ConvoyAlertEvent[]=>{
    const first=!known.has(convoyId);known.add(convoyId);
    const events:ConvoyAlertEvent[]=[];
    for(const person of people){
      const kind=activeConvoyAlert(person,now);
      if(!kind||person.id===viewerId)continue;
      const key=`${convoyId}:${person.id}:${kind}:${person.alertAt}`;
      if(seen.has(key))continue;seen.add(key);
      if(first&&now-Date.parse(person.alertAt!)>freshMs)continue;
      events.push({key,participantId:person.id,name:person.name.split(' ')[0]||'Alguém',kind,at:person.alertAt!});
    }
    return events;
  };
}
