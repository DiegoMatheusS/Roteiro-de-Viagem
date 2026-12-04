import type { Coordinates, MapFetch } from './maps';
import { sampleRoutePath } from '../src/types/itinerary';

/** Live-traffic travel time of each exact road path (TomTom Routing,
 * reconstructed from the path's own points, so the geometry shown is not
 * replaced). Returns null for the whole set when the key is missing or any
 * path cannot be timed: routes are only compared on the same data source. */
export async function liveTrafficSeconds(paths:Coordinates[][],fetcher:MapFetch,
  key=(process.env.TOMTOM_TRAFFIC_API_KEY||'').trim()):Promise<number[]|null>{
  if(!key||!paths.length||paths.length>4)return null;
  const time=async(path:Coordinates[]):Promise<number|null>=>{
    if(path.length<2)return null;
    const points=sampleRoutePath(path,120);
    const ends=[points[0],points[points.length-1]].map(([lat,lng])=>`${lat.toFixed(6)},${lng.toFixed(6)}`).join(':');
    try{
      const response=await fetcher(`https://api.tomtom.com/routing/1/calculateRoute/${ends}/json?`+
        new URLSearchParams({key,traffic:'true',travelMode:'car',routeType:'fastest'}).toString(),{
        method:'POST',signal:AbortSignal.timeout(6000),redirect:'manual',
        headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({supportingPoints:points.map(([latitude,longitude])=>({latitude,longitude}))})
      } as RequestInit);
      if(!response.ok)return null;
      const data=await response.json() as {routes?:{summary?:{travelTimeInSeconds?:unknown}}[]};
      const seconds=data?.routes?.[0]?.summary?.travelTimeInSeconds;
      return typeof seconds==='number'&&Number.isFinite(seconds)&&seconds>0&&seconds<7*86400?seconds:null;
    }catch{return null;}
  };
  const seconds=await Promise.all(paths.map(time));
  return seconds.every((value):value is number=>value!==null)?seconds:null;
}
