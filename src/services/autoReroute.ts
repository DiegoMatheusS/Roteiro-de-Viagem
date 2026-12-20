import { routeAvoidRequest } from './drivingPreferences';
import { ROAD_CLOSED_CODE } from './roadClosures';
import type { DeviceLocation } from './locationService';
import type { NavigationManeuver, TripPlan } from '../types';
import type { MandatoryStop } from '../types/itinerary';
import { isFreshGpsFix } from './gpsFreshness';
import { distanceBetweenKm } from './gpsTracking';
import { FuelApiError, fuelApi } from './fuelApi';
import { sampleRoutePath } from '../types/itinerary';

type Coordinates=[number,number];

export const OFF_ROUTE_MIN_FIXES=3;
/** Sustained-offset confirmation: three fixes spanning two seconds. With
 * the tolerance below, a wrong turn is confirmed within ~6 s of leaving
 * the line, so the request itself is what the driver waits for. */
export const OFF_ROUTE_CONFIRM_MS=2000;
/** A turn into another street (course clearly across the route) is confirmed
 * by two consecutive accurate fixes instead of waiting to drift far away.
 * The Android GPS delivers one fix per second, so in practice this is two
 * fixes one second apart; 500 ms only lets a faster source confirm sooner. */
export const OFF_ROUTE_FAST_CONFIRM_MS=500;
/** Minimum distance from the line for the fast rule with a precise fix. */
export const OFF_ROUTE_FAST_MIN_METERS=18;
/** Minimum spacing between two road requests. Short enough that a second
 * wrong turn right after a recalculation is still caught in a city, and
 * well under the route-adjust API limit (15 per minute per IP, shared with
 * the map handle and with other phones behind the same carrier IP). */
export const REROUTE_COOLDOWN_MS=8000;
/** Longest wait between requests after repeated failures. */
export const REROUTE_MAX_BACKOFF_MS=60000;

export interface ReroutedNavigation {
  originCoords:Coordinates;
  routePath:Coordinates[];
  routeSteps:NavigationManeuver[];
  distanceKm:number;
  drivingMinutes:number;
  trackedAtKm:number;
  updatedAt:string;
  /** Every outstanding stop the router confirmed in the new trip geometry. */
  remainingStopIds?:string[];
  /** An imported local road graph supplied the geometry; no live traffic/turn directions. */
  source?:'offline-graph';
  /** Pass-through points (scenic stop, circuit waypoints) still ahead on this route. */
  remainingWaypoints?:Coordinates[];
}
export interface OffRouteState {
  lastTimestamp:number;
  previousCoords:Coordinates|null;
  outsideSince:number|null;
  outsideCount:number;
  firstOutside:Coordinates|null;
  lastAttemptAt:number;
  /** Fixes heading across the route, far enough from it (fast confirmation). */
  crossingSince?:number|null;
  crossingCount?:number;
  /** Metres along the current path of the last fix that was on the route. */
  progressMeters?:number|null;
  /** Course of the previous fix-to-fix displacement (no GPS bearing). */
  motionCourse?:number|null;
  /** Fixes driving against the route direction (contramão / U-turn). */
  wrongWaySince?:number|null;
  wrongWayCount?:number;
  wrongWayStartAlong?:number|null;
}
export const initialOffRouteState=():OffRouteState=>({
  lastTimestamp:0,previousCoords:null,outsideSince:null,outsideCount:0,
  firstOutside:null,lastAttemptAt:0,crossingSince:null,crossingCount:0,progressMeters:null,
  motionCourse:null,wrongWaySince:null,wrongWayCount:0,wrongWayStartAlong:null
});
const resetWrongWay={wrongWaySince:null,wrongWayCount:0,wrongWayStartAlong:null};
const resetOutside={outsideSince:null,outsideCount:0,firstOutside:null,crossingSince:null,crossingCount:0,...resetWrongWay};
const coordsValid=(coords:unknown):coords is Coordinates=>
  Array.isArray(coords)&&coords.length===2&&coords.every(Number.isFinite)&&
  Math.abs(coords[0])<=90&&Math.abs(coords[1])<=180;

export function eligibleDirectReroute(trip:TripPlan):boolean {
  return (trip.routingSource==='OSRM'||trip.routingSource==='offline-graph') && !trip.isCircular && trip.routePath.length>=2 &&
    coordsValid(trip.destinationCoords) &&
    (!trip.waypointOrder||trip.waypointOrder.length<=2) &&
    !trip.editedWaypoint && trip.stops.length===0 &&
    (trip.manualStops?.length||0)===0 &&
    (trip.acceptedSuggestions?.length||0)===0;
}


/** A route is never silently changed into a shortcut to the destination.
 * Preserve verified, ordered stops; any incomplete/ambiguous stop data is a
 * reason to keep the original path rather than guess. */
export const MAX_AUTOMATIC_STOPS=6;
export function orderedRerouteStops(trip:TripPlan):MandatoryStop[]|null {
  const mandatory=trip.manualStops||[];
  const suggested=trip.acceptedSuggestions||[];
  const total=mandatory.length+suggested.length;
  if(total===0)return trip.stops.length===0 ? [] : null;
  if(total>MAX_AUTOMATIC_STOPS || mandatory.length>12 ||
     suggested.length>8 || trip.editedWaypoint || trip.isCircular)return null;
  const ordered:MandatoryStop[]=[];
  const add=(stop:MandatoryStop)=>{
    if(!stop||typeof stop.id!=='string'||stop.id.length<1||stop.id.length>80||
       !stop.location||typeof stop.location.id!=='string'||
       !stop.location.id||!coordsValid(stop.location.coords)||
       !Number.isInteger(stop.stayMinutes)||stop.stayMinutes<0||
       stop.stayMinutes>1440)return false;
    ordered.push({id:stop.id,location:stop.location,stayMinutes:stop.stayMinutes});
    return true;
  };
  const before=suggested.filter(stop=>stop.afterIndex===-1);
  if(before.some(stop=>!add(stop)))return null;
  for(let i=0;i<mandatory.length;i++){
    if(!add(mandatory[i]))return null;
    if(suggested.filter(stop=>stop.afterIndex===i).some(stop=>!add(stop)))return null;
  }
  if(!mandatory.length&&suggested.filter(stop=>stop.afterIndex===0).some(stop=>!add(stop)))return null;
  if(ordered.length!==total || new Set(ordered.map(stop=>stop.id)).size!==total ||
     trip.stops.length!==total ||
     trip.stops.some((stop,index)=>stop.id!==ordered[index].id))return null;
  // The route may have been manually reshaped independently of the itinerary.
  if(trip.waypointOrder?.length && trip.waypointOrder.length!==total+2)return null;
  return ordered;
}
export function remainingRerouteStops(trip:TripPlan):MandatoryStop[]|null {
  const ordered=orderedRerouteStops(trip);
  if(!ordered)return null;
  const visited=new Set([...(trip.navigationVisitedStopIds||[]),...(trip.navigationSkippedStopIds||[])]);
  return ordered.filter(stop=>!visited.has(stop.id));
}
export function eligibleAutomaticReroute(trip:TripPlan):boolean {
  if(!['OSRM','offline-graph'].includes(trip.routingSource||'')||trip.isCircular||trip.editedWaypoint||
     trip.routePath.length<2||!coordsValid(trip.destinationCoords))return false;
  const stops=orderedRerouteStops(trip);
  return stops!==null && (!stops.length
    ?(!trip.waypointOrder||trip.waypointOrder.length<=2)
    :true);
}
/** A new arrival changes the mandatory waypoint list. The previous line
 * stays visible for orientation, but must not supply turn-by-turn guidance
 * until a new OSRM route confirms every remaining stop. */
export function routeNeedsRefreshAfterStop(trip:TripPlan):boolean{
  if(!eligibleAutomaticReroute(trip) || !(trip.navigationVisitedStopIds?.length))return false;
  const remaining=remainingRerouteStops(trip);
  if(!remaining)return false;
  const current=trip.navigationReroute?.remainingStopIds;
  const expected=remaining.map(stop=>stop.id);
  return !current || current.length!==expected.length ||
    current.some((id,i)=>id!==expected[i]);
}

export function isReliableStopRefreshFix(fix:DeviceLocation|null,now=Date.now()):boolean{
  return !!fix&&isFreshGpsFix(fix.timestamp,now)&&coordsValid(fix.coords)&&
    Number.isFinite(fix.accuracyMeters)&&fix.accuracyMeters>=0&&fix.accuracyMeters<=40;
}

/** An OSRM response can arrive after the driver has lost GPS signal. Do not
 * replace the visible route unless the latest fix is still fresh, accurate
 * and reasonably close to the coordinates used for the request. */
export function canApplyRerouteFromLatestGps(
  latest:DeviceLocation|null,origin:Coordinates,now=Date.now(),
  routePath?:readonly Coordinates[]
):boolean{
  if(!isReliableStopRefreshFix(latest,now)||!coordsValid(origin))return false;
  if(distanceBetweenKm(latest!.coords,origin)<=.35)return true;
  // A slow mobile connection can answer after the car has driven past the
  // request origin. If the driver is already on the new road line, the route
  // is still right: install it instead of discarding every slow answer.
  return !!routePath&&routePath.length>=2&&
    distanceToRouteMeters(latest!.coords,routePath)<=Math.max(40,latest!.accuracyMeters+25);
}

/** Skip/confirm controls are designed for parked, precise GPS only. Do not
 * enable an interactive navigation change on unreliable speed/location. */
export function canEditStopsWhileStationary(fix:DeviceLocation|null,now=Date.now()):boolean{
  return !!fix&&isFreshGpsFix(fix.timestamp,now)&&coordsValid(fix.coords)&&
    Number.isFinite(fix.accuracyMeters)&&fix.accuracyMeters>=0&&fix.accuracyMeters<=35&&
    typeof fix.speedMetersPerSecond==='number'&&
    Number.isFinite(fix.speedMetersPerSecond)&&fix.speedMetersPerSecond>=0&&
    fix.speedMetersPerSecond<=1.4;
}
export function canConfirmStopManually(trip:TripPlan,stopId:string,
  fix:DeviceLocation|null,now=Date.now()):boolean{
  if(!canEditStopsWhileStationary(fix,now))return false;
  const next=remainingRerouteStops(trip)?.[0];
  return !!next&&next.id===stopId&&
    distanceBetweenKm(fix!.coords,next.location.coords!)*1000<=60;
}

/** At least three stationary, accurate GPS fixes across four seconds are
 * required: simply driving past a place cannot complete a planned stop. */
export interface StopArrivalState {
  candidateId:string|null;sinceMs:number;count:number;lastTimestamp:number;
}
export const initialStopArrivalState=():StopArrivalState=>({
  candidateId:null,sinceMs:0,count:0,lastTimestamp:0
});
export function confirmStopArrival(state:StopArrivalState,trip:TripPlan,
  fix:DeviceLocation|null,now=Date.now()
):{state:StopArrivalState;visitedId:string|null}{
  const remaining=remainingRerouteStops(trip);
  const next=remaining?.[0];
  if(!next||!fix||!isFreshGpsFix(fix.timestamp,now)||
    !coordsValid(fix.coords)||!Number.isFinite(fix.accuracyMeters)||
    fix.accuracyMeters<0||fix.accuracyMeters>25 ||
    typeof fix.speedMetersPerSecond!=='number'||
    !Number.isFinite(fix.speedMetersPerSecond)||
    fix.speedMetersPerSecond<0||fix.speedMetersPerSecond>1.4||
    distanceBetweenKm(fix.coords,next.location.coords!)*1000>50){
    return {state:initialStopArrivalState(),visitedId:null};
  }
  if(fix.timestamp<=state.lastTimestamp)
    return {state,visitedId:null};
  const same=state.candidateId===next.id;
  const sinceMs=same?state.sinceMs:fix.timestamp;
  const count=same?state.count+1:1;
  const updated={candidateId:next.id,sinceMs,count,lastTimestamp:fix.timestamp};
  if(count>=3 && fix.timestamp-sinceMs>=4000)
    return {state:initialStopArrivalState(),visitedId:next.id};
  return {state:updated,visitedId:null};
}

/** True minimum to every *road segment*, not the nearest route vertex:
 * sparse geometry on a long highway must not cause false recalculation. */
export function distanceToRouteMeters(point:Coordinates,path:readonly Coordinates[]):number {
  if(!coordsValid(point)||path.length<2)return Infinity;
  const latScale=111195,lonScale=latScale*Math.max(0.1,Math.cos(point[0]*Math.PI/180));
  let closest=Infinity;
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i];
    if(!coordsValid(a)||!coordsValid(b))continue;
    const ax=(a[1]-point[1])*lonScale,ay=(a[0]-point[0])*latScale;
    const dx=(b[1]-a[1])*lonScale,dy=(b[0]-a[0])*latScale;
    const length=dx*dx+dy*dy;
    const t=length>0?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/length)):0;
    closest=Math.min(closest,Math.hypot(ax+t*dx,ay+t*dy));
  }
  return closest;
}

/** How far from the line counts as off route, scaled by GPS accuracy:
 * 40 m with a precise fix (a parallel street one block away already
 * counts), up to 100 m when accuracy is at the 40 m reliability limit.
 * The old 75-140 m corridor meant a parallel street 50 m away never
 * triggered a recalculation at all. */
export function offRouteToleranceMeters(accuracyMeters:number):number{
  return Math.min(100,Math.max(40,accuracyMeters*2+20));
}
/** Clearly away from the route (the old corridor): confirmed in ~2 s. Between
 * offRouteToleranceMeters and this, the car may be one block over, on the
 * other carriageway of a divided avenue (Marginais, local x expressa) or just
 * seeing GPS reflections between tall buildings, so that band needs a precise
 * fix held longer (OFF_ROUTE_NEAR_*) before asking for a new route. */
export function offRouteFarToleranceMeters(accuracyMeters:number):number{
  return Math.min(140,Math.max(75,accuracyMeters*2+40));
}
/** Near band (40-75 m): only with fixes this precise... */
export const OFF_ROUTE_NEAR_MAX_ACCURACY=15;
/** ...held for this long, over this many fixes, with this much real motion. */
export const OFF_ROUTE_NEAR_CONFIRM_MS=4000;
export const OFF_ROUTE_NEAR_MIN_FIXES=5;
export const OFF_ROUTE_NEAR_MIN_DISPLACEMENT_M=25;
export function isGpsOutsideRouteCorridor(fix:DeviceLocation|null,
  path:readonly Coordinates[],now=Date.now()):boolean{
  if(!fix||!coordsValid(fix.coords)||!isFreshGpsFix(fix.timestamp,now)||
     !Number.isFinite(fix.accuracyMeters)||fix.accuracyMeters<0||
     fix.accuracyMeters>40)return false;
  return distanceToRouteMeters(fix.coords,path)>offRouteToleranceMeters(fix.accuracyMeters);
}

export interface RouteProjection{alongMeters:number;distanceMeters:number;bearingDegrees:number}
/** Nearest point of the path. Where the road passes the same place twice
 * (loops, out-and-back circuits) the passage at or after fromAlong wins. */
export function projectOnRoute(point:Coordinates,path:readonly Coordinates[],
  fromAlong:number|null=null):RouteProjection|null{
  if(!coordsValid(point)||path.length<2)return null;
  const latScale=111195,lonScale=latScale*Math.max(0.1,Math.cos(point[0]*Math.PI/180));
  let along=0;
  let best:RouteProjection|null=null;
  const candidates:{projection:RouteProjection;segmentEnd:number}[]=[];
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i];
    if(!coordsValid(a)||!coordsValid(b))continue;
    const ax=(a[1]-point[1])*lonScale,ay=(a[0]-point[0])*latScale;
    const dx=(b[1]-a[1])*lonScale,dy=(b[0]-a[0])*latScale;
    const lengthSq=dx*dx+dy*dy,length=Math.sqrt(lengthSq);
    const t=lengthSq>0?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/lengthSq)):0;
    const projection={alongMeters:along+t*length,distanceMeters:Math.hypot(ax+t*dx,ay+t*dy),
      bearingDegrees:(Math.atan2(dx,dy)*180/Math.PI+360)%360};
    if(length>0||!best){
      if(!best||projection.distanceMeters<best.distanceMeters)best=projection;
      if(fromAlong!==null)candidates.push({projection,segmentEnd:along+length});
    }
    along+=length;
  }
  if(!best||fromAlong===null||best.alongMeters>=fromAlong-50)return best;
  // The closest passage is behind the known progress: a later passage of the
  // same place that is about as close is where the driver really is.
  let ahead:RouteProjection|null=null;
  for(const {projection,segmentEnd} of candidates){
    if(segmentEnd<fromAlong-50||projection.distanceMeters>best.distanceMeters+25)continue;
    if(!ahead||projection.distanceMeters<ahead.distanceMeters)ahead=projection;
  }
  return ahead??best;
}
const angleBetween=(a:number,b:number)=>{const d=Math.abs(((a-b)%360+360)%360);return d>180?360-d:d;};
const gpsCourse=(fix:DeviceLocation):number|null=>
  typeof fix.headingDegrees==='number'&&Number.isFinite(fix.headingDegrees)&&
  typeof fix.speedMetersPerSecond==='number'&&fix.speedMetersPerSecond>=2?fix.headingDegrees:null;
/** Course of travel between two consecutive fixes, for devices/providers that
 * do not report a GPS bearing. Only over a real displacement (>= 6 m and
 * most of the reported accuracy), so standing still gives no course. */
const displacementCourse=(from:Coordinates|null,fix:DeviceLocation,seconds:number,jumpMeters:number):number|null=>{
  if(!from||seconds<=0||seconds>3||jumpMeters<Math.max(6,fix.accuracyMeters*0.6))return null;
  if(typeof fix.speedMetersPerSecond==='number'&&fix.speedMetersPerSecond<2)return null;
  const latScale=111195,lonScale=latScale*Math.max(0.1,Math.cos(fix.coords[0]*Math.PI/180));
  const dx=(fix.coords[1]-from[1])*lonScale,dy=(fix.coords[0]-from[0])*latScale;
  return (Math.atan2(dx,dy)*180/Math.PI+360)%360;
};

/** Course to start a recalculated route with: GPS bearing while moving, else
 * the last steady fix-to-fix course, else none (the router chooses). */
export function carCourse(fix:DeviceLocation,motionCourse:number|null):number|null{
  return gpsCourse(fix)??motionCourse;
}

/** Driving against the route on the same road (contramão, U-turn, wrong
 * carriageway in the opposite direction): the car stays on the line, so the
 * distance rules never fire until the road splits away. Confirmed by three
 * fixes over two seconds, moving at 3 m/s+, course 150°+ against the route,
 * while the progress along the route goes 15 m backwards. */
export const WRONG_WAY_MIN_FIXES=3;
export const WRONG_WAY_CONFIRM_MS=2000;
export const WRONG_WAY_MIN_BACKTRACK_M=15;
const WRONG_WAY_MIN_ANGLE=150;
/** Out-and-back routes pass the same road in both directions: a nearby
 * passage that agrees with the course means the driver is not against it. */
function nearbyPassageAgrees(point:Coordinates,path:readonly Coordinates[],course:number,radius:number):boolean{
  const latScale=111195,lonScale=latScale*Math.max(0.1,Math.cos(point[0]*Math.PI/180));
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i];
    if(!coordsValid(a)||!coordsValid(b))continue;
    const ax=(a[1]-point[1])*lonScale,ay=(a[0]-point[0])*latScale;
    const dx=(b[1]-a[1])*lonScale,dy=(b[0]-a[0])*latScale;
    const lengthSq=dx*dx+dy*dy;
    if(lengthSq<=0)continue;
    const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/lengthSq));
    if(Math.hypot(ax+t*dx,ay+t*dy)>radius)continue;
    if(angleBetween(course,(Math.atan2(dx,dy)*180/Math.PI+360)%360)<=60)return true;
  }
  return false;
}

/** Two ways to confirm the driver left the route, both within ~6 s of
 * the turn at city speed:
 *  - fast: two consecutive accurate fixes 18 m+ off the line (more with a
 *    worse accuracy) whose course crosses the route (>= 40°, so diagonal
 *    exits count too), half a second apart. The course is the GPS bearing
 *    or, without one, the fix-to-fix motion. A curve of the route itself
 *    keeps the car on the line, so it does not fire this.
 *  - sustained (no course, poor accuracy, parallel streets): 75-140 m
 *    away (scaled by accuracy) for three fixes over two seconds with real
 *    displacement, so parked GPS jitter never fires it. Closer than that
 *    (40-75 m, a parallel street one block over) it needs a precise fix
 *    (<= 15 m) for five fixes over four seconds and 25 m of motion: still
 *    within ~6 s, but GPS bouncing off buildings or the other carriageway
 *    of an avenue does not trigger a recalculation by itself.
 *  - wrong way: on the line but driving against it (see WRONG_WAY_*). */
export function evaluateOffRoute(
  state:OffRouteState,fix:DeviceLocation,path:readonly Coordinates[],now=Date.now()
):{state:OffRouteState;trigger:boolean;distanceMeters:number|null}{
  if(!coordsValid(fix.coords)||!isFreshGpsFix(fix.timestamp,now) ||
     !Number.isFinite(fix.accuracyMeters)||fix.accuracyMeters<0||fix.accuracyMeters>40 ||
     !Number.isFinite(fix.timestamp)||path.length<2){
    return {state:{...state,...resetOutside},trigger:false,distanceMeters:null};
  }
  if(fix.timestamp<=state.lastTimestamp)
    return {state,trigger:false,distanceMeters:null};
  const seconds=state.lastTimestamp?(fix.timestamp-state.lastTimestamp)/1000:0;
  const jump=state.previousCoords?distanceBetweenKm(state.previousCoords,fix.coords)*1000:0;
  const motion=displacementCourse(state.previousCoords,fix,seconds,jump);
  const base={...state,lastTimestamp:fix.timestamp,previousCoords:fix.coords,motionCourse:motion};
  // Ignore jumps / reacquired signal, not just inaccurate points.
  if((seconds>0&&seconds<=15&&jump/seconds>55) || (state.lastTimestamp&&seconds>15))
    return {state:{...base,...resetOutside},trigger:false,distanceMeters:null};
  const projection=projectOnRoute(fix.coords,path,state.progressMeters??null);
  if(!projection||!Number.isFinite(projection.distanceMeters))
    return {state:{...base,...resetOutside},trigger:false,distanceMeters:null};
  const distance=projection.distanceMeters;
  // Without a GPS bearing, the fix-to-fix course must agree with the previous
  // one: GPS jitter while parked points in random directions.
  const steadyMotion=motion!==null&&state.motionCourse!=null&&angleBetween(motion,state.motionCourse)<=35?motion:null;
  const course=gpsCourse(fix)??steadyMotion;
  const crossing=fix.accuracyMeters<=25&&course!==null&&
    distance>Math.max(OFF_ROUTE_FAST_MIN_METERS,fix.accuracyMeters+12)&&
    angleBetween(course,projection.bearingDegrees)>=40&&
    angleBetween(course,projection.bearingDegrees)<=150;
  const outside=distance>offRouteToleranceMeters(fix.accuracyMeters);
  const fastEnough=typeof fix.speedMetersPerSecond!=='number'||fix.speedMetersPerSecond>=3;
  const againstRoute=!outside&&!crossing&&fix.accuracyMeters<=25&&course!==null&&fastEnough&&
    angleBetween(course,projection.bearingDegrees)>=WRONG_WAY_MIN_ANGLE&&
    !nearbyPassageAgrees(fix.coords,path,course,Math.max(30,fix.accuracyMeters+15));
  if(againstRoute){
    const wrongWaySince=state.wrongWaySince??fix.timestamp;
    const wrongWayCount=(state.wrongWaySince==null?0:state.wrongWayCount||0)+1;
    const wrongWayStartAlong=state.wrongWayStartAlong??projection.alongMeters;
    const confirmedWrongWay=wrongWayCount>=WRONG_WAY_MIN_FIXES&&
      fix.timestamp-wrongWaySince>=WRONG_WAY_CONFIRM_MS&&
      wrongWayStartAlong-projection.alongMeters>=WRONG_WAY_MIN_BACKTRACK_M;
    if(confirmedWrongWay&&now-state.lastAttemptAt>=REROUTE_COOLDOWN_MS)
      return {state:{...base,...resetOutside,lastAttemptAt:now},trigger:true,distanceMeters:distance};
    // Progress is not moved backwards: the driver has not done that part again.
    return {state:{...base,outsideSince:null,outsideCount:0,firstOutside:null,crossingSince:null,crossingCount:0,
        wrongWaySince,wrongWayCount,wrongWayStartAlong},trigger:false,distanceMeters:distance};
  }
  if(!outside&&!crossing){
    const onRoad=distance<=Math.max(30,fix.accuracyMeters+15);
    return {state:{...base,...resetOutside,
        progressMeters:onRoad?projection.alongMeters:state.progressMeters??null},
      trigger:false,distanceMeters:distance};
  }
  const crossingSince=crossing?(state.crossingSince??fix.timestamp):null;
  const crossingCount=crossing?(state.crossingSince==null?0:state.crossingCount||0)+1:0;
  const fastConfirmed=crossing&&crossingCount>=2&&fix.timestamp-crossingSince!>=OFF_ROUTE_FAST_CONFIRM_MS;
  const since=outside?(state.outsideSince??fix.timestamp):null;
  const count=outside?(state.outsideSince===null?0:state.outsideCount)+1:0;
  const first=outside?(state.firstOutside??fix.coords):null;
  const displaced=first?distanceBetweenKm(first,fix.coords)*1000:0;
  const moving=fix.speedMetersPerSecond===null || fix.speedMetersPerSecond>=1;
  const far=distance>offRouteFarToleranceMeters(fix.accuracyMeters);
  const slowConfirmed=outside&&moving&&(far
    ? count>=OFF_ROUTE_MIN_FIXES&&fix.timestamp-since!>=OFF_ROUTE_CONFIRM_MS&&displaced>=15
    : fix.accuracyMeters<=OFF_ROUTE_NEAR_MAX_ACCURACY&&count>=OFF_ROUTE_NEAR_MIN_FIXES&&
      fix.timestamp-since!>=OFF_ROUTE_NEAR_CONFIRM_MS&&displaced>=OFF_ROUTE_NEAR_MIN_DISPLACEMENT_M);
  const confirmed=fastConfirmed||slowConfirmed;
  const fire=confirmed&&now-state.lastAttemptAt>=REROUTE_COOLDOWN_MS;
  if(fire)return {state:{...base,...resetOutside,lastAttemptAt:now},trigger:true,distanceMeters:distance};
  return {state:{...base,outsideSince:since,outsideCount:count,firstOutside:first,
      crossingSince,crossingCount},trigger:false,distanceMeters:distance};
}

/** Trips whose stops cannot be verified as an itinerary (scenic "Rota
 * turística", tourist circuits, routes adjusted on the map) are still
 * recalculated: through the pass-through points still ahead of the driver. */
export function eligibleWaypointReroute(trip:TripPlan):boolean{
  return ['OSRM','offline-graph'].includes(trip.routingSource||'')&&
    trip.routePath.length>=2&&coordsValid(trip.destinationCoords)&&
    !eligibleAutomaticReroute(trip);
}
export function canAutoReroute(trip:TripPlan):boolean{
  return eligibleAutomaticReroute(trip)||eligibleWaypointReroute(trip);
}
export const MAX_REROUTE_WAYPOINTS=6;
/** Pass-through points not yet reached, in route order. */
export function pendingRouteWaypoints(trip:TripPlan,path:readonly Coordinates[],
  progressMeters:number|null,position:Coordinates):Coordinates[]{
  const destination=trip.destinationCoords;
  let candidates:Coordinates[];
  if(trip.navigationReroute?.remainingWaypoints)candidates=trip.navigationReroute.remainingWaypoints;
  else{
    candidates=(trip.waypointOrder||[]).slice(1);
    const last=candidates[candidates.length-1];
    if(last&&coordsValid(last)&&distanceBetweenKm(last,destination)*1000<=80)candidates=candidates.slice(0,-1);
  }
  const pending:Coordinates[]=[];
  let along:number|null=null;
  for(const point of candidates){
    if(!coordsValid(point))continue;
    const projection=projectOnRoute(point,path,along);
    if(projection&&projection.distanceMeters<=160){
      along=projection.alongMeters;
      if(progressMeters!==null&&projection.alongMeters<=progressMeters+20)continue;
    }
    if(distanceBetweenKm(point,position)*1000<=80)continue;
    pending.push(point);
  }
  return pending;
}

interface VerifiedItineraryResponse {
  routePath:Coordinates[];
  routeSteps?:NavigationManeuver[];
  distanceKm:number;
  drivingMinutes:number;
  durationMinutes:number;
  stale?:boolean;
  warnings?:string[];
  waypoints?:Coordinates[];
}
/** The router snaps every point to the nearest road. A destination or stop
 * inside a park, beach or farm can sit hundreds of metres from it; the trip's
 * own route already ends there. Accept the same snapping the driver is
 * following, never a different place. */
export interface RerouteSnapping{
  /** Last point of the route being replaced (snapped destination). */
  routeEnd?:Coordinates;
  /** Route being replaced, to measure how far each pass-through point is from road. */
  previousPath?:readonly Coordinates[];
}
const SNAP_TOLERANCE_KM=.35;
export function rerouteEndMatches(end:Coordinates,destination:Coordinates,snapping?:RerouteSnapping):boolean{
  if(distanceBetweenKm(end,destination)<=SNAP_TOLERANCE_KM)return true;
  return !!snapping?.routeEnd&&coordsValid(snapping.routeEnd)&&
    distanceBetweenKm(snapping.routeEnd,destination)<=5&&
    distanceBetweenKm(end,snapping.routeEnd)<=SNAP_TOLERANCE_KM;
}
/** A pass-through point must be on the new road as close as it was on the old one. */
export function passesThroughPoint(point:Coordinates,routePath:readonly Coordinates[],snapping?:RerouteSnapping):boolean{
  const previous=snapping?.previousPath&&snapping.previousPath.length>=2
    ?distanceToRouteMeters(point,snapping.previousPath):Infinity;
  const allowed=Number.isFinite(previous)?Math.max(160,Math.min(2000,previous+80)):160;
  return distanceToRouteMeters(point,routePath)<=allowed;
}
export function verifiedReroute(
  result:VerifiedItineraryResponse,origin:Coordinates,destination:Coordinates,
  trackedAtKm:number,now=new Date(),expectedWaypoints?:Coordinates[],snapping?:RerouteSnapping
):ReroutedNavigation{
  if(!result || !Array.isArray(result.routePath) || result.routePath.length<2 ||
    result.routePath.length>8000 || !result.routePath.every(coordsValid) ||
    result.routePath.some((point,i)=>i>0&&distanceBetweenKm(result.routePath[i-1],point)>100) ||
    !Array.isArray(result.routeSteps) || !result.routeSteps.length ||
    !Number.isFinite(result.distanceKm) || result.distanceKm<=0 ||
    !Number.isFinite(result.drivingMinutes) || result.drivingMinutes<=0 ||
    result.stale===true ||
    result.warnings?.some(w=>typeof w==='string'&&
      /rota recuperada do histórico|percurso pode estar desatualizado/i.test(w)) ||
    distanceBetweenKm(result.routePath[0],origin)>.35 ||
    !rerouteEndMatches(result.routePath[result.routePath.length-1],destination,snapping) ||
    (expectedWaypoints!==undefined &&
      (!Array.isArray(result.waypoints) ||
        result.waypoints.length!==expectedWaypoints.length ||
        result.waypoints.some((point,i)=>!coordsValid(point)||
          distanceBetweenKm(point,expectedWaypoints[i])>.08) ||
        expectedWaypoints.slice(1,-1).some(point=>!passesThroughPoint(point,result.routePath,snapping)))))
    throw new Error('O roteador não confirmou um novo percurso rodoviário válido.');
  if(!Number.isFinite(trackedAtKm)||trackedAtKm<0)
    throw new Error('Distância do GPS inválida para atualizar a rota.');
  return {originCoords:origin,routePath:result.routePath,routeSteps:result.routeSteps,
    distanceKm:result.distanceKm,drivingMinutes:result.drivingMinutes,
    trackedAtKm,updatedAt:now.toISOString()};
}

export function tripSnapping(trip:TripPlan):RerouteSnapping{
  const path=trip.navigationReroute?.routePath||trip.routePath;
  const original=trip.routePath;
  return {routeEnd:original[original.length-1]??path[path.length-1],previousPath:original.length>=2?original:path};
}
/** A request that never answers must not block every later recalculation:
 * on Android the HTTP call ignores AbortSignal and can wait 45 s. */
export const REROUTE_REQUEST_TIMEOUT_MS=20000;
export function withRerouteTimeout<T>(request:Promise<T>,ms=REROUTE_REQUEST_TIMEOUT_MS):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  return Promise.race([request,new Promise<T>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('O servidor de rotas demorou para responder.')),ms);
  })]).finally(()=>{if(timer!==undefined)clearTimeout(timer);});
}

/** Plano B: the online recalculation goes through our own API, which relays
 * to the public OSRM. When our server is down or limited (quota, 5xx) the
 * recalculation died even with internet and a healthy OSRM. In that case —
 * and only then — the client asks the public OSRM directly, with the same
 * call the server makes, and the answer goes through the same
 * verifiedReroute validation. A legitimate validation answer from our API
 * (4xx, impossible route, closed road) never triggers the direct call. */
export const OSRM_DIRECT_BASE_URL='https://router.project-osrm.org';
const OSRM_DIRECT_TIMEOUT_MS=15000;
/** Server/network failure of our own API: worth trying OSRM directly.
 * Validation answers (other 4xx) and "no road route exists" are not. */
export function isServerFailureWorthOsrmDirect(error:unknown):boolean{
  if(error instanceof FuelApiError){
    if(error.code===ROAD_CLOSED_CODE)return false;
    if(/não foi encontrado um trajeto rodoviário|não foi encontrado um desvio/i.test(error.message))return false;
    return error.status>=500||error.status===408||error.status===429;
  }
  // fetch() network failure (TypeError) or our own request timeout.
  return error instanceof TypeError||
    (error instanceof Error&&/demorou para responder|failed to fetch|network/i.test(error.message));
}
interface OsrmDirectRoute{
  distance?:unknown;duration?:unknown;
  geometry?:{coordinates?:unknown};
  legs?:{distance?:unknown;duration?:unknown;steps?:unknown}[];
}
function parseOsrmDirectRoute(route:OsrmDirectRoute|undefined,legCount:number):VerifiedItineraryResponse{
  if(!route||!Number.isFinite(route.distance)||(route.distance as number)<=0||
     !Number.isFinite(route.duration)||(route.duration as number)<=0||
     !Array.isArray(route.legs)||route.legs.length!==legCount||
     !route.legs.every(leg=>Number.isFinite(leg.distance)&&(leg.distance as number)>=0))
    throw new Error('Não foi encontrado um trajeto rodoviário.');
  const raw=route.geometry?.coordinates;
  if(!Array.isArray(raw)||raw.length<2||
     !raw.every(p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&
       Math.abs(p[0])<=180&&Math.abs(p[1])<=90))
    throw new Error('O provedor não retornou o desenho rodoviário da rota.');
  const geometry=raw.map(p=>[p[1],p[0]] as Coordinates);
  let travelledMeters=0;
  const routeSteps:NavigationManeuver[]=route.legs
    .flatMap(leg=>Array.isArray(leg.steps)?leg.steps:[])
    .map((step:any):NavigationManeuver|null=>{
      const currentKm=travelledMeters/1000;
      travelledMeters+=Number.isFinite(step?.distance)?step.distance:0;
      const location=step?.maneuver?.location;
      if(!Array.isArray(location)||!Number.isFinite(location[0])||!Number.isFinite(location[1]))return null;
      return {coords:[location[1],location[0]] as Coordinates,distanceFromStartKm:currentKm,
        type:String(step.maneuver?.type||''),modifier:String(step.maneuver?.modifier||''),
        ...(Number.isInteger(step.maneuver?.exit)&&step.maneuver.exit>0&&step.maneuver.exit<20
          ?{exit:step.maneuver.exit}:{}),
        name:String(step.name||'').slice(0,120)};
    }).filter((step):step is NavigationManeuver=>step!==null);
  const drivingMinutes=Math.max(1,Math.ceil((route.duration as number)/60));
  return {routePath:sampleRoutePath(geometry,2500),routeSteps,
    distanceKm:Number(((route.distance as number)/1000).toFixed(2)),
    drivingMinutes,durationMinutes:drivingMinutes};
}
/** Timeout that also follows the caller's signal. Built by hand because
 * AbortSignal.any/AbortSignal.timeout are missing in older Android WebViews,
 * where the plano B used to fail before even asking OSRM. */
export function timeoutSignal(ms:number,parent?:AbortSignal):{signal:AbortSignal;done:()=>void}{
  const controller=new AbortController();
  const abort=()=>controller.abort();
  const timer=setTimeout(abort,ms);
  if(parent?.aborted)controller.abort();
  else parent?.addEventListener('abort',abort,{once:true});
  return {signal:controller.signal,done:()=>{clearTimeout(timer);parent?.removeEventListener('abort',abort);}};
}
/** Same OSRM call the server makes (server/maps.ts roadRoute), from the
 * client. Points are origin, stops/pass-through points (already capped by
 * the callers) and destination, in order. */
export async function requestOsrmDirectRoute(points:Coordinates[],
  signal?:AbortSignal,originBearing?:number):Promise<VerifiedItineraryResponse>{
  if(points.length<2||!points.every(coordsValid))
    throw new Error('Não foi encontrado um trajeto rodoviário.');
  const avoid=routeAvoidRequest();
  const classes=[avoid?.tolls&&'toll',avoid?.motorways&&'motorway'].filter(Boolean);
  const coordinates=points.map(p=>`${p[1]},${p[0]}`).join(';');
  const bearing=validBearing(originBearing);
  const call=async(exclude:string,withBearing=bearing!==undefined):Promise<VerifiedItineraryResponse>=>{
    const url=`${OSRM_DIRECT_BASE_URL}/route/v1/driving/${coordinates}`+
      `?overview=full&geometries=geojson&steps=true${exclude}`+
      (withBearing?`&bearings=${Math.round(bearing!)},60${';'.repeat(points.length-1)}`:'');
    const limited=timeoutSignal(OSRM_DIRECT_TIMEOUT_MS,signal);
    let payload:{code?:string;routes?:OsrmDirectRoute[]}|null;
    try{
      const response=await fetch(url,{signal:limited.signal});
      if(!response.ok)throw new Error('Cálculo de desvio indisponível.');
      payload=await response.json().catch(()=>null) as {code?:string;routes?:OsrmDirectRoute[]}|null;
    }finally{limited.done();}
    // No road in the car's direction near the origin: ask without it.
    if(payload?.code!=='Ok'&&withBearing&&!signal?.aborted)return call(exclude,false);
    if(payload?.code!=='Ok')throw new Error('Não foi encontrado um trajeto rodoviário.');
    return parseOsrmDirectRoute(payload.routes?.[0],points.length-1);
  };
  if(!classes.length)return call('');
  // Same fallback as the server: if the provider cannot honour the
  // toll/motorway preference, use the normal route instead of none.
  try{return await call(`&exclude=${classes.join(',')}`);}
  catch(error){if(signal?.aborted)throw error;return call('');}
}

const validBearing=(value:unknown):number|undefined=>
  typeof value==='number'&&Number.isFinite(value)?((value%360)+360)%360:undefined;
/** Options of a recalculation while driving. */
export interface RerouteRequestOptions{
  /** Course of the car (GPS bearing or fix-to-fix motion): the new route
   * starts in the direction the car is moving, never behind it. */
  originBearing?:number|null;
  /** Wait for our API before also asking the public OSRM directly. */
  directHedgeMs?:number;
}
/** Our API usually answers in 1-2 s. When it takes longer (cold Worker,
 * slow OSRM provider, weak mobile data on the first request) the driver
 * should not wait for it: after this delay the public OSRM is asked in
 * parallel and the first valid route wins. Both go through the same checks. */
export const REROUTE_DIRECT_HEDGE_MS=2500;
/** Runs the server request and, if it has not answered after hedgeMs, the
 * direct OSRM request. Resolves with the first valid route. A server
 * validation answer (closed road, impossible route) still wins, because the
 * direct OSRM call does not know about those. */
export function hedgeServerWithDirect<T>(server:Promise<T>,direct:(signal:AbortSignal)=>Promise<T>,
  tracker:{directTried:boolean},signal?:AbortSignal,hedgeMs=REROUTE_DIRECT_HEDGE_MS):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
    const controller=new AbortController();
    const onAbort=()=>controller.abort();
    if(signal?.aborted)controller.abort();else signal?.addEventListener('abort',onAbort,{once:true});
    let done=false,serverFailed=false,serverError:unknown=null;
    let directState:'idle'|'running'|'failed'='idle';
    const finish=(action:()=>void)=>{
      if(done)return;done=true;clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);action();
    };
    const startDirect=()=>{
      if(done||directState!=='idle'||signal?.aborted)return;
      directState='running';tracker.directTried=true;
      direct(controller.signal).then(value=>finish(()=>resolve(value)),()=>{
        directState='failed';
        if(serverFailed)finish(()=>reject(serverError));
      });
    };
    const timer=setTimeout(startDirect,Math.max(0,hedgeMs));
    server.then(value=>finish(()=>{controller.abort();resolve(value);}),error=>{
      serverFailed=true;serverError=error;
      if(directState==='running'&&isServerFailureWorthOsrmDirect(error))return;
      finish(()=>{controller.abort();reject(error);});
    });
  });
}

/** Calls the already-existing itinerary API first; the public OSRM direct
 * call is only the plano B when our server fails. No straight lines when
 * routing is unreachable. */
export async function requestAutomaticReroute(trip:TripPlan,origin:Coordinates,
  trackedAtKm:number,signal?:AbortSignal,options:RerouteRequestOptions={}):Promise<ReroutedNavigation>{
  if(!eligibleAutomaticReroute(trip)||!coordsValid(origin))
    throw new Error('As paradas não puderam ser verificadas; a rota original será preservada.');
  const remaining=remainingRerouteStops(trip);
  if(!remaining)throw new Error('As paradas do roteiro estão incompletas.');
  const expectedWaypoints:Coordinates[]=[
    origin,...remaining.map(stop=>stop.location.coords!),trip.destinationCoords];
  const local=async()=>{
    const {requestOfflineRoadReroute}=await import('./offlineRoadReroute');
    return requestOfflineRoadReroute({
      points:expectedWaypoints,trackedAtKm,
      remainingStopIds:remaining.map(stop=>stop.id),signal
    });
  };
  if(trip.routingSource==='offline-graph')return local();
  if(typeof navigator!=='undefined'&&navigator.onLine===false&&
    typeof indexedDB!=='undefined')return local();
  const originBearing=validBearing(options.originBearing);
  // Plano B / hedge: public OSRM directly, same points (origin, remaining
  // stops, destination) and same validation.
  const direct=async(directSignal?:AbortSignal)=>{
    const route=await requestOsrmDirectRoute(expectedWaypoints,directSignal,originBearing);
    return {...verifiedReroute({...route,waypoints:expectedWaypoints},origin,
      trip.destinationCoords,trackedAtKm,new Date(),expectedWaypoints,tripSnapping(trip)),
      remainingStopIds:remaining.map(stop=>stop.id)};
  };
  const tracker={directTried:false};
  try{
    const server=(async()=>{
      const response=await fuelApi<VerifiedItineraryResponse>('/routes/itinerary',{
        method:'POST',signal,body:JSON.stringify({
          originCoords:origin,destinationCoords:trip.destinationCoords,roundTrip:false,
          manualStops:remaining.map(stop=>({
            id:stop.id,locationId:stop.location.id,stayMinutes:stop.stayMinutes
          })),
          acceptedSuggestions:[],limits:{mode:'destination'},avoid:routeAvoidRequest(),
          navigation:true,...(originBearing!==undefined?{originBearing}:{})
        })
      });
      return {...verifiedReroute(response,origin,trip.destinationCoords,trackedAtKm,
        new Date(),expectedWaypoints,tripSnapping(trip)),remainingStopIds:remaining.map(stop=>stop.id)};
    })();
    return await hedgeServerWithDirect(server,direct,tracker,signal,
      options.directHedgeMs??REROUTE_DIRECT_HEDGE_MS);
  }catch(error){
    if(signal?.aborted)throw error;
    if (error instanceof FuelApiError && error.code === ROAD_CLOSED_CODE) throw error;
    if(!tracker.directTried&&isServerFailureWorthOsrmDirect(error)){
      try{return await direct(signal);}
      catch(directError){if(signal?.aborted)throw directError;}
    }
    // A *real* imported local street network may still rescue navigation.
    // Never draw a guessed straight line if no source can route.
    try{return await local();}
    catch{throw error;}
  }
}

interface AdjustedRouteResponse extends VerifiedItineraryResponse{routingSource?:string}
/** Recalculation for trips whose itinerary is a list of pass-through points.
 * Uses the existing route-adjust API (the one the map handle uses) and, with
 * no network, an installed offline street network. Never a straight line. */
export async function requestWaypointReroute(trip:TripPlan,origin:Coordinates,
  waypoints:Coordinates[],trackedAtKm:number,signal?:AbortSignal,
  options:RerouteRequestOptions={}):Promise<ReroutedNavigation>{
  if(!eligibleWaypointReroute(trip)||!coordsValid(origin)||!waypoints.every(coordsValid))
    throw new Error('Esta rota não pode ser recalculada automaticamente.');
  // The route-adjust API takes eight points with origin and destination. Any
  // further points stay in remainingWaypoints for the next recalculation.
  const routed=waypoints.slice(0,MAX_REROUTE_WAYPOINTS);
  const points:Coordinates[]=[origin,...routed,trip.destinationCoords];
  const keep=(next:ReroutedNavigation):ReroutedNavigation=>({...next,remainingWaypoints:waypoints});
  const local=async()=>{
    const {requestOfflineRoadReroute}=await import('./offlineRoadReroute');
    return keep(await requestOfflineRoadReroute({points,trackedAtKm,remainingStopIds:[],signal}));
  };
  if(trip.routingSource==='offline-graph')return local();
  if(typeof navigator!=='undefined'&&navigator.onLine===false&&
    typeof indexedDB!=='undefined')return local();
  const originBearing=validBearing(options.originBearing);
  const navigation={navigation:true,...(originBearing!==undefined?{originBearing}:{})};
  // Plano B / hedge: public OSRM directly through the same pass-through
  // points still ahead (scenic points included, capped at
  // MAX_REROUTE_WAYPOINTS as in the normal flow), same validation.
  const direct=async(directSignal?:AbortSignal)=>{
    const route=await requestOsrmDirectRoute(points,directSignal,originBearing);
    const snapping=tripSnapping(trip);
    const next=verifiedReroute(route,origin,trip.destinationCoords,trackedAtKm,
      new Date(),undefined,snapping);
    if(routed.some(point=>!passesThroughPoint(point,next.routePath,snapping)))
      throw new Error('O novo percurso não passa pelos pontos do roteiro.');
    return keep(next);
  };
  const tracker={directTried:false};
  try{
    const server=(async()=>{
      if(routed.length===0){
        const response=await fuelApi<VerifiedItineraryResponse>('/routes/itinerary',{
          method:'POST',signal,body:JSON.stringify({
            originCoords:origin,destinationCoords:trip.destinationCoords,roundTrip:false,
            manualStops:[],acceptedSuggestions:[],limits:{mode:'destination'},avoid:routeAvoidRequest(),
            ...navigation
          })
        });
        return keep(verifiedReroute(response,origin,trip.destinationCoords,trackedAtKm,new Date(),points,tripSnapping(trip)));
      }
      const response=await fuelApi<AdjustedRouteResponse>('/routes/adjust',{
        method:'POST',signal,body:JSON.stringify({waypoints:points,avoid:routeAvoidRequest(),...navigation})
      });
      if(response?.routingSource!=='OSRM')throw new Error('O roteador não confirmou um novo percurso rodoviário válido.');
      const snapping=tripSnapping(trip);
      const next=verifiedReroute(response,origin,trip.destinationCoords,trackedAtKm,new Date(),undefined,snapping);
      if(routed.some(point=>!passesThroughPoint(point,next.routePath,snapping)))
        throw new Error('O novo percurso não passa pelos pontos do roteiro.');
      return keep(next);
    })();
    return await hedgeServerWithDirect(server,direct,tracker,signal,
      options.directHedgeMs??REROUTE_DIRECT_HEDGE_MS);
  }catch(error){
    if(signal?.aborted)throw error;
    if (error instanceof FuelApiError && error.code === ROAD_CLOSED_CODE) throw error;
    if(!tracker.directTried&&isServerFailureWorthOsrmDirect(error)){
      try{return await direct(signal);}
      catch(directError){if(signal?.aborted)throw directError;}
    }
    try{return await local();}
    catch{throw error;}
  }
}
