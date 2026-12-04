import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Map as MapLibreMap,Marker} from 'maplibre-gl';
import {InteractiveMap} from '../../src/components/InteractiveMap';
import '../../src/index.css';
import 'leaflet/dist/leaflet.css';

// A city drive: straight street, 90° right corner, avenue that bends 70°
// through many short vertices, a 45° left fork and a final 90° left corner.
const ORIGIN:[number,number]=[-23.55,-46.63];
const M_LAT=111_195,M_LON=111_195*Math.cos(ORIGIN[0]*Math.PI/180);
const toLatLon=(north:number,east:number):[number,number]=>[ORIGIN[0]+north/M_LAT,ORIGIN[1]+east/M_LON];
function buildRoute(){
  const meters:[number,number][]=[[0,0]];
  let heading=0;
  const go=(distance:number,step=distance)=>{
    for(let done=step;done<=distance+1e-9;done+=step){
      const [n,e]=meters.at(-1)!;
      meters.push([n+step*Math.cos(heading*Math.PI/180),e+step*Math.sin(heading*Math.PI/180)]);
    }
  };
  const bend=(degrees:number,length:number,pieces:number)=>{
    for(let i=0;i<pieces;i++){heading+=degrees/pieces;go(length/pieces);}
  };
  go(160);heading=90;go(180);bend(70,140,14);go(120);heading-=45;go(110);heading-=90;go(150);
  return meters.map(([n,e])=>toLatLon(n,e));
}
export const DRIVE_ROUTE=buildRoute();
Object.assign(window,{__driveRoute:DRIVE_ROUTE,__driveOrigin:ORIGIN});

// Expose the native map and the live marker's displayed coordinate.
const originalEase=MapLibreMap.prototype.easeTo;
MapLibreMap.prototype.easeTo=function(...args){(window as any).__driveMap=this;return originalEase.apply(this,args as never);};
const originalJump=MapLibreMap.prototype.jumpTo;
MapLibreMap.prototype.jumpTo=function(...args){(window as any).__driveMap=this;return originalJump.apply(this,args as never);};
const originalSet=Marker.prototype.setLngLat;
Marker.prototype.setLngLat=function(lngLat){
  const result=originalSet.call(this,lngLat);
  if(this.getElement().classList.contains('user-live-marker'))(window as any).__driveMarker=this.getLngLat();
  return result;
};

function Fixture(){
  const [fix,setFix]=useState({lat:ORIGIN[0],lon:ORIGIN[1],timestamp:10000,speed:0,heading:0,accuracy:6});
  useEffect(()=>{Object.assign(window,{__drive:{setFix}});},[]);
  return <div style={{width:390,height:720}}><InteractiveMap navigationMode roadStyle
    routePath={DRIVE_ROUTE} destinationCoords={DRIVE_ROUTE.at(-1)} userLiveCoords={[fix.lat,fix.lon]}
    userLastKnownCoords={[fix.lat,fix.lon]} userGpsTimestamp={fix.timestamp} userGpsAccuracyMeters={fix.accuracy}
    userSpeedMetersPerSecond={fix.speed} userHeadingDegrees={fix.heading}
    showFuelStations={false} showPlaces={false}/></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
