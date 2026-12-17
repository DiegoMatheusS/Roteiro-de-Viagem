type Coordinates = [number, number];

/** 'osm': public OpenStreetMap data, used only where the admin registered no unit nearby. */
export type PoliceSource = 'osm';

export interface PoliceRoute {
  station: { name: string; coords: Coordinates; source?: PoliceSource };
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
  source?: PoliceSource;
}

export const POLICE_ROUTE_BLUE = '#1d4ed8';
export const POLICE_ROUTE_RED = '#dc2626';
