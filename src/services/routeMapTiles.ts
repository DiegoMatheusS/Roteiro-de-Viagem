/** Tiles along a route, ordered from the start of the trip to the end.
 * Pure geometry: no storage and no network, so it is easy to test. */
export type RouteMapPoint=[number,number]; // [lat, lon]
export interface RouteMapTile {z:number;x:number;y:number;alongKm:number}

const EARTH_M=6371008.8;
const MAX_LAT=85.05112878;
function distanceMeters(a:RouteMapPoint,b:RouteMapPoint):number{
  const rad=Math.PI/180,dLat=(b[0]-a[0])*rad,dLon=(b[1]-a[1])*rad;
  const h=Math.sin(dLat/2)**2+Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(dLon/2)**2;
  return 2*EARTH_M*Math.asin(Math.min(1,Math.sqrt(h)));
}
function tileX(lon:number,z:number):number{
  const scale=2**z;
  return Math.max(0,Math.min(scale-1,Math.floor((lon+180)/360*scale)));
}
function tileY(lat:number,z:number):number{
  const clamped=Math.max(-MAX_LAT,Math.min(MAX_LAT,lat));
  const radians=clamped*Math.PI/180,scale=2**z;
  return Math.max(0,Math.min(scale-1,Math.floor((1-Math.asinh(Math.tan(radians))/Math.PI)/2*scale)));
}
const validPoint=(p:unknown):p is RouteMapPoint=>Array.isArray(p)&&p.length===2&&
  Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=90&&Math.abs(p[1])<=180;

/** Samples the route every `stepMeters`, keeping the distance from the start. */
export function sampleRoute(path:readonly RouteMapPoint[],stepMeters=150):{point:RouteMapPoint;alongKm:number}[]{
  const points=path.filter(validPoint);
  if(!points.length)return [];
  const out=[{point:points[0],alongKm:0}];
  let along=0;
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],length=distanceMeters(a,b);
    if(length<=0)continue;
    const pieces=Math.ceil(length/stepMeters);
    for(let k=1;k<=pieces;k++){
      const f=k/pieces;
      out.push({point:[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f],alongKm:(along+length*f)/1000});
    }
    along+=length;
  }
  return out;
}

/** Every tile the driver can see near the route, at the deepest zoom first
 * met along the way, each preceded by its not yet listed parent tiles. A
 * partial download therefore always covers the beginning of the trip. */
export function routeMapTiles(path:readonly RouteMapPoint[],options:{
  minZoom?:number;maxZoom?:number;bufferMeters?:number
}={}):RouteMapTile[]{
  const maxZoom=Math.max(0,Math.min(14,Math.floor(options.maxZoom??14)));
  const minZoom=Math.max(0,Math.min(maxZoom,Math.floor(options.minZoom??6)));
  const buffer=Math.max(0,options.bufferMeters??600);
  const seen=new Set<string>(),out:RouteMapTile[]=[];
  const add=(z:number,x:number,y:number,alongKm:number)=>{
    const key=`${z}/${x}/${y}`;
    if(seen.has(key))return;
    seen.add(key);
    // Parents first, so the overview of what was saved also works offline.
    if(z>minZoom)add(z-1,Math.floor(x/2),Math.floor(y/2),alongKm);
    out.push({z,x,y,alongKm:Number(alongKm.toFixed(3))});
  };
  for(const {point:[lat,lon],alongKm} of sampleRoute(path)){
    const dLat=buffer/111_195,dLon=buffer/(111_195*Math.max(0.05,Math.cos(lat*Math.PI/180)));
    const minX=tileX(lon-dLon,maxZoom),maxX=tileX(lon+dLon,maxZoom);
    const minY=tileY(lat+dLat,maxZoom),maxY=tileY(lat-dLat,maxZoom);
    // The tile under the car before its neighbours.
    add(maxZoom,tileX(lon,maxZoom),tileY(lat,maxZoom),alongKm);
    for(let x=minX;x<=maxX;x++)for(let y=minY;y<=maxY;y++)add(maxZoom,x,y,alongKm);
  }
  return out;
}

/** A short, stable id for a route geometry. Rerouting creates a new id. */
export function routeMapSignature(path:readonly RouteMapPoint[]):string{
  const points=path.filter(validPoint);
  let hash=2166136261;
  const step=Math.max(1,Math.floor(points.length/400));
  const feed=(value:number)=>{
    const text=value.toFixed(4);
    for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,16777619);}
  };
  for(let i=0;i<points.length;i+=step){feed(points[i][0]);feed(points[i][1]);}
  if(points.length){feed(points[points.length-1][0]);feed(points[points.length-1][1]);}
  feed(points.length);
  return (hash>>>0).toString(36);
}
