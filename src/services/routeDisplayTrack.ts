import {projectRouteProgress} from './routeProgress';
import type {CameraPoint} from './mapCameraController';

/** Presentation-only geometry for the driving arrow: distances along the
 * verified road, the point at a distance, and a road direction that turns
 * gradually through a corner instead of snapping at its vertex. */
interface RouteMeasure{cumulative:Float64Array;total:number}
const METERS_PER_DEGREE=111_195;
const measures=new WeakMap<CameraPoint[],RouteMeasure>();
const segmentMeters=(a:CameraPoint,b:CameraPoint)=>{
  const lat=(a[0]+b[0])/2*Math.PI/180;
  return Math.hypot((b[0]-a[0])*METERS_PER_DEGREE,(b[1]-a[1])*METERS_PER_DEGREE*Math.cos(lat));
};
const finite=(point:CameraPoint|undefined)=>!!point&&Number.isFinite(point[0])&&Number.isFinite(point[1]);

function measure(path:CameraPoint[]):RouteMeasure{
  const cached=measures.get(path);
  if(cached&&cached.cumulative.length===path.length)return cached;
  const cumulative=new Float64Array(path.length);
  for(let i=1;i<path.length;i++){
    const length=finite(path[i-1])&&finite(path[i])?segmentMeters(path[i-1],path[i]):0;
    cumulative[i]=cumulative[i-1]+(Number.isFinite(length)?length:0);
  }
  const result={cumulative,total:cumulative[path.length-1]??0};
  measures.set(path,result);
  return result;
}

export function routeLength(path:CameraPoint[]):number{return measure(path).total;}

export interface RouteLocation{along:number;offsetMeters:number}
/** Where a fix sits along the route, or null outside the route corridor
 * (a different road, a missed turn): the caller then shows raw GPS. */
export function locateOnRoute(path:CameraPoint[]|undefined,point:CameraPoint,travelledKm=0,totalKm=0,
  corridorMeters=15):RouteLocation|null{
  if(!path||path.length<2||!finite(point))return null;
  // Tight parallel tolerance: the corner belongs to the street being entered,
  // as in the road heading, not twenty meters later.
  const projection=projectRouteProgress(path,point,travelledKm,totalKm,{parallelToleranceMeters:2,progressWeightMeters:10});
  if(!projection)return null;
  const offsetMeters=segmentMeters(point,projection.projected);
  if(!Number.isFinite(offsetMeters)||offsetMeters>corridorMeters)return null;
  const {cumulative}=measure(path);
  const start=cumulative[projection.segmentStart],end=cumulative[projection.segmentStart+1]??start;
  return {along:start+(end-start)*projection.fraction,offsetMeters};
}

function indexAt(cumulative:Float64Array,along:number){
  let low=1,high=cumulative.length-1;
  while(low<high){const mid=(low+high)>>1;if(cumulative[mid]<along)low=mid+1;else high=mid;}
  return low;
}
export function pointAlongRoute(path:CameraPoint[],along:number):CameraPoint{
  const {cumulative,total}=measure(path);
  const s=Math.max(0,Math.min(total,along));
  const i=indexAt(cumulative,s);
  const a=path[i-1],b=path[i];
  const length=cumulative[i]-cumulative[i-1];
  const f=length>0?(s-cumulative[i-1])/length:0;
  return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
}

const bearing=(a:CameraPoint,b:CameraPoint)=>{
  const north=b[0]-a[0],east=(b[1]-a[1])*Math.cos((a[0]+b[0])/2*Math.PI/180);
  return Math.hypot(north,east)<1e-11?null:(Math.atan2(east,north)*180/Math.PI+360)%360;
};
/** Direction of the road around a distance. Within `windowMeters` of a
 * corner the result sweeps from the old street to the new one as the arrow
 * advances, so rotation and movement stay in step like in a car. */
export function routeHeadingAt(path:CameraPoint[],along:number,windowMeters=6):number|null{
  const {total}=measure(path);
  if(!(total>0))return null;
  const before=Math.max(0,along-windowMeters),after=Math.min(total,along+windowMeters);
  const chord=bearing(pointAlongRoute(path,before),pointAlongRoute(path,after));
  if(chord!==null)return chord;
  const i=indexAt(measure(path).cumulative,Math.max(0,Math.min(total,along)));
  return bearing(path[i-1],path[i]);
}
