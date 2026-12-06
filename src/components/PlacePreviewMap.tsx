import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type L from 'leaflet';

export interface PlacePreviewPoint {
  label:string;
  coords:[number,number];
  /** Short text inside the pin, such as "1" for the first stop. Destination pins leave it empty. */
  badge?:string;
}

const validPoint=(point:PlacePreviewPoint)=>point.coords.length===2&&point.coords.every(Number.isFinite)&&
  Math.abs(point.coords[0])<=90&&Math.abs(point.coords[1])<=180;

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));

/** Read-only map preview of a searched place (and the route stops picked so far),
 * so the user can check the result before calculating the route. */
export function PlacePreviewMap({title,points,onClose}:{title:string;points:PlacePreviewPoint[];onClose:()=>void}) {
  const container=useRef<HTMLDivElement|null>(null);
  const [error,setError]=useState('');
  const shown=points.filter(validPoint);
  const key=shown.map(point=>`${point.coords[0]},${point.coords[1]},${point.badge??''}`).join(';');
  useEffect(()=>{
    if(!shown.length||!container.current)return;
    let disposed=false;
    let map:L.Map|null=null;
    let resize:ReturnType<typeof setTimeout>|undefined;
    // Leaflet only loads in the browser: Node tests have no window.
    void import('leaflet').then(({default:leaflet})=>{
      if(disposed||!container.current)return;
      const active=leaflet.map(container.current,{zoomControl:true});
      map=active;
      // Same look as the app's main map ("Ruas (Rolê)": MapLibre + OpenFreeMap with the RUAVO palette);
      // plain OpenStreetMap tiles only when vector maps can't render here.
      const raster=()=>{if(!disposed)leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
        attribution:'© OpenStreetMap contributors',maxZoom:19
      }).addTo(active);};
      void import('../services/mapLibreBridge').then(({canRenderVectorMap,createRoleVectorLayer,applyRoleVectorPalette})=>{
        if(disposed)return;
        if(!canRenderVectorMap()){raster();return;}
        const vector=createRoleVectorLayer('light');
        let loaded=false;
        const fallback=()=>{if(disposed||loaded)return;active.removeLayer(vector);raster();};
        vector.addTo(active);
        active.attributionControl?.addAttribution('© OpenFreeMap © OpenStreetMap contributors');
        const gl=vector.getMaplibreMap();
        gl.once('load',()=>{if(disposed)return;loaded=true;applyRoleVectorPalette(gl,'light');});
        gl.on('error',()=>{if(!loaded)fallback();});
        setTimeout(fallback,12000);
      }).catch(raster);
      shown.forEach(point=>{
        const icon=leaflet.divIcon({className:'ruavo-place-preview-pin',iconSize:[34,34],iconAnchor:[17,34],
          html:`<span style="display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${point.badge?'#047857':'#2563eb'};border:3px solid #fff;box-shadow:0 3px 6px #0f172a60"><b style="transform:rotate(45deg);color:#fff;font:700 13px system-ui">${escapeHtml(point.badge??'')}</b></span>`});
        leaflet.marker(point.coords,{icon,title:point.label,alt:point.label}).addTo(active).bindTooltip(escapeHtml(point.label));
      });
      if(shown.length===1)active.setView(shown[0].coords,16);
      else active.fitBounds(leaflet.latLngBounds(shown.map(point=>point.coords)),{padding:[40,40],maxZoom:16});
      resize=setTimeout(()=>active.invalidateSize(),100);
    }).catch(()=>{if(!disposed)setError('Não foi possível abrir o mapa agora. Tente novamente.');});
    return ()=>{disposed=true;if(resize)clearTimeout(resize);map?.remove();};
  },[key]);

  return createPortal(
    <div className="fixed inset-0 z-[310] bg-slate-950/70 flex items-center justify-center p-3" role="presentation"
      onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
      <section role="dialog" aria-modal="true" aria-label="Ver no mapa"
        className="bg-white w-full max-w-xl rounded-2xl p-4 shadow-2xl space-y-3 max-h-[95dvh] overflow-y-auto">
        <header className="flex justify-between gap-3 items-center">
          <h2 className="font-extrabold text-lg text-slate-900 break-words min-w-0">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Fechar mapa" className="rounded-lg border px-3 py-2 font-bold shrink-0">Fechar</button>
        </header>
        {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
        {shown.length?<div ref={container} className="w-full rounded-xl overflow-hidden border border-slate-200" style={{height:'min(55dvh,420px)'}}
          data-testid="place-preview-map" aria-label="Mapa com o local escolhido"/>:
          <p className="text-sm text-slate-700">Escolha um local na busca para ver no mapa.</p>}
        {shown.length>1&&<ol className="text-xs text-slate-700 space-y-1">{shown.map((point,index)=><li key={index}>
          <strong>{point.badge?`Parada ${point.badge}`:'Destino'}:</strong> {point.label}</li>)}</ol>}
      </section>
    </div>,document.body);
}
