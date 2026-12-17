import type {Place} from '../types/admin';
import {PLACE_KINDS,TOURIST_PLACE_KINDS} from '../types/admin';
import {isPolicePlace,placeIconKind} from './placeIconKind';
import type {ExploreArea, ExploreCoords, ExploreFilter, ExplorePlace} from '../types/explore';
import {EXPLORE_CATALOG} from '../catalogs/explore';
import {EXPLORE_ALL_REGIONS_ID,EXPLORE_ALL_REGIONS_LABEL,EXPLORE_CURATED_STATE,EXPLORE_REGIONS,EXPLORE_STATE_NAMES,type ExploreRegion} from '../catalogs/exploreRegions';

const touristKinds = new Set<string>(TOURIST_PLACE_KINDS);
const natureKinds = new Set(['park', 'square', 'waterfall', 'lake', 'nature_reserve', 'trail', 'beach', 'viewpoint']);
const cultureKinds = new Set(['museum', 'theatre', 'historic', 'church', 'bridge', 'tourist_street']);
const businessKinds=new Set(['restaurant','supermarket','shopping','inn','cafe','hotel','other']);
export const EXPLORE_AREA_LABELS: Record<ExploreArea, string> = Object.fromEntries([
  [EXPLORE_ALL_REGIONS_ID,EXPLORE_ALL_REGIONS_LABEL],...EXPLORE_REGIONS.map(region=>[region.id,region.label])
]);

interface CompiledRegions {byCity:Map<string,ExploreRegion[]>;stateDefault:Map<string,ExploreRegion>;stateNames:Map<string,string>}
const compiledRegions=new WeakMap<readonly ExploreRegion[],CompiledRegions>();
function compileRegions(regions:readonly ExploreRegion[]):CompiledRegions {
  let compiled=compiledRegions.get(regions);
  if(compiled)return compiled;
  compiled={byCity:new Map(),stateDefault:new Map(),stateNames:new Map(
    Object.entries(EXPLORE_STATE_NAMES).map(([code,name])=>[normalizeExploreText(name),code]))};
  for(const region of regions){
    if(region.stateDefault&&!compiled.stateDefault.has(region.state))compiled.stateDefault.set(region.state,region);
    for(const city of region.cities||[]){
      const key=normalizeExploreText(city);
      compiled.byCity.set(key,[...(compiled.byCity.get(key)||[]),region]);
    }
  }
  compiledRegions.set(regions,compiled);
  return compiled;
}

/** Região do seletor do Explorar a que o lugar pertence, pela lista de dados
 * em catalogs/exploreRegions.ts. Lugares fora de todas as regiões ficam só
 * em "Todas as regiões". */
export function exploreArea(place: ExplorePlace, regions: readonly ExploreRegion[] = EXPLORE_REGIONS): Exclude<ExploreArea, 'all'> | undefined {
  const {byCity,stateDefault,stateNames}=compileRegions(regions);
  const tail=/,\s*([^,]+?)(?:,\s*Brasil)?\s*$/i.exec(place.address)?.[1]?.trim()||'';
  const state=/^[A-Za-z]{2}$/.test(tail)?tail.toUpperCase():stateNames.get(normalizeExploreText(tail));
  const city=byCity.get(normalizeExploreText(place.city))?.find(region=>!state||region.state===state);
  if(city)return city.id;
  const fallbackState=state??(place.curated?EXPLORE_CURATED_STATE:undefined);
  return fallbackState?stateDefault.get(fallbackState)?.id:undefined;
}

export function normalizeExploreText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\bsao thome(?= das letras\b|$)/g, 'sao tome');
}

export function exploreDistanceKm(from: ExploreCoords, to: ExploreCoords): number {
  const rad = Math.PI / 180;
  const dLat = (to[0] - from[0]) * rad, dLon = (to[1] - from[1]) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(from[0] * rad) * Math.cos(to[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sourceToExplore(place: Place): ExplorePlace {
  const resolvedKind=placeIconKind(place.kind,place.name);
  const parts = place.address.split(',').map(part => part.trim()).filter(Boolean);
  const city = resolvedKind === 'city' ? place.address : parts.length > 1 ? parts[parts.length - 2] : parts[0] || '';
  const category = businessKinds.has(resolvedKind)?PLACE_KINDS.find(type=>type.id===resolvedKind)!.label:resolvedKind === 'scenic_road' ? 'Estrada' :
    resolvedKind === 'city' ? 'Cidade' : cultureKinds.has(resolvedKind) || resolvedKind === 'landmark' ? 'Cultura' : 'Natureza';
  return {id: place.id, name: place.name, coords: [place.lat, place.lng],
    kind: resolvedKind, address: place.address, category, city, sourceUrl: place.sourceUrl, tourismPurpose: place.tourismPurpose,
    ...(Number.isFinite(place.arrivalLat) && Number.isFinite(place.arrivalLng) ? {routeCoords: [place.arrivalLat!, place.arrivalLng!] as ExploreCoords} : {})};
}

/** Prefer verified editorial photos without duplicating the same imported attraction. */
export function mergeExplorePlaces(
  imported: Place[], origin?: ExploreCoords,
  catalog: readonly ExplorePlace[] = EXPLORE_CATALOG
): ExplorePlace[] {
  const result = [...catalog];
  const names = new Map<string, number[]>();
  for (const [index, place] of catalog.entries()) {
    for (const name of [place.name, ...(place.aliases || [])]) {
      const key = normalizeExploreText(name);
      names.set(key, [...(names.get(key) || []), index]);
    }
  }
  for (const source of imported) {
    if (!source.active || isPolicePlace(source) || !(touristKinds.has(placeIconKind(source.kind,source.name))||businessKinds.has(placeIconKind(source.kind,source.name))) ||
      !Number.isFinite(source.lat) || !Number.isFinite(source.lng) ||
      Math.abs(source.lat) > 90 || Math.abs(source.lng) > 180) continue;
    const place = sourceToExplore(source);
    const name = normalizeExploreText(place.name);
    const duplicates = names.get(name) || [];
    const sameId = result.findIndex(candidate => candidate.id === place.id);
    const index = sameId >= 0 ? sameId : duplicates.find(candidate => exploreDistanceKm(result[candidate].coords, place.coords) <= 2);
    if (index !== undefined) {
      if (place.tourismPurpose) {
        result[index] = { ...result[index], id: place.id, coords: place.coords, sourceUrl: place.sourceUrl,
          tourismPurpose: place.tourismPurpose };
      }
      continue;
    }
    names.set(name, [...duplicates, result.length]);
    result.push(place);
  }
  return origin ? result.sort((a, b) => exploreDistanceKm(origin, a.coords) - exploreDistanceKm(origin, b.coords)) : result;
}

export function filterExplorePlaces(
  places: readonly ExplorePlace[], filter: ExploreFilter, query: string, origin?: ExploreCoords,
  area: ExploreArea = 'all'
): ExplorePlace[] {
  const terms = normalizeExploreText(query).split(' ').filter(Boolean);
  return places.filter(place => {
    if (place.kind === 'police') return false;
    if (area !== 'all' && exploreArea(place) !== area) return false;
    // A destination explicitly searched for remains reachable beyond the nearby radius.
    if (filter === 'near' && origin && !terms.length && exploreDistanceKm(origin, place.coords) > 120) return false;
    if (filter === 'nature' && !natureKinds.has(place.kind)) return false;
    if (filter === 'businesses' && !businessKinds.has(place.kind)) return false;
    if (filter === 'waterfalls' && place.kind !== 'waterfall') return false;
    if (filter === 'lakes' && place.kind !== 'lake') return false;
    if (filter === 'parks' && !['park','square','nature_reserve'].includes(place.kind)) return false;
    if (filter === 'racetracks' && place.category !== 'Autódromos') return false;
    if (filter === 'culture' && place.category !== 'Cultura' && !cultureKinds.has(place.kind)) return false;
    if (filter === 'road' && place.kind !== 'scenic_road' && place.category !== 'Estrada') return false;
    if (filter === 'cities' && place.kind !== 'city') return false;
    if ((filter === 'vacation' || filter === 'day_trip') && place.tourismPurpose !== filter) return false;
    const text = normalizeExploreText([place.name, place.city, place.address, place.category, ...(place.aliases || [])].join(' '));
    return terms.every(term => text.includes(term));
  });
}

/** Pontos que o mapa enquadra ao escolher uma região: os passeios listados
 * nela ou, sem nenhum, a área cadastrada da região. */
export function exploreRegionFitPoints(
  places: readonly Pick<ExplorePlace,'coords'>[], area: ExploreArea,
  regions: readonly ExploreRegion[] = EXPLORE_REGIONS
): ExploreCoords[] {
  const points=places.map(place=>place.coords).filter(([lat,lng])=>
    Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180);
  if(points.length)return points.map(([lat,lng])=>[lat,lng]);
  const bounds=regions.find(region=>region.id===area)?.bounds;
  return bounds?[[bounds.south,bounds.west],[bounds.north,bounds.east]]:[];
}

/** The map's place shape, so the map can draw and open a listed passeio. */
export function explorePlaceToMapPlace(place: ExplorePlace): Place {
  return {id:place.id,name:place.name,kind:place.kind as Place['kind'],lat:place.coords[0],lng:place.coords[1],
    address:place.address,sourceUrl:place.sourceUrl||'',description:'',website:'',phone:'',active:true,
    ...(place.tourismPurpose?{tourismPurpose:place.tourismPurpose}:{}),
    ...(place.routeCoords?{arrivalLat:place.routeCoords[0],arrivalLng:place.routeCoords[1]}:{})};
}
