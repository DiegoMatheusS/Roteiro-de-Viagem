import type {CameraPoint} from './mapCameraController';
import {shortestHeadingTransition,validGpsHeading} from './gpsHeading';
import {navigationRoadHeading} from './navigationRoadHeading';
import {locateOnRoute,pointAlongRoute,routeHeadingAt,routeLength} from './routeDisplayTrack';

/** A late fix (or a short tunnel) keeps the arrow moving along the road at the
 * last speed for this long before it stops and waits for GPS. */
const ROUTE_COAST_MS=3000;

export interface GpsDisplayInput {
  position?:CameraPoint;
  timestamp?:number;
  headingDegrees?:number|null;
  speedMetersPerSecond?:number|null;
  accuracyMeters?:number;
  routePath?:CameraPoint[];
  travelledKm?:number;
  totalKm?:number;
  enabled:boolean;
  reducedMotion:boolean;
}
export interface GpsDisplayFrame {
  position?:CameraPoint;
  target?:CameraPoint;
  headingDegrees?:number;
  targetHeadingDegrees?:number;
  /** Remaining time to the last real fix, shared with the camera. */
  durationMs:number;
}
export interface GpsFrameClock {
  now():number;
  request(callback:()=>void):number;
  cancel(id:number):void;
}
const valid=(point?:CameraPoint):point is CameraPoint=>Boolean(point&&point.length===2&&
  point.every(Number.isFinite)&&Math.abs(point[0])<=90&&Math.abs(point[1])<=180);
const same=(a?:CameraPoint,b?:CameraPoint)=>a?.[0]===b?.[0]&&a?.[1]===b?.[1];
const normalized=(angle:number)=>(angle%360+360)%360;
const headingDifference=(a:number,b:number)=>Math.abs(shortestHeadingTransition(a,b)-a);
const distance=(a:CameraPoint,b:CameraPoint)=>Math.hypot((a[0]-b[0])*111320,
  (a[1]-b[1])*111320*Math.cos(a[0]*Math.PI/180));
const pointsToward=(angle:number,next:number,previous:number)=>
  headingDifference(angle,next)<=45&&headingDifference(angle,next)<headingDifference(angle,previous);

function confirmsTurn(origin:CameraPoint,position:CameraPoint,next:number,previous:number,input:GpsDisplayInput){
  const north=(position[0]-origin[0])*111320;
  const east=(position[1]-origin[1])*111320*Math.cos(origin[0]*Math.PI/180);
  const course=validGpsHeading(input.headingDegrees,input.speedMetersPerSecond);
  const accuracy=Number.isFinite(input.accuracyMeters)?input.accuracyMeters!:12;
  const agreesWithCourse=course!==null&&pointsToward(course,next,previous);
  const minimumMeters=agreesWithCourse?2:Math.max(6,Math.min(24,accuracy*1.5));
  if(Math.hypot(north,east)<minimumMeters)return false;
  const displacementHeading=normalized(Math.atan2(east,north)*180/Math.PI);
  // A fix spanning a corner can move diagonally while the reported course
  // already points along the new street.
  return agreesWithCourse?headingDifference(displacementHeading,next)<=65:
    pointsToward(displacementHeading,next,previous);
}

/** Presentation only: interpolate received positions and road directions,
 * never extrapolate. Raw GPS still owns guidance, distance, speed and sharing.
 * Compass/React updates of the same fix cannot restart a trajectory. */
export function createGpsDisplayMotion(paint:(point:CameraPoint,heading?:number)=>void,
  clock:GpsFrameClock={now:()=>performance.now(),request:callback=>requestAnimationFrame(callback),cancel:id=>cancelAnimationFrame(id)}){
  let from:CameraPoint|undefined,target:CameraPoint|undefined,raw:CameraPoint|undefined;
  let fromHeading:number|undefined,targetHeading:number|undefined;
  let lastPath:CameraPoint[]|undefined;
  let startedAt=0,duration=0,receivedAt:number|undefined,sampleTime:number|undefined;
  let stationaryAnchor:CameraPoint|undefined;
  let pendingTurn:{heading:number;origin:CameraPoint}|undefined;
  // Road-locked display: the arrow travels along the route geometry, by
  // distance, instead of cutting corners in a straight line between fixes.
  let track:{path:CameraPoint[];fromS:number;toS:number;headingOffset:number;speed:number;coastS:number}|undefined;
  let trackS:number|undefined;
  let frame:number|null=null,destroyed=false;
  let hidden=typeof document!=='undefined'&&document.hidden;
  const cancel=()=>{if(frame!==null)clock.cancel(frame);frame=null;};
  const snapshot=():GpsDisplayFrame=>{
    if(!from||!target)return {durationMs:0};
    const remaining=Math.max(0,startedAt+duration-clock.now());
    const fraction=duration>0?Math.min(1,Math.max(0,1-remaining/duration)):1;
    if(track){
      const elapsed=clock.now()-startedAt;
      const s=trackAlong(elapsed);
      const end=duration>0&&elapsed<duration?track.toS:s;
      const road=routeHeadingAt(track.path,s),last=routeHeadingAt(track.path,end);
      return {position:pointAlongRoute(track.path,s),target:pointAlongRoute(track.path,end),durationMs:remaining,
        ...(road!==null&&last!==null?{headingDegrees:normalized(road+track.headingOffset*(1-fraction)),
          targetHeadingDegrees:normalized(last)}:{})};
    }
    return {position:[from[0]+(target[0]-from[0])*fraction,from[1]+(target[1]-from[1])*fraction],
      target:[...target],durationMs:remaining,
      ...(fromHeading!==undefined&&targetHeading!==undefined?{
        headingDegrees:normalized(fromHeading+(targetHeading-fromHeading)*fraction),
        targetHeadingDegrees:normalized(targetHeading)}:{})};
  };
  /** Distance along the road shown `elapsed` ms after the last fix: the
   * animation to the car's position, then coasting at the last speed. */
  function trackAlong(elapsed:number):number{
    if(!track)return 0;
    if(duration>0&&elapsed<duration)return track.fromS+(track.toS-track.fromS)*Math.max(0,elapsed/duration);
    return Math.min(track.coastS,track.toS+track.speed*Math.max(0,elapsed-duration)/1000);
  }
  const coasting=()=>!!track&&track.speed>0&&trackAlong(clock.now()-startedAt)<track.coastS;
  const tick=()=>{
    frame=null;
    if(destroyed||hidden)return;
    const state=snapshot();
    if(state.position)paint(state.position,state.headingDegrees);
    if(state.durationMs>0||coasting())frame=clock.request(tick);
  };
  const clear=()=>{
    cancel();from=target=raw=stationaryAnchor=undefined;track=undefined;trackS=undefined;
    fromHeading=targetHeading=undefined;lastPath=undefined;pendingTurn=undefined;
    receivedAt=sampleTime=undefined;duration=0;
  };
  /** Route mode, or null to show raw GPS (off route, turnaround, no route). */
  const routeFollow=(input:GpsDisplayInput,next:CameraPoint,previous:GpsDisplayFrame,
    state:{routeChanged:boolean;stopped:boolean;disconnected:boolean;jump:boolean;cadence:number;interval:number}):GpsDisplayFrame|null=>{
    const path=input.routePath;
    if(!path||path.length<2)return null;
    const accuracy=Number.isFinite(input.accuracyMeters)?input.accuracyMeters!:12;
    const located=locateOnRoute(path,next,input.travelledKm,input.totalKm,Math.max(15,Math.min(35,accuracy+10)));
    if(!located)return null;
    const sameRoute=track?.path===path&&trackS!==undefined&&!state.routeChanged;
    const course=validGpsHeading(input.headingDegrees,input.speedMetersPerSecond);
    const road=routeHeadingAt(path,located.along);
    // Driving against the route: a real turnaround moves back along it.
    // One inverted GPS course on an advancing fix is just noise.
    if(course!==null&&road!==null&&headingDifference(course,road)>110&&
      (!sameRoute||located.along<trackS!-5))return null;
    let currentS:number|undefined;
    if(sameRoute)currentS=trackAlong(clock.now()-startedAt);
    else if(previous.position)currentS=locateOnRoute(path,previous.position,input.travelledKm,input.totalKm,40)?.along;
    const speed=input.speedMetersPerSecond;
    const moving=!state.stopped&&speed!=null&&Number.isFinite(speed)&&speed>0.5?speed:0;
    let targetS=located.along,reset=!sameRoute||state.jump||state.disconnected;
    if(!reset){
      if(state.stopped)targetS=trackS!;
      else{
        // GPS noise along the street makes the arrow surge and brake on each
        // fix. Doppler speed is far steadier: blend it with the position.
        const predicted=trackS!+(moving>0?moving*state.interval/1000:located.along-trackS!);
        const innovation=located.along-predicted;
        if(Math.abs(innovation)>Math.max(25,accuracy*3)){targetS=located.along;reset=true;}
        else targetS=predicted+innovation*0.5;
        // Never drive the arrow backwards on noise; a large rewind is real.
        if(targetS<trackS!){
          if(located.along>trackS!-Math.max(20,accuracy*2))targetS=trackS!;
          else{targetS=located.along;reset=true;}
        }
      }
    }
    // A reliable GPS course (moving faster than walking) still pointing along
    // the old street means a noisy fix crossed the corner early: stop where
    // the road still agrees with the course instead of turning the arrow.
    const agreeing=(value:number,floor:number)=>{
      if(course===null||value<=floor||headingDifference(routeHeadingAt(path,floor)??course,course)>60)return value;
      let guarded=value;
      while(guarded>floor&&headingDifference(routeHeadingAt(path,guarded)??course,course)>20)guarded=Math.max(floor,guarded-1);
      return guarded;
    };
    if(!reset)targetS=agreeing(targetS,trackS!);
    trackS=targetS;
    // The fix says where the car was; by the end of this animation it has
    // driven on. Aim there, along the road, so the arrow sits on the car
    // instead of a whole GPS interval behind it.
    const total=routeLength(path);
    let displayS=Math.min(total,targetS+(state.disconnected?0:moving*state.cadence/1000));
    if(!reset&&currentS!==undefined&&moving>=2){
      // Correct the arrow gradually: between half and one and a half times
      // the car's speed, so it never brakes or surges on a single fix. Far
      // ahead of the car it holds; far behind it catches up at once.
      const step=moving*state.cadence/1000,ahead=currentS-displayS;
      if(ahead>step)displayS=currentS;
      else if(-ahead<=3*step+10)displayS=Math.min(total,Math.max(currentS+step*0.5,Math.min(currentS+step*1.5,displayS)));
    }
    // Nearly stopped (no clamp above) and ahead of the car, it glides back.
    displayS=agreeing(displayS,Math.min(displayS,Math.max(targetS,currentS??targetS)));
    const animate=currentS!==undefined&&!state.jump&&!state.disconnected;
    const fromS=animate?currentS!:displayS;
    const startRoad=routeHeadingAt(path,fromS);
    // Continue from the heading on screen; the difference fades out while moving.
    const headingOffset=animate&&previous.headingDegrees!==undefined&&startRoad!==null
      ?shortestHeadingTransition(startRoad,previous.headingDegrees)-startRoad:0;
    cancel();pendingTurn=undefined;
    // Coasting has no new evidence: it may follow a gently curving road but
    // stops where a sharp turn begins, instead of turning the arrow into it.
    const coastLimit=(start:number,end:number)=>{
      for(let along=start;along<end;along+=1){
        const here=routeHeadingAt(path,along),ahead=routeHeadingAt(path,along+3);
        if(here!==null&&ahead!==null&&headingDifference(here,ahead)>6)return along;
      }
      return end;
    };
    track={path,fromS,toS:displayS,headingOffset,speed:moving,
      coastS:coastLimit(displayS,agreeing(Math.min(total,displayS+moving*ROUTE_COAST_MS/1000),displayS))};
    from=pointAlongRoute(path,fromS);target=pointAlongRoute(path,displayS);startedAt=clock.now();
    fromHeading=targetHeading=undefined;
    duration=animate&&(fromS!==displayS||Math.abs(headingOffset)>0.01)?state.cadence:0;
    const result=snapshot();
    if(result.position)paint(result.position,result.headingDegrees);
    if(duration>0||coasting())frame=clock.request(tick);
    return result;
  };
  const visibility=()=>{hidden=document.hidden;clear();};
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',visibility);
  return {
    snapshot,
    update(input:GpsDisplayInput):GpsDisplayFrame{
      if(destroyed)return {durationMs:0};
      const point=input.position;
      if(!valid(point)||hidden){clear();return {durationMs:0};}
      const now=clock.now();
      const timestamp=Number.isFinite(input.timestamp)?input.timestamp:undefined;
      const duplicate=raw&&(timestamp!==undefined&&sampleTime!==undefined
        ?timestamp===sampleTime:same(raw,point));
      if(timestamp!==undefined&&sampleTime!==undefined&&timestamp<sampleTime)return snapshot();
      const routeChanged=input.routePath!==lastPath;
      if(duplicate&&input.enabled&&!input.reducedMotion&&!routeChanged)return snapshot();
      const previous=snapshot();
      const elapsed=receivedAt===undefined?1000:now-receivedAt;
      const interval=timestamp!==undefined&&sampleTime!==undefined?timestamp-sampleTime:elapsed;
      const cadence=Math.max(250,Math.min(2000,interval>0?interval:1000));
      // A slow car or a person walking still moves. The 1.4 m/s threshold is
      // useful for noisy GPS heading, but must not freeze displayed positions.
      const stopped=input.speedMetersPerSecond!=null&&Number.isFinite(input.speedMetersPerSecond)&&input.speedMetersPerSecond<0.5;
      const jitterRadius=Math.max(12,Math.min(35,input.accuracyMeters??12));
      const ignoreJitter=stopped&&stationaryAnchor&&distance(stationaryAnchor,point)<=jitterRadius;
      if(!stopped)stationaryAnchor=undefined;
      else if(!ignoreJitter)stationaryAnchor=[...point];
      const previousFix=raw;
      raw=[...point];receivedAt=now;sampleTime=timestamp;lastPath=input.routePath;
      if(ignoreJitter&&input.enabled&&!input.reducedMotion&&!routeChanged)return snapshot();
      const next=ignoreJitter?stationaryAnchor!:point;
      if(input.enabled&&!input.reducedMotion){
        const located=routeFollow(input,next,previous,{routeChanged,stopped,disconnected:elapsed>4000||interval>4000,cadence,
          interval,jump:!!previous.position&&distance(previous.position,next)>Math.max(100,Math.max(0,input.speedMetersPerSecond??0)*3)});
        if(located)return located;
      }
      track=undefined;trackS=undefined;
      const roadHeading=input.enabled?navigationRoadHeading(input.routePath,next,input.headingDegrees,
        input.speedMetersPerSecond,input.accuracyMeters,input.travelledKm,input.totalKm):null;
      const disconnected=elapsed>4000||interval>4000;
      const jump=previous.position&&distance(previous.position,next)>
        Math.max(100,Math.max(0,input.speedMetersPerSecond??0)*3);
      const previousHeading=previous.targetHeadingDegrees;
      let heading=roadHeading??previousHeading;
      if(previousHeading!==undefined&&roadHeading!==null&&headingDifference(previousHeading,roadHeading)>=15){
        heading=previousHeading;
        if(previousFix&&!duplicate&&!stopped&&!disconnected&&!jump){
          // The nearest segment can be across the corner for a single noisy
          // fix. Accumulate real displacement for slow turns too.
          if(!pendingTurn||headingDifference(pendingTurn.heading,roadHeading)>30||routeChanged)
            pendingTurn={heading:roadHeading,origin:previousFix};
          if(confirmsTurn(pendingTurn.origin,next,roadHeading,previousHeading,input)){
            heading=roadHeading;
            pendingTurn=undefined;
          }
        }else if(!duplicate)pendingTurn=undefined;
      }else pendingTurn=undefined;
      if(stopped&&previousHeading!==undefined)heading=previousHeading;
      const animate=input.enabled&&!input.reducedMotion&&previous.position&&!disconnected&&!jump&&
        (!same(previous.position,next)||(heading!==undefined&&heading!==previous.headingDegrees));
      cancel();from=animate?previous.position:[...next];target=[...next];startedAt=now;
      fromHeading=animate?previous.headingDegrees??heading:heading;
      targetHeading=heading===undefined?undefined:shortestHeadingTransition(fromHeading??null,heading);
      duration=animate?cadence:0;
      const state=snapshot();
      if(state.position)paint(state.position,state.headingDegrees);
      if(duration>0)frame=clock.request(tick);
      return state;
    },
    destroy(){
      destroyed=true;clear();
      if(typeof document!=='undefined')document.removeEventListener('visibilitychange',visibility);
    }
  };
}
