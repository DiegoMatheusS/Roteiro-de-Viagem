import type {CameraPoint,CameraPort,CameraMode} from './mapCameraController';
import {NAVIGATION_START_ZOOM} from './mapCameraController';
import {nextTurnCameraZoom} from './navigationTurnCamera';

export interface NavigationCameraInput {
  navigationMode:boolean;
  followUser:boolean;
  position?:CameraPoint;
  centerRequest:number;
  reducedMotion:boolean;
  bearing?:number;
  /** True when bearing comes from the physical device compass, not GPS course. */
  bearingIsDevice?:boolean;
  bearingIsRoad?:boolean;
  maneuverMeters?:number|null;
  speedMetersPerSecond?:number|null;
  /** Display-filtered fix and remaining interpolation time; never guidance. */
  followDurationMs?:number;
}

/** State shared by native MapLibre events and React GPS updates. Programmatic
 * camera moves never count as exploration; only explicit user gestures do. */
export function createNavigationCameraSession(camera:CameraPort,onMode:(mode:CameraMode)=>void){
  let exploring=false;
  let navigating=false;
  let last:CameraPoint|null=null;
  let lastCameraPoint:CameraPoint|null=null;
  let currentFixAvailable=false;
  let centerRequest=0;
  let lastBearing:number|undefined;
  let lastReducedMotion=false;
  let manualZoom=false;
  let nearTurnZoom=false;
  let followUser=true;
  /** The display animation drives the camera every frame (see frame()). */
  const tracks=(input:NavigationCameraInput)=>!!camera.track&&!input.reducedMotion&&input.followDurationMs!==undefined;
  let tracked=false;
  let lastFrame:CameraPoint|null=null;
  const mode=(next:boolean)=>{
    if(exploring===next)return;
    exploring=next;onMode(next?'exploring':'following');
  };
  const turnZoom=(input:NavigationCameraInput,point:CameraPoint):boolean=>{
    // A GPS receiver at 0 km/h jitters within its accuracy radius. Zooming
    // again for a turn only 10 m ahead keeps animating the stationary map.
    if(exploring||manualZoom||!input.followUser||!camera.zoomToTurn||
      (Number.isFinite(input.speedMetersPerSecond)&&input.speedMetersPerSecond!=null&&input.speedMetersPerSecond<1.4))return false;
    const zoom=nextTurnCameraZoom(input.maneuverMeters,input.speedMetersPerSecond,nearTurnZoom);
    if(zoom===null)return false;
    camera.zoomToTurn(point,zoom,input.reducedMotion,input.followDurationMs);
    nearTurnZoom=zoom!==NAVIGATION_START_ZOOM;
    return true;
  };
  return {
    /** One display frame of the driving arrow. While following, the camera
     * sits on it with the arrow's own heading; exploring, a stale fix, a
     * reduced-motion preference or north-up maps never move it here. */
    frame(point:CameraPoint,bearing?:number){
      if(!navigating||exploring||!followUser||!tracked||!currentFixAvailable||!lastCameraPoint||
        !point.every(Number.isFinite))return;
      lastFrame=[...point];
      camera.track!(point,bearing);
    },
    snapshot(){
      return {mode:(exploring?'exploring':'following') as CameraMode,
        centerRequest,position:last?[...last] as CameraPoint:null};
    },
    explore(){
      // Stop the GPS animation once, on first contact. MapLibre 6's public
      // stop() also resets its native gesture handlers; calling it again from
      // dragstart/zoomstart cancels the pan/pinch after its first movement.
      if(!navigating||exploring)return;
      camera.stop();mode(true);
    },
    /** A user-chosen zoom must survive the seven-second return to GPS. */
    overrideZoom(){
      if(!navigating)return;
      manualZoom=true;nearTurnZoom=false;
    },
    /** Auto-follow after seven seconds; never use a fix removed by GPS loss.
     * Restore the driving view only after an app-initiated overview. */
    resume(restoreNavigationView=false){
      if(!navigating || !currentFixAvailable || !last ||
        !last.every(Number.isFinite))return false;
      mode(false);
      camera.recenter(last,true,lastReducedMotion,restoreNavigationView);
      lastCameraPoint=[...last];
      return true;
    },
    suspend(){
      if(navigating&&currentFixAvailable&&!exploring)camera.stop();
      currentFixAvailable=false;
    },
    update(input:NavigationCameraInput){
      navigating=input.navigationMode;
      lastReducedMotion=input.reducedMotion;
      followUser=input.followUser;
      tracked=navigating&&tracks(input);
      if(!navigating){
        last=null;lastCameraPoint=null;lastBearing=undefined;currentFixAvailable=false;lastFrame=null;
        manualZoom=false;nearTurnZoom=false;mode(false);
      }
      const point=input.position;
      const hadFix=currentFixAvailable;
      currentFixAvailable=!!point&&point.every(Number.isFinite)&&
        Math.abs(point[0])<=90&&Math.abs(point[1])<=180;
      if(!currentFixAvailable||!point){
        if(hadFix&&navigating&&!exploring)camera.stop();
        return;
      }
      if(input.centerRequest>centerRequest){
        centerRequest=input.centerRequest;mode(false);
        camera.recenter(point,navigating,input.reducedMotion,true);
        last=[...point];lastCameraPoint=[...point];lastBearing=input.bearing;
        manualZoom=false;nearTurnZoom=false;
        return;
      }
      if(!navigating)return;
      // A stationary GPS fix can drift several meters every 2 seconds, even
      // though the speedometer remains at 0 km/h. Keep the live marker fresh,
      // but do not restart MapLibre's 450 ms easing on each noisy fix.
      const stopped=Number.isFinite(input.speedMetersPerSecond)&&
        input.speedMetersPerSecond!=null&&input.speedMetersPerSecond<1.4;
      const positionThreshold=input.followDurationMs===undefined?0.000009:1e-9;
      const changed=!lastCameraPoint||!hadFix||
        ((!stopped||input.followDurationMs!==undefined)&&Math.abs(lastCameraPoint[0]-point[0])+Math.abs(lastCameraPoint[1]-point[1])>positionThreshold) ||
        ((!stopped||input.bearingIsDevice===true||input.bearingIsRoad===true)&&input.bearing!==undefined&&input.bearing!==lastBearing);
      if(!exploring){
        if(!lastCameraPoint){
          camera.firstGpsFix(point,input.reducedMotion);
          lastCameraPoint=[...point];lastBearing=input.bearing;
          // Establish the close navigation view once. A turn on this same
          // sample must not immediately replace the initial zoom/position.
        }else{
          // MapLibre easing belongs to one camera owner. A turn zoom already
          // includes the updated center, so avoid issuing follow()+zoomToTurn()
          // as competing animations on the same GPS sample.
          const zoomed=turnZoom(input,point);
          if(zoomed){
            lastCameraPoint=[...point];lastBearing=input.bearing;
          }else if(tracked){
            // frame() places the camera; a follow easing would fight it. A
            // north/course toggle while no frame runs (stopped) applies now.
            if(input.followUser&&input.bearing!==undefined&&input.bearing!==lastBearing)
              camera.follow(lastFrame??point,input.reducedMotion);
            lastCameraPoint=[...point];lastBearing=input.bearing;
          }else if(changed&&input.followUser){
            // Heading can rotate while stopped; do not follow GPS stationary drift.
            const target=stopped&&input.followDurationMs===undefined?lastCameraPoint:point;
            camera.follow(target,input.reducedMotion,input.followDurationMs);
            lastCameraPoint=[...target];lastBearing=input.bearing;
          }
        }
      }
      last=[...point];
    }
  };
}
