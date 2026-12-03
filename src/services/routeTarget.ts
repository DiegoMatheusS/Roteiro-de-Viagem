/** Routes end at the arrival point (parking or entrance) when the admin registered one. */
export function routeCoordinates<T extends {coords?:[number,number];routeCoords?:[number,number]}>(place:T):[number,number]|undefined{
  return place.routeCoords ?? place.coords;
}
export function placeRouteCoordinates(place:{lat:number;lng:number;arrivalLat?:number;arrivalLng?:number}):[number,number]{
  return Number.isFinite(place.arrivalLat)&&Number.isFinite(place.arrivalLng)?[place.arrivalLat!,place.arrivalLng!]:[place.lat,place.lng];
}
