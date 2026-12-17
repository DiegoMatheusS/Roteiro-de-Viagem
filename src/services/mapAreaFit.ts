import type {Place} from '../types/admin';

/** A request to frame a set of points. A new `key` asks for a new camera
 * move; the same key with other points (places still loading) does not. */
export interface MapAreaFit {
  key:string|number;
  points:readonly [number,number][];
  maxZoom?:number;
}
export interface MapAreaBounds {south:number;west:number;north:number;east:number}

export const MAP_AREA_FIT_MAX_ZOOM=13;
/** Clear of the distance badge, the GPS buttons on the right and the collapsed list. */
export function mapAreaFitPadding(maxZoom=MAP_AREA_FIT_MAX_ZOOM){
  return {topLeft:[36,64] as [number,number],bottomRight:[76,96] as [number,number],maxZoom};
}
/** ~1 km: a single point (or a cluster in one block) gets a city-level frame. */
const MIN_SPAN_DEGREES=0.01;

export function mapAreaBounds(points:readonly [number,number][]):MapAreaBounds|null {
  let south=Infinity,west=Infinity,north=-Infinity,east=-Infinity;
  for(const [lat,lng] of points){
    if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)continue;
    south=Math.min(south,lat);north=Math.max(north,lat);
    west=Math.min(west,lng);east=Math.max(east,lng);
  }
  if(!Number.isFinite(south))return null;
  const padLat=Math.max(0,(MIN_SPAN_DEGREES-(north-south))/2);
  const padLng=Math.max(0,(MIN_SPAN_DEGREES-(east-west))/2);
  return {south:south-padLat,west:west-padLng,north:north+padLat,east:east+padLng};
}

/** Places a screen wants drawn at any zoom (the map only queries its own
 * places from zoom 9). Pins already loaded by the viewport keep their data. */
export function mergePinnedPlaces(loaded:readonly Place[],pinned:readonly Place[]|undefined):Place[] {
  if(!pinned?.length)return loaded as Place[];
  const ids=new Set(loaded.map(place=>place.id));
  return [...loaded,...pinned.filter(place=>!ids.has(place.id))];
}
