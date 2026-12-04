import {addProtocol} from 'maplibre-gl';
import {indexedDbRouteMapStore,SHARED_ROUTE,type RouteMapStore,type SavedRouteMap} from './routeMapStore';
import {routeMapTiles,sampleRoute,type RouteMapPoint} from './routeMapTiles';

/** The street map (OpenFreeMap) is loaded through this protocol. Online it
 * behaves like a normal request; when the network fails, MapLibre receives the
 * copy saved for the route. OpenFreeMap terms (openfreemap.org/tos) allow
 * offline downloads started by the user, of at most 3,000 tiles and 50 MB
 * each, with at most 4 parallel requests and an app User-Agent. */
export const ROUTE_MAP_PROTOCOL='ruavo-ofm';
export const ROUTE_MAP_HOST='tiles.openfreemap.org';
export const ROUTE_MAP_MAX_TILES=3000;
export const ROUTE_MAP_MAX_BYTES=50_000_000;
export const ROUTE_MAP_PARALLEL=4;
const MAX_SAVED_ROUTES=4;
const SAVED_ROUTE_DAYS=30;
const NETWORK_TIMEOUT_MS=8000;
const GLYPH_RANGES=['0-255','256-511','8192-8447'];
const HTTPS_PREFIX=`https://${ROUTE_MAP_HOST}/`;
const PROTOCOL_PREFIX=`${ROUTE_MAP_PROTOCOL}://${ROUTE_MAP_HOST}/`;
const TILE_URL=/^https:\/\/tiles\.openfreemap\.org\/([a-z0-9_-]+)\/[^/]+\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.pbf$/i;

/** Rewrites an OpenFreeMap https URL to the caching protocol. */
export function cachedMapUrl(url:string):string{
  return url.startsWith(HTTPS_PREFIX)?PROTOCOL_PREFIX+url.slice(HTTPS_PREFIX.length):url;
}
/** The https URL for a protocol URL, or null for anything else. */
export function networkMapUrl(url:string):string|null{
  if(!url.startsWith(PROTOCOL_PREFIX))return null;
  const rest=url.slice(PROTOCOL_PREFIX.length);
  if(rest.includes('..')||rest.includes('://')||rest.startsWith('/'))return null;
  return HTTPS_PREFIX+rest;
}
/** Tiles are keyed without the data version in their URL, so a map saved
 * last week still serves a style that now points to a newer version. */
export function mapResourceKey(httpsUrl:string):string{
  const tile=TILE_URL.exec(httpsUrl);
  if(tile)return `tile/${tile[1]}/${tile[2]}/${tile[3]}/${tile[4]}`;
  const noQuery=httpsUrl.split(/[?#]/)[0];
  try{return decodeURIComponent(noQuery);}catch{return noQuery;}
}
export const isMapTileKey=(key:string)=>key.startsWith('tile/');

/** Style and TileJSON documents point MapLibre back to the protocol. */
export function rewriteMapDocument(doc:unknown):unknown{
  if(!doc||typeof doc!=='object')return doc;
  const copy=structuredClone(doc) as Record<string,any>;
  if(Array.isArray(copy.tiles))copy.tiles=copy.tiles.map((t:unknown)=>typeof t==='string'?cachedMapUrl(t):t);
  if(typeof copy.glyphs==='string')copy.glyphs=cachedMapUrl(copy.glyphs);
  if(typeof copy.sprite==='string')copy.sprite=cachedMapUrl(copy.sprite);
  else if(Array.isArray(copy.sprite))copy.sprite=copy.sprite.map((s:any)=>
    s&&typeof s.url==='string'?{...s,url:cachedMapUrl(s.url)}:s);
  if(copy.sources&&typeof copy.sources==='object'){
    for(const source of Object.values(copy.sources) as Record<string,any>[]){
      if(!source||typeof source!=='object')continue;
      if(typeof source.url==='string')source.url=cachedMapUrl(source.url);
      if(Array.isArray(source.tiles))source.tiles=source.tiles.map((t:unknown)=>typeof t==='string'?cachedMapUrl(t):t);
    }
  }
  return copy;
}

type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
export interface RouteMapDeps {store:RouteMapStore;fetch:Fetcher;online:()=>boolean;now:()=>number}
const defaultDeps=():RouteMapDeps=>({
  store:indexedDbRouteMapStore,
  fetch:(url,init)=>fetch(url,init),
  online:()=>typeof navigator==='undefined'||navigator.onLine!==false,
  now:()=>Date.now()
});

async function fetchBytes(deps:RouteMapDeps,url:string,signal?:AbortSignal):Promise<{data:ArrayBuffer;contentType:string;empty:boolean}>{
  const controller=new AbortController();
  const stop=()=>controller.abort();
  signal?.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,NETWORK_TIMEOUT_MS);
  try{
    const response=await deps.fetch(url,{signal:controller.signal,credentials:'omit'});
    // An empty tile (sea, no data) is a valid answer worth saving.
    if(response.status===204||response.status===404)
      return {data:new ArrayBuffer(0),contentType:'application/x-protobuf',empty:true};
    if(!response.ok)throw Error(`Mapa respondeu ${response.status}.`);
    return {data:await response.arrayBuffer(),contentType:response.headers.get('content-type')||'application/octet-stream',empty:false};
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
}

function asType(data:ArrayBuffer,type:string|undefined):unknown{
  if(type==='json')return rewriteMapDocument(JSON.parse(new TextDecoder().decode(data)));
  if(type==='string')return new TextDecoder().decode(data);
  return data;
}

/** Loads a protocol URL: saved tiles first (no data use, works without
 * signal), everything else from the network with the saved copy as backup. */
export async function loadRouteMapResource(url:string,type:string|undefined,signal?:AbortSignal,
  deps:RouteMapDeps=defaultDeps()):Promise<{data:unknown}>{
  const httpsUrl=networkMapUrl(url);
  if(!httpsUrl)throw Error('Endereço de mapa não permitido.');
  const key=mapResourceKey(httpsUrl);
  const saved=async()=>{try{return await deps.store.getResource(key);}catch{return null;}};
  if(isMapTileKey(key)){
    const stored=await saved();
    if(stored)return {data:asType(stored.data,type)};
  }
  let networkError:unknown=Error('Sem internet.');
  if(deps.online()){
    try{
      const {data}=await fetchBytes(deps,httpsUrl,signal);
      return {data:asType(data,type)};
    }catch(error){
      if(signal?.aborted)throw error;
      networkError=error;
    }
  }
  if(!isMapTileKey(key)){
    const stored=await saved();
    if(stored)return {data:asType(stored.data,type)};
  }
  throw networkError;
}

let protocolInstalled=false;
export function registerRouteMapProtocol():void{
  if(protocolInstalled)return;
  addProtocol(ROUTE_MAP_PROTOCOL,(params,abortController)=>
    loadRouteMapResource(params.url,params.type,abortController.signal));
  protocolInstalled=true;
}

export interface RouteMapStatus {
  routeId:string;state:'none'|'partial'|'complete';
  savedTiles:number;totalTiles:number;bytes:number;coveredKm:number;routeKm:number;
}
const statusOf=(routeId:string,route:SavedRouteMap|null):RouteMapStatus=>!route
  ?{routeId,state:'none',savedTiles:0,totalTiles:0,bytes:0,coveredKm:0,routeKm:0}
  :{routeId,state:route.nextIndex>=route.totalTiles?'complete':'partial',savedTiles:route.savedTiles,
    totalTiles:route.totalTiles,bytes:route.bytes,coveredKm:route.coveredKm,routeKm:route.routeKm};
export async function routeMapStatus(routeId:string,deps:RouteMapDeps=defaultDeps()):Promise<RouteMapStatus>{
  try{return statusOf(routeId,await deps.store.getRoute(routeId));}
  catch{return statusOf(routeId,null);}
}

/** Fonts the style uses, as MapLibre asks for them ("A,B"). */
function fontStacks(style:Record<string,any>):string[]{
  const stacks=new Set<string>();
  for(const layer of Array.isArray(style.layers)?style.layers:[]){
    const fonts=layer?.layout?.['text-font'];
    if(Array.isArray(fonts)&&fonts.length&&fonts.every((f:unknown)=>typeof f==='string'))stacks.add(fonts.join(','));
  }
  return [...stacks].slice(0,8);
}
function spriteUrls(sprite:unknown):string[]{
  const bases=typeof sprite==='string'?[sprite]:Array.isArray(sprite)
    ?sprite.map((s:any)=>s?.url).filter((u:unknown):u is string=>typeof u==='string'):[];
  return bases.filter(b=>b.startsWith(HTTPS_PREFIX))
    .flatMap(base=>['','@2x'].flatMap(ratio=>[`${base}${ratio}.json`,`${base}${ratio}.png`]));
}

async function saveShared(deps:RouteMapDeps,url:string,signal?:AbortSignal):Promise<ArrayBuffer>{
  const key=mapResourceKey(url);
  try{
    const {data,contentType}=await fetchBytes(deps,url,signal);
    await deps.store.putResource(key,SHARED_ROUTE,data,contentType);
    return data;
  }catch(error){
    // Offline or provider hiccup: an earlier saved copy is good enough.
    const stored=await deps.store.getResource(key).catch(()=>null);
    if(stored)return stored.data;
    throw error;
  }
}

/** Removes old saved routes so the phone does not fill up. */
async function pruneRoutes(deps:RouteMapDeps,keepId:string):Promise<void>{
  const routes=(await deps.store.listRoutes()).filter(route=>route.id!==keepId)
    .sort((a,b)=>b.updatedAt-a.updatedAt);
  const cutoff=deps.now()-SAVED_ROUTE_DAYS*86400000;
  for(const [index,route] of routes.entries())
    if(index>=MAX_SAVED_ROUTES-1||route.updatedAt<cutoff)await deps.store.deleteRoute(route.id);
}

export interface RouteMapDownloadInput {
  routeId:string;tripId:string;path:readonly RouteMapPoint[];styleUrl:string;
  signal?:AbortSignal;onProgress?:(status:RouteMapStatus)=>void;
}
/** Saves the map along the route, from where the previous download stopped.
 * Each call is one user-started download within the provider's limits; a long
 * route is saved over several calls ("next stretch"). */
export async function downloadRouteMap(input:RouteMapDownloadInput,deps:RouteMapDeps=defaultDeps()):Promise<RouteMapStatus>{
  const {routeId,tripId,path,styleUrl,signal,onProgress}=input;
  if(!styleUrl.startsWith(HTTPS_PREFIX))throw Error('Este estilo de mapa não pode ser salvo.');
  if(!deps.online())throw Error('Conecte-se à internet para salvar o mapa da rota.');
  const samples=sampleRoute(path);
  if(samples.length<2)throw Error('Rota sem traçado para salvar.');
  const routeKm=Number(samples[samples.length-1].alongKm.toFixed(1));
  await pruneRoutes(deps,routeId).catch(()=>{});

  const style=JSON.parse(new TextDecoder().decode(await saveShared(deps,styleUrl,signal))) as Record<string,any>;
  let template='',minZoom=0,maxZoom=14;
  for(const source of Object.values(style.sources||{}) as Record<string,any>[]){
    if(source?.type!=='vector')continue;
    let tileJson:Record<string,any>=source;
    if(typeof source.url==='string'&&source.url.startsWith(HTTPS_PREFIX))
      tileJson=JSON.parse(new TextDecoder().decode(await saveShared(deps,source.url,signal)));
    const tiles=Array.isArray(tileJson.tiles)?tileJson.tiles.filter((t:unknown)=>typeof t==='string'&&TILE_URL.test(
      t.replace('{z}','0').replace('{x}','0').replace('{y}','0'))):[];
    if(tiles.length){
      template=tiles[0];
      minZoom=Number.isInteger(tileJson.minzoom)?tileJson.minzoom:0;
      maxZoom=Math.min(14,Number.isInteger(tileJson.maxzoom)?tileJson.maxzoom:14);
      break;
    }
  }
  if(!template)throw Error('O mapa não informou onde ficam as ruas.');
  const extras=[...spriteUrls(style.sprite),
    ...(typeof style.glyphs==='string'&&style.glyphs.startsWith(HTTPS_PREFIX)
      ?fontStacks(style).flatMap(stack=>GLYPH_RANGES.map(range=>
        style.glyphs.replace('{fontstack}',encodeURIComponent(stack)).replace('{range}',range))):[])];
  for(const url of extras){
    if(signal?.aborted)throw Error('Download cancelado.');
    if(await deps.store.getResource(mapResourceKey(url)).catch(()=>null))continue;
    // A missing sprite or font only costs icons/labels, never the streets.
    await saveShared(deps,url,signal).catch(()=>{});
  }

  const tiles=routeMapTiles(path,{minZoom:Math.max(minZoom,5),maxZoom});
  const now=deps.now();
  let route=await deps.store.getRoute(routeId);
  if(!route||route.totalTiles!==tiles.length)
    route={id:routeId,tripId,totalTiles:tiles.length,nextIndex:0,savedTiles:0,bytes:0,
      coveredKm:0,routeKm,createdAt:now,updatedAt:now};
  let requests=0,bytes=0;
  const report=async()=>{
    route!.updatedAt=deps.now();
    route!.coveredKm=route!.nextIndex>=tiles.length?routeKm:Math.min(routeKm,tiles[route!.nextIndex]?.alongKm??0);
    await deps.store.putRoute(route!);
    onProgress?.(statusOf(routeId,route));
  };
  while(route.nextIndex<tiles.length&&requests<ROUTE_MAP_MAX_TILES&&bytes<ROUTE_MAP_MAX_BYTES){
    if(signal?.aborted){await report();throw Error('Download cancelado.');}
    const batch:typeof tiles=[];
    for(let i=route.nextIndex;i<tiles.length&&batch.length<ROUTE_MAP_PARALLEL&&requests+batch.length<ROUTE_MAP_MAX_TILES;i++)
      batch.push(tiles[i]);
    const results=await Promise.allSettled(batch.map(async tile=>{
      const url=template.replace('{z}',String(tile.z)).replace('{x}',String(tile.x)).replace('{y}',String(tile.y));
      const key=mapResourceKey(url);
      if(await deps.store.putResource(key,routeId))return {fetched:false,bytes:0};
      const {data,contentType}=await fetchBytes(deps,url,signal);
      await deps.store.putResource(key,routeId,data,contentType);
      return {fetched:true,bytes:data.byteLength};
    }));
    const failure=results.find(result=>result.status==='rejected') as PromiseRejectedResult|undefined;
    for(const result of results)if(result.status==='fulfilled'){
      if(result.value.fetched)requests++;
      bytes+=result.value.bytes;route.bytes+=result.value.bytes;
    }
    if(failure){
      // Keep what is saved; the next tap continues from the first missing tile.
      const firstFailed=results.findIndex(result=>result.status==='rejected');
      route.nextIndex+=firstFailed;route.savedTiles=route.nextIndex;
      await report();
      if(signal?.aborted)throw Error('Download cancelado.');
      throw Error(deps.online()?'O servidor do mapa não respondeu. Tente de novo em instantes.':
        'A internet caiu. O que já foi salvo continua no aparelho.');
    }
    route.nextIndex+=batch.length;route.savedTiles=route.nextIndex;
    if(route.nextIndex%40<ROUTE_MAP_PARALLEL||route.nextIndex>=tiles.length)await report();
  }
  await report();
  return statusOf(routeId,route);
}
