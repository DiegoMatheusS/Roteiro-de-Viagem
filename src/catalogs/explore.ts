import {SAO_PAULO_EXPLORE_CATALOG} from './saoPauloExplore';
import {OUTDOOR_EXPLORE_CATALOG} from './outdoorExplore';
import {ROADS_AND_VENUES_EXPLORE_CATALOG} from './roadsAndVenuesExplore';
import {SAO_PAULO_TRAVEL_EXPLORE_CATALOG} from './saoPauloTravelExplore';

export const EXPLORE_CATALOG = [
  ...SAO_PAULO_EXPLORE_CATALOG,
  ...OUTDOOR_EXPLORE_CATALOG,
  ...ROADS_AND_VENUES_EXPLORE_CATALOG,
  ...SAO_PAULO_TRAVEL_EXPLORE_CATALOG,
];
