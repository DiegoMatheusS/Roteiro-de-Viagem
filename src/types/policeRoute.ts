type Coordinates = [number, number];

export interface PoliceRoute {
  station: { name: string; coords: Coordinates };
  routePath: Coordinates[];
  distanceKm: number;
}

export interface NearbyPoliceStation {
  name: string;
  coords: Coordinates;
  /** Straight-line distance; the road distance is usually longer. */
  distanceKm: number;
  address?: string;
  phone?: string;
}

export const POLICE_ROUTE_BLUE = '#1d4ed8';
export const POLICE_ROUTE_RED = '#dc2626';
