import test from 'node:test';
import assert from 'node:assert/strict';
import {routeMapTiles,routeMapSignature,type RouteMapPoint} from '../src/services/routeMapTiles';
import {memoryRouteMapStore} from '../src/services/routeMapStore';
import {cachedMapUrl,networkMapUrl,mapResourceKey,rewriteMapDocument,loadRouteMapResource,
  downloadRouteMap,routeMapStatus,ROUTE_MAP_MAX_TILES,ROUTE_MAP_PARALLEL,type RouteMapDeps} from '../src/services/routeMapCache';

const STYLE='https://tiles.openfreemap.org/styles/positron';
const TILEJSON='https://tiles.openfreemap.org/planet';
const TEMPLATE='https://tiles.openfreemap.org/planet/20261201_001001_pt/{z}/{x}/{y}.pbf';
const style={version:8,sources:{openmaptiles:{type:'vector',url:TILEJSON}},
  sprite:'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  layers:[{id:'label',type:'symbol',layout:{'text-font':['Noto Sans Regular']}}]};
const tileJson={tiles:[TEMPLATE],minzoom:0,maxzoom:14};
// São Paulo → ~12 km east.
const shortRoute:RouteMapPoint[]=[[-23.55,-46.63],[-23.55,-46.6],[-23.54,-46.52]];
const longRoute:RouteMapPoint[]=[[-23.55,-46.63],[-22.9,-43.2],[-19.9,-43.9],[-15.8,-47.9],[-3.7,-38.5]];

function fakeNetwork(options:{tileBytes?:number;failAfter?:number}={}){
  const calls:string[]=[];let active=0,maxActive=0,tiles=0;
  const fetcher=async(url:string)=>{
    calls.push(url);active++;maxActive=Math.max(maxActive,active);
    await new Promise(resolve=>setTimeout(resolve,1));
    active--;
    if(url===STYLE)return new Response(JSON.stringify(style),{headers:{'content-type':'application/json'}});
    if(url===TILEJSON)return new Response(JSON.stringify(tileJson),{headers:{'content-type':'application/json'}});
    if(url.endsWith('.pbf')&&url.includes('/planet/')){
      tiles++;
      if(options.failAfter!==undefined&&tiles>options.failAfter)throw new TypeError('Failed to fetch');
      return new Response(new Uint8Array(options.tileBytes??1000));
    }
    return new Response(new Uint8Array(10));
  };
  return {calls,fetcher,get maxActive(){return maxActive;},get tileCalls(){return calls.filter(u=>u.includes('/planet/2')).length;}};
}
function deps(fetcher:RouteMapDeps['fetch'],store=memoryRouteMapStore(),online=true):RouteMapDeps&{store:ReturnType<typeof memoryRouteMapStore>}{
  return {store,fetch:fetcher,online:()=>online,now:()=>Date.now()};
}

test('route tiles start at the origin and list parents before each tile',()=>{
  const tiles=routeMapTiles(shortRoute);
  assert.ok(tiles.length>10);
  const seen=new Set<string>();
  for(const tile of tiles){
    if(tile.z>6)assert.ok(seen.has(`${tile.z-1}/${Math.floor(tile.x/2)}/${Math.floor(tile.y/2)}`),'parent first');
    seen.add(`${tile.z}/${tile.x}/${tile.y}`);
  }
  assert.equal(new Set(tiles.map(t=>`${t.z}/${t.x}/${t.y}`)).size,tiles.length,'no duplicates');
  const along=tiles.map(t=>t.alongKm);
  assert.deepEqual(along,[...along].sort((a,b)=>a-b),'ordered along the route');
  assert.ok(tiles.every(t=>t.z>=6&&t.z<=14));
});

test('route signature changes with the geometry only',()=>{
  assert.equal(routeMapSignature(shortRoute),routeMapSignature(shortRoute.map(p=>[...p] as RouteMapPoint)));
  assert.notEqual(routeMapSignature(shortRoute),routeMapSignature([...shortRoute,[-23.5,-46.5]]));
});

test('only OpenFreeMap URLs go through the protocol, and tiles ignore the data version',()=>{
  assert.equal(cachedMapUrl(STYLE),'ruavo-ofm://tiles.openfreemap.org/styles/positron');
  assert.equal(cachedMapUrl('https://tile.openstreetmap.org/1/1/1.png'),'https://tile.openstreetmap.org/1/1/1.png');
  assert.equal(networkMapUrl('ruavo-ofm://tiles.openfreemap.org/planet'),TILEJSON);
  assert.equal(networkMapUrl('ruavo-ofm://evil.example/x'),null);
  assert.equal(networkMapUrl('ruavo-ofm://tiles.openfreemap.org/../x'),null);
  assert.equal(mapResourceKey('https://tiles.openfreemap.org/planet/20250101_001001_pt/14/1/2.pbf'),
    mapResourceKey('https://tiles.openfreemap.org/planet/20261201_001001_pt/14/1/2.pbf'));
  const rewritten=rewriteMapDocument(style) as typeof style;
  assert.equal(rewritten.sources.openmaptiles.url,'ruavo-ofm://tiles.openfreemap.org/planet');
  assert.match(rewritten.glyphs,/^ruavo-ofm:\/\//);
  assert.match(rewritten.sprite,/^ruavo-ofm:\/\//);
  assert.equal(style.sources.openmaptiles.url,TILEJSON,'original untouched');
  assert.deepEqual((rewriteMapDocument(tileJson) as any).tiles,[cachedMapUrl(TEMPLATE)]);
});

test('saving respects the provider limits and resumes with the next stretch',async()=>{
  const net=fakeNetwork({tileBytes:10});
  const d=deps(net.fetcher);
  const routeId='trip-1:long';
  const first=await downloadRouteMap({routeId,tripId:'trip-1',path:longRoute,styleUrl:STYLE},d);
  assert.equal(first.state,'partial');
  assert.equal(net.tileCalls,ROUTE_MAP_MAX_TILES,'at most 3,000 tiles per download');
  assert.ok(net.maxActive<=ROUTE_MAP_PARALLEL,'at most 4 parallel requests');
  assert.ok(first.coveredKm>0&&first.coveredKm<first.routeKm);
  assert.ok(net.calls.some(u=>u.endsWith('ofm@2x.png')));
  assert.ok(net.calls.some(u=>u.includes('/fonts/Noto%20Sans%20Regular/0-255.pbf')));
  const second=await downloadRouteMap({routeId,tripId:'trip-1',path:longRoute,styleUrl:STYLE},d);
  assert.ok(second.savedTiles>first.savedTiles,'continues where it stopped');
  assert.ok(net.tileCalls<=ROUTE_MAP_MAX_TILES*2);
  assert.equal((await routeMapStatus(routeId,d)).savedTiles,second.savedTiles);
});

test('saving stops at 50 MB per download',async()=>{
  const net=fakeNetwork({tileBytes:200_000});
  const status=await downloadRouteMap({routeId:'r:big',tripId:'t',path:longRoute.slice(0,2),styleUrl:STYLE},deps(net.fetcher));
  assert.equal(status.state,'partial');
  assert.ok(status.bytes>=50_000_000&&status.bytes<50_000_000+200_000*ROUTE_MAP_PARALLEL);
});

test('a complete short route is not downloaded twice and shared tiles are reused',async()=>{
  const net=fakeNetwork();
  const d=deps(net.fetcher);
  const status=await downloadRouteMap({routeId:'t:a',tripId:'t',path:shortRoute,styleUrl:STYLE},d);
  assert.equal(status.state,'complete');
  assert.equal(status.coveredKm,status.routeKm);
  const before=net.tileCalls;
  await downloadRouteMap({routeId:'t:b',tripId:'t',path:shortRoute,styleUrl:STYLE},d);
  assert.equal(net.tileCalls,before,'second route reuses saved tiles');
  await d.store.deleteRoute('t:a');
  assert.equal((await routeMapStatus('t:b',d)).state,'complete');
  const tileKeys=[...d.store.resources.keys()].filter(k=>k.startsWith('tile/'));
  assert.ok(tileKeys.length>0,'tiles still owned by the other route');
});

test('a dropped connection keeps what was saved and explains it',async()=>{
  const net=fakeNetwork({failAfter:20});
  let online=true;
  const d:RouteMapDeps={...deps(net.fetcher),online:()=>online};
  const fetcher=d.fetch;d.fetch=async(url,init)=>{
    try{return await fetcher(url,init);}catch(error){online=false;throw error;}
  };
  await assert.rejects(downloadRouteMap({routeId:'t:drop',tripId:'t',path:shortRoute,styleUrl:STYLE},d),/internet caiu/);
  const status=await routeMapStatus('t:drop',d);
  assert.equal(status.state,'partial');
  assert.ok(status.savedTiles>=16&&status.savedTiles<=20);
});

test('offline, the map is served from what was saved',async()=>{
  const store=memoryRouteMapStore();
  const net=fakeNetwork();
  await downloadRouteMap({routeId:'t:x',tripId:'t',path:shortRoute,styleUrl:STYLE},deps(net.fetcher,store));
  const offline=deps(async()=>{throw new TypeError('Failed to fetch');},store,false);
  const styleDoc=await loadRouteMapResource(cachedMapUrl(STYLE),'json',undefined,offline) as {data:any};
  assert.equal(styleDoc.data.sources.openmaptiles.url,'ruavo-ofm://tiles.openfreemap.org/planet');
  const tj=await loadRouteMapResource(cachedMapUrl(TILEJSON),'json',undefined,offline) as {data:any};
  const [first]=routeMapTiles(shortRoute);
  // A newer data version than the one saved still finds the tile.
  const url=cachedMapUrl(`https://tiles.openfreemap.org/planet/20270101_001001_pt/${first.z}/${first.x}/${first.y}.pbf`);
  assert.match(tj.data.tiles[0],/^ruavo-ofm:/);
  const tile=await loadRouteMapResource(url,'arrayBuffer',undefined,offline) as {data:ArrayBuffer};
  assert.equal(tile.data.byteLength,1000);
  await assert.rejects(loadRouteMapResource(cachedMapUrl('https://tiles.openfreemap.org/planet/v/14/1/1.pbf'),'arrayBuffer',undefined,offline));
  // With a weak signal (online but failing) the saved copy also answers.
  const flaky=deps(async()=>{throw new TypeError('Failed to fetch');},store,true);
  assert.ok(await loadRouteMapResource(cachedMapUrl(STYLE),'json',undefined,flaky));
});

test('online, unsaved tiles come from the network and saved tiles use no data',async()=>{
  const store=memoryRouteMapStore();
  const net=fakeNetwork();
  const d=deps(net.fetcher,store);
  const url=cachedMapUrl('https://tiles.openfreemap.org/planet/v1/14/5/5.pbf');
  await loadRouteMapResource(url,'arrayBuffer',undefined,d);
  assert.equal(net.calls.length,1);
  await store.putResource('tile/planet/14/5/6','t',new ArrayBuffer(3));
  const saved=await loadRouteMapResource(cachedMapUrl('https://tiles.openfreemap.org/planet/v1/14/5/6.pbf'),'arrayBuffer',undefined,d) as {data:ArrayBuffer};
  assert.equal(saved.data.byteLength,3);
  assert.equal(net.calls.length,1,'no request for a saved tile');
});

test('without internet, saving explains what to do',async()=>{
  await assert.rejects(downloadRouteMap({routeId:'r',tripId:'t',path:shortRoute,styleUrl:STYLE},
    deps(fakeNetwork().fetcher,memoryRouteMapStore(),false)),/Conecte-se à internet/);
});
