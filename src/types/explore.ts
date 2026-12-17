import type {TourismPurpose} from './admin';

export type ExploreCoords = [number, number];
export type ExploreFilter = 'all' | 'near' | 'nature' | 'culture' | 'road' | 'cities' | 'waterfalls' | 'lakes' | 'parks' | 'racetracks' | 'businesses' | TourismPurpose;
/** 'all' ou o id de uma região de catalogs/exploreRegions.ts. */
export type ExploreArea = string;

export interface ExplorePlace {
  id: string;
  name: string;
  aliases?: string[];
  coords: ExploreCoords;
  kind: string;
  address: string;
  category: string;
  city: string;
  photo?: string;
  photoCredit?: string;
  photoPage?: string;
  photoLicense?: string;
  sourceUrl?: string;
  coordinateSource?: string;
  curated?: boolean;
  tourismPurpose?: TourismPurpose;
  /** Arrival point (parking or entrance) when it differs from the attraction itself. */
  routeCoords?: ExploreCoords;
}
