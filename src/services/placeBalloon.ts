import type {Place} from '../types/admin';
import type {FuelPrice,FuelStation} from '../types/fuel';
import type {PlaceRatingSummary} from '../types/placeFeedback';
import type {RoleVectorMarker} from './vectorPlaceData';
import {fuelApi} from './fuelApi';
import {PLACE_KINDS} from '../types/admin';
import {isLodgingKind,type LodgingRate} from '../types/lodgingRates';
import {placeIconKind} from './placeIconKind';
import {fuelBalloonRows,nightlyRateLabel} from './mapPriceLabels';
import '../role-place-balloon.css';

export interface RoleMarkerActions {
  onStation:(id:string,section:'prices'|'comments',mode?:'view'|'edit')=>void;
  onToll:(id:string,section:'prices'|'comments',place:Place|null)=>void;
  onPlace:(id:string,mode?:'edit-nightly-rate')=>void;
  onGoToPlace?:(place:RoleVectorMarker)=>void;
  onReport:(entry:RoleVectorMarker)=>void;
}
/** The renderer spans the map behind the planning sheet. Only its exposed area can show a popup. */
export function visibleMapBottom(container:HTMLElement):number {
  const map = container.closest('.leaflet-container') ?? container;
  const surface = map.closest('.rdv-flat-map, .rdv-explore-map');
  const sheet = surface?.parentElement?.querySelector(':scope > .rdv-figma-home-sheet, :scope > .rdv-explore-sheet');
  const bottom = map.getBoundingClientRect().bottom;
  return sheet?.getClientRects().length ? Math.min(bottom, sheet.getBoundingClientRect().top) : bottom;
}
export const placeBalloonSignature=(entry:RoleVectorMarker)=>JSON.stringify(entry);
const starPath='m12 2.5 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5L2.6 9.3l6.5-.9L12 2.5Z';
export function createRatingStars(summary:PlaceRatingSummary):HTMLElement{
  const row=document.createElement('div');row.className='role-place-rating';
  const average=summary.count>0&&Number.isFinite(summary.average)?Math.max(0,Math.min(5,summary.average!)):null;
  row.setAttribute('role','img');
  row.setAttribute('aria-label',average===null?'Sem avaliações':`Avaliação ${average.toFixed(1).replace('.',',')} de 5, ${summary.count} avaliações`);
  const stars=document.createElement('span');stars.className='role-place-stars';stars.setAttribute('aria-hidden','true');
  for(let i=0;i<5;i++){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','20');svg.setAttribute('height','20');
    const empty=document.createElementNS(svg.namespaceURI,'path');empty.setAttribute('d',starPath);empty.setAttribute('class','role-star-empty');svg.append(empty);
    const fill=empty.cloneNode() as SVGPathElement;fill.setAttribute('class','role-star-filled');
    const fraction=Math.max(0,Math.min(1,(average??0)-i));
    fill.style.clipPath=`inset(0 ${100-fraction*100}% 0 0)`;svg.append(fill);stars.append(svg);
  }
  const text=document.createElement('span');text.textContent=average===null?'Sem avaliações':`${average.toFixed(1).replace('.',',')} (${summary.count})`;
  row.append(stars,text);return row;
}

/** One selected, coordinate-anchored balloon. No user content is parsed as HTML. */
export function createPlaceBalloon(entry:RoleVectorMarker,actions:RoleMarkerActions,close:()=>void){
  const abort=new AbortController();let disposed=false;
  const element=document.createElement('section');element.className='role-place-balloon';
  element.setAttribute('aria-label',`Detalhes de ${entry.name}`);
  const catalogAddress=entry.kind==='place'?entry.catalogAddress:undefined;
  const lodging=entry.kind==='place'&&catalogAddress===undefined&&isLodgingKind(entry.category);
  // O título é informativo: tocar no nome não abre modais nem altera a navegação.
  const heading=document.createElement('h3');heading.className='role-place-balloon-name';
  heading.textContent=entry.name;
  element.append(heading);
  const priceList=document.createElement('dl');priceList.className='role-place-balloon-prices';
  priceList.setAttribute('aria-label','Preços por combustível');
  const renderPrices=(prices:readonly FuelPrice[],state:'ready'|'loading'|'error'='ready')=>{
    priceList.replaceChildren();
    for(const row of fuelBalloonRows(prices)){
      const wrap=document.createElement('div'),label=document.createElement('dt'),value=document.createElement('dd');
      label.textContent=row.shortLabel;label.title=row.label;
      label.setAttribute('aria-label',row.label);
      const completeValue=row.value??(state==='loading'?'Carregando':state==='error'?'Indisponível':'Não informado');
      value.textContent=row.value?row.value.replace(/\/(?:L|m³)$/,''):(state==='loading'?'…':state==='error'?'N/D':'—');
      value.title=completeValue;
      value.setAttribute('aria-label',`${row.label}: ${completeValue}`);
      wrap.append(label,value);priceList.append(wrap);
    }
  };
  if(entry.kind==='fuel'){
    renderPrices(entry.prices??[],'loading');element.append(priceList);
    void fuelApi<FuelStation>(`/stations/${encodeURIComponent(entry.id)}`,{signal:abort.signal}).then(station=>{
      if(!disposed)renderPrices(Array.isArray(station.prices)?station.prices:[]);
    }).catch(()=>{if(!disposed)renderPrices(entry.prices??[],'error');});
  }else{
    const category=document.createElement('p');category.className='role-place-balloon-category';
    category.textContent=entry.kind==='toll'?(entry.priceLabel||'Tarifa não informada'):
      catalogAddress||PLACE_KINDS.find(kind=>kind.id===placeIconKind(entry.category,entry.name))?.label||'Estabelecimento';element.append(category);
    if(lodging){
      category.textContent='Carregando diária…';
      void fuelApi<{rate:LodgingRate|null}>(`/places/${encodeURIComponent(entry.id)}/nightly-rate`,{signal:abort.signal})
        .then(({rate})=>{
          if(!disposed)category.textContent=rate?`Diária · ${nightlyRateLabel(rate.price)}`:'Diária não informada';
        }).catch(()=>{if(!disposed)category.textContent='Diária indisponível';});
    }
  }
  if(catalogAddress===undefined){
    const rating=document.createElement('div');
    rating.append(createRatingStars({average:null,count:0}));element.prepend(rating);
    void fuelApi<PlaceRatingSummary>(`/places/${encodeURIComponent(entry.id)}/feedback`,{signal:abort.signal}).then(summary=>{
      if(!disposed)rating.replaceChildren(createRatingStars(summary));
    }).catch(()=>{
      if(disposed)return;
      rating.replaceChildren();const status=document.createElement('span');status.className='role-place-rating';
      status.textContent='Avaliações indisponíveis';rating.append(status);
    });
  }
  const footer=document.createElement('div');footer.className='role-place-balloon-actions';
  // "Ir" é a única ação que inicia uma rota. Quando este mapa não possui
  // fluxo de navegação (ex.: prévia somente leitura), não mostramos um botão sem efeito.
  if(actions.onGoToPlace){
    const go=document.createElement('button');go.type='button';
    go.className='role-place-balloon-go';go.textContent='Ir';
    go.setAttribute('aria-label',`Ir para ${entry.name}`);
    go.addEventListener('click',()=>{close();actions.onGoToPlace?.(entry);});
    footer.append(go);
  }
  if(entry.kind==='fuel'||entry.kind==='toll'||lodging){
    const contribute=document.createElement('button');contribute.type='button';
    contribute.className='role-place-balloon-contribute';
    contribute.textContent=entry.kind==='fuel'?'Indicar preço':entry.kind==='toll'?'Indicar tarifa':'Indicar diária';
    contribute.addEventListener('click',()=>{close();if(entry.kind==='fuel')actions.onStation(entry.id,'prices','edit');
      else if(entry.kind==='toll')actions.onToll(entry.id,'prices',entry.place);
      else actions.onPlace(entry.id,'edit-nightly-rate');});
    footer.append(contribute);
  }
  if(catalogAddress===undefined){
    const details=document.createElement('button');details.type='button';
    details.className='role-place-balloon-details';details.textContent='Ver detalhes';
    details.addEventListener('click',()=>{
      close();
      if(entry.kind==='fuel')actions.onStation(entry.id,'prices');
      else if(entry.kind==='toll')actions.onToll(entry.id,'prices',entry.place);
      else actions.onPlace(entry.id);
    });
    footer.append(details);
    const info=document.createElement('button');info.type='button';info.className='role-place-balloon-info';
    info.setAttribute('aria-label','Avaliar ou informar problema no estabelecimento');
    const glyph=document.createElement('span');glyph.setAttribute('aria-hidden','true');glyph.textContent='i';info.append(glyph);
    info.addEventListener('click',()=>{close();actions.onReport(entry);});footer.append(info);
  }
  if(footer.childElementCount)element.append(footer);
  for(const type of ['click','dblclick','pointerdown','mousedown','touchstart','wheel'] as const)
    element.addEventListener(type,event=>event.stopPropagation(),{passive:true});
  return {element,dispose(){disposed=true;abort.abort();}};
}
