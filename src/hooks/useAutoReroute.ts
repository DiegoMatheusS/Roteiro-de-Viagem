import { useEffect,useRef,useState } from 'react';
import type { TripPlan } from '../types';
import { findBlockingRoadClosure, type RoadClosure } from '../services/roadClosures';
import type { DeviceLocation } from '../services/locationService';
import {
  eligibleAutomaticReroute,evaluateOffRoute,initialOffRouteState,
  requestAutomaticReroute,confirmStopArrival,initialStopArrivalState,
  routeNeedsRefreshAfterStop,isReliableStopRefreshFix,canApplyRerouteFromLatestGps,REROUTE_COOLDOWN_MS,REROUTE_MAX_BACKOFF_MS,withRerouteTimeout,
  eligibleWaypointReroute,pendingRouteWaypoints,requestWaypointReroute,carCourse,
  type ReroutedNavigation
} from '../services/autoReroute';

export type AutoRerouteNotice='idle'|'recalculating'|'updated'|'unavailable';

/** GPS monitoring remains local. A road-network request starts only after
 * reliable fixes confirm real motion away from the route. Verified itineraries
 * keep their stops; scenic routes, tourist circuits and map-adjusted routes are
 * recalculated through their pass-through points still ahead. */
export function useAutoReroute(options:{
  trip:TripPlan;position:DeviceLocation|null;trackedDistanceKm:number;
  roadClosures?: RoadClosure[]; blockedByClosure?: boolean;
  enabled:boolean;onReroute:(next:ReroutedNavigation)=>void;
  onStopVisited:(stopId:string)=>void;
}):AutoRerouteNotice{
  const [notice,setNotice]=useState<AutoRerouteNotice>('idle');
  const state=useRef(initialOffRouteState());
  const stopArrival=useRef(initialStopArrivalState());
  const lastRouteKey=useRef('');
  const current=useRef(options);current.current=options;
  const inflight=useRef<AbortController|null>(null);
  /** Consecutive failed requests: each one doubles the wait before the next. */
  const failures=useRef(0);
  const noticeTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const clearNotice=()=>{
    if(noticeTimer.current!==null){clearTimeout(noticeTimer.current);noticeTimer.current=null;}
  };
  const routeKey=`${options.trip.id}:${options.trip.navigationReroute?.updatedAt||'original'}`;
  useEffect(()=>{
    const oldTrip=lastRouteKey.current.split(':')[0];
    // Preserve the request throttle when a request replaces the route.
    const lastAttemptAt=oldTrip===options.trip.id?state.current.lastAttemptAt:0;
    if(oldTrip!==options.trip.id)failures.current=0;
    state.current={...initialOffRouteState(),lastAttemptAt};
    stopArrival.current=initialStopArrivalState();
    lastRouteKey.current=routeKey;
  },[routeKey,options.trip.id]);

  useEffect(()=>{
    if(!options.enabled){
      inflight.current?.abort();inflight.current=null;
      state.current={...state.current,outsideSince:null,outsideCount:0,firstOutside:null,crossingSince:null,crossingCount:0};
      stopArrival.current=initialStopArrivalState();
      clearNotice();setNotice('idle');
    }
    return ()=>{
      inflight.current?.abort();inflight.current=null;
      clearNotice();
    };
  },[options.enabled,options.trip.id]);

  useEffect(()=>{
    const itinerary=eligibleAutomaticReroute(options.trip);
    if(!options.enabled || (!itinerary&&!eligibleWaypointReroute(options.trip)))return;
    const fix=options.position;
    if(!fix){
      state.current={...state.current,outsideSince:null,outsideCount:0,firstOutside:null,crossingSince:null,crossingCount:0};
      stopArrival.current=initialStopArrivalState();
      return;
    }
    const arrival=!itinerary?{state:initialStopArrivalState(),visitedId:null}:confirmStopArrival(stopArrival.current,options.trip,fix);
    stopArrival.current=arrival.state;
    if(arrival.visitedId){
      options.onStopVisited(arrival.visitedId);
      // Await the updated list before asking for a road-network route.
      return;
    }
    if(inflight.current)return;
    const route=options.trip.navigationReroute?.routePath||options.trip.routePath;
    const now=Date.now();
    const needsStopRefresh=itinerary&&routeNeedsRefreshAfterStop(options.trip);
    const canRefresh=(needsStopRefresh || options.blockedByClosure)&&isReliableStopRefreshFix(fix,now)&&
      now-state.current.lastAttemptAt>=REROUTE_COOLDOWN_MS;
    const decision=evaluateOffRoute(state.current,fix,route,now);
    state.current=decision.state;
    if(!canRefresh&&!decision.trigger)return;
    if(canRefresh){
      // A confirmed stop or a closure ahead can require a new route while
      // the driver remains on the original geometry.
      state.current={...state.current,lastAttemptAt:now,
        outsideSince:null,outsideCount:0,firstOutside:null,crossingSince:null,crossingCount:0};
    }
    const controller=new AbortController();
    const plannedVisitKey=(options.trip.navigationVisitedStopIds||[]).join('|');
    const plannedSkipKey=(options.trip.navigationSkippedStopIds||[]).join('|');
    const plannedRouteVersion=options.trip.navigationReroute?.updatedAt||'original';
    inflight.current=controller;
    // A failing server must not be asked again every 8 s for the whole drive:
    // 8 s, 16 s, 32 s, then once a minute until a request works.
    const backOff=()=>{
      failures.current+=1;
      const wait=Math.min(REROUTE_MAX_BACKOFF_MS,REROUTE_COOLDOWN_MS*2**(failures.current-1));
      state.current={...state.current,lastAttemptAt:Math.max(state.current.lastAttemptAt,
        Date.now()+wait-REROUTE_COOLDOWN_MS)};
    };
    clearNotice();setNotice('recalculating');
    // The new route starts the way the car is driving (contramão, U-turn).
    const requestOptions={originBearing:carCourse(fix,state.current.motionCourse??null)};
    const request=withRerouteTimeout(itinerary
      ?requestAutomaticReroute(options.trip,fix.coords,options.trackedDistanceKm,controller.signal,requestOptions)
      :requestWaypointReroute(options.trip,fix.coords,
        pendingRouteWaypoints(options.trip,route,state.current.progressMeters??null,fix.coords),
        options.trackedDistanceKm,controller.signal,requestOptions));
    void request
      .then(next=>{
        if(controller.signal.aborted || !current.current.enabled ||
          current.current.trip.id!==options.trip.id)return;
        // A stop can be confirmed by GPS while OSRM is responding. Never
        // overwrite the newly-updated stop list with an obsolete request.
        if((current.current.trip.navigationVisitedStopIds||[]).join('|')!==plannedVisitKey ||
           (current.current.trip.navigationSkippedStopIds||[]).join('|')!==plannedSkipKey ||
           (current.current.trip.navigationReroute?.updatedAt||'original')!==plannedRouteVersion){
          setNotice('idle');return;
        }
        const live=current.current.position;
        // Do not install a route whose start is now far behind the driver.
        if (!canApplyRerouteFromLatestGps(live, next.originCoords, Date.now(), next.routePath) ||
          findBlockingRoadClosure(next.routePath, [...(options.roadClosures || []), ...(current.current.roadClosures || [])])) {
          backOff();setNotice('unavailable');return;
        }
        failures.current=0;
        current.current.onReroute(next);
        setNotice('updated');
        clearNotice();
        noticeTimer.current=setTimeout(()=>setNotice('idle'),6000);
      })
      .catch(error=>{
        if(controller.signal.aborted)return;
        controller.abort();
        void error; // Network errors do not replace an existing verified route.
        backOff();
        if(current.current.enabled)setNotice('unavailable');
      })
      .finally(()=>{if(inflight.current===controller)inflight.current=null;});
  },[options.enabled,options.trip.id,options.trip.navigationReroute?.updatedAt,
      options.position?.timestamp,options.trackedDistanceKm,options.trip.routePath,
      options.trip.navigationVisitedStopIds,options.trip.navigationSkippedStopIds,options.blockedByClosure]);
  return notice;
}
