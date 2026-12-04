import React from 'react';
import {createRoot} from 'react-dom/client';
import {Map as MapLibreMap} from 'maplibre-gl';
import {InteractiveMap} from '../../src/components/InteractiveMap';
import {RouteOfflineMapControl} from '../../src/components/RouteOfflineMapControl';
import '../../src/index.css';
import '../../src/role-navigation-figma.css';
import 'leaflet/dist/leaflet.css';

// ~25 km heading east from São Paulo, then north.
const ROUTE:[number,number][]=[];
for(let i=0;i<=50;i++)ROUTE.push([-23.55,-46.63+i*0.004]);
for(let i=1;i<=25;i++)ROUTE.push([-23.55+i*0.004,-46.43]);
Object.assign(window,{__offlineRoute:ROUTE});
const originalJump=MapLibreMap.prototype.jumpTo;
MapLibreMap.prototype.jumpTo=function(...args){(window as any).__offlineMap=this;return originalJump.apply(this,args as never);};
const originalEase=MapLibreMap.prototype.easeTo;
MapLibreMap.prototype.easeTo=function(...args){(window as any).__offlineMap=this;return originalEase.apply(this,args as never);};

createRoot(document.getElementById('root')!).render(<div className="rdv-nav-figma-root" style={{position:'relative',width:390,height:720}}>
  <div style={{position:'absolute',inset:0}}><InteractiveMap navigationMode roadStyle routePath={ROUTE}
    destinationCoords={ROUTE.at(-1)} userLiveCoords={ROUTE[0]} userLastKnownCoords={ROUTE[0]}
    userGpsTimestamp={Date.now()} userGpsAccuracyMeters={6} showFuelStations={false} showPlaces={false}/></div>
  <div className="rdv-nav-extra-panel" style={{maxHeight:'none'}}>
    <RouteOfflineMapControl routeId="fixture:route" tripId="fixture" path={ROUTE}/>
  </div>
</div>);
