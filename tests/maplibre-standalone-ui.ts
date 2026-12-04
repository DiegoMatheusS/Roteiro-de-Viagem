import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {mapScreenPoint} from './helpers/map-screen-point';

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
const executablePath=process.env.PLAYWRIGHT_EXECUTABLE_PATH;
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath,args:[
    '--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'
  ]});
  const page=await browser.newPage({viewport:{width:420,height:850}});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
    {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}
  ]}}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/standalone-map.html');
  const map=page.locator('[data-map-engine="maplibre-standalone"]');
  await page.waitForFunction(()=>{
    const map=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
    return map?.dataset.mapReady==='true' && Number(map.dataset.mapZoom)===18.5;
  });
  assert.equal(await page.locator('.leaflet-container').count(),0,'native navigation must not create a Leaflet viewport');
  assert.equal(await page.locator('.maplibregl-canvas').count(),1,'there is exactly one native canvas');
  const marker=page.locator('.user-live-marker');await marker.waitFor();
  const currentRain=page.getByTitle('Previsão em Ponto de chuva atual',{exact:true});
  const nextRain=page.getByTitle('Previsão em Próximo ponto de chuva',{exact:true});
  await currentRain.waitFor({state:'attached'});await nextRain.waitFor({state:'attached'});
  assert.equal(await currentRain.evaluate(element=>getComputedStyle(element).visibility),'hidden',
    'rain at the GPS position must not cover the arrow');
  assert.notEqual(await nextRain.evaluate(element=>getComputedStyle(element).visibility),'hidden',
    'other forecast locations stay visible');
  const roadBearing=(Math.atan2(.01*Math.cos(-23.55*Math.PI/180),-.01)*180/Math.PI+360)%360;
  assert.ok(Math.abs(Number(await map.getAttribute('data-map-bearing'))-roadBearing)<.02,'driving starts oriented along the road geometry');
  await page.waitForFunction(expected=>Math.abs(Number(document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapBearing)-expected)<.02,roadBearing);
  const box=await map.boundingBox();assert.ok(box);
  // Native drag (not a simulated camera call) must pause GPS following.
  await page.mouse.move(box.x+70,box.y+150);await page.mouse.down();
  await page.mouse.move(box.x+150,box.y+190,{steps:10});await page.mouse.up();
  await page.waitForFunction(()=>document.querySelector('[data-testid="mode"]')?.textContent==='exploring');
  // Wait until native inertial panning finishes before checking GPS isolation.
  await page.waitForTimeout(1200);
  const center=await map.getAttribute('data-map-center');
  const position=await marker.getAttribute('style');
  await page.getByRole('button',{name:'Mover GPS',exact:true}).click();
  await page.waitForFunction(previous=>document.querySelector('.user-live-marker')?.getAttribute('style')!==previous,position);
  assert.equal(await nextRain.evaluate(element=>getComputedStyle(element).visibility),'hidden',
    'moving GPS hides the rain cluster at the new arrow position');
  assert.equal(await map.getAttribute('data-map-center'),center,'GPS updates move the pin while manual camera position remains unchanged');
  await page.getByRole('button',{name:'Mudar direção GPS',exact:true}).click();
  await page.waitForFunction(expected=>Math.abs(Number(document.querySelector<SVGElement>('.user-live-marker svg')?.style.transform.match(/rotate\(([-.\d]+)deg\)/)?.[1])-expected)<.02,roadBearing);
  assert.ok(Math.abs(Number(await map.getAttribute('data-map-bearing'))-roadBearing)<.02,'GPS updates must not rotate an explored map');
  const exploredZoom=await map.getAttribute('data-map-zoom');
  await page.getByRole('button',{name:'Manter o mapa apontado para o norte',exact:true}).click();
  await page.waitForFunction(()=>Math.abs(Number(document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapBearing))<0.00001);
  const northCenter=JSON.parse((await map.getAttribute('data-map-center'))!);
  const exploredCenter=JSON.parse(center!);
  assert.ok(northCenter.every((value:number,index:number)=>Math.abs(value-exploredCenter[index])<1e-8),'explicit north preserves the explored center');
  assert.equal(await map.getAttribute('data-map-zoom'),exploredZoom);
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'exploring','compass must not resume GPS');
  await page.getByRole('button',{name:'Orientar mapa na direção da viagem',exact:true}).click();
  await page.waitForFunction(expected=>Math.abs(Number(document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapBearing)-expected)<.02,roadBearing);
  const courseCenter=JSON.parse((await map.getAttribute('data-map-center'))!);
  assert.ok(courseCenter.every((value:number,index:number)=>Math.abs(value-exploredCenter[index])<1e-8),'explicit course preserves the explored center');
  assert.equal(await map.getAttribute('data-map-zoom'),exploredZoom);
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'exploring');

  await page.getByRole('button',{name:'Seguir GPS',exact:true}).click();
  await page.waitForFunction(()=>{
    const el=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
    if(!el?.dataset.mapCenter)return false;
    const [lat,lon]=JSON.parse(el.dataset.mapCenter);
    return Math.abs(lat+23.555)<0.00001 && Math.abs(lon+46.625)<0.00001;
  });
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'following');
  assert.equal(Number(await map.getAttribute('data-map-zoom')),18.5,'GPS restores the initial driving zoom');
  assert.ok(Math.abs(Number(await map.getAttribute('data-map-pitch'))-55)<0.01,'GPS restores the initial tilt');
  assert.ok(Math.abs(Number(await map.getAttribute('data-map-bearing'))-roadBearing)<.02,'follow resumes with the verified road direction');
  await page.getByRole('button',{name:'Manter o mapa apontado para o norte',exact:true}).click();
  await page.waitForFunction(()=>Math.abs(Number(document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapBearing))<0.00001);
  // A recalculated route must not zoom out or move the live GPS camera.
  const routeCenter=await map.getAttribute('data-map-center');
  const routeZoom=await map.getAttribute('data-map-zoom');
  await page.getByRole('button',{name:'Novo percurso',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="route-target"]')?.textContent==='-23.7,-46.4');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true');
  assert.equal(await map.getAttribute('data-map-center'),routeCenter,'new navigation route keeps live GPS center');
  assert.equal(await map.getAttribute('data-map-zoom'),routeZoom,'new navigation route keeps driver zoom');
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'following');
  fs.mkdirSync('test-results',{recursive:true});
  await page.screenshot({path:'test-results/maplibre-standalone-navigation.png'});
  // A context loss after manual zoom preserves the camera and the consumed
  // recenter request. Later GPS readings cannot silently resume following.
  const beforeLossZoom=Number(await map.getAttribute('data-map-zoom'));
  await page.mouse.move(box.x+70,box.y+150);
  await page.mouse.wheel(0,-120);
  await page.waitForFunction(previousZoom=>{
    const root=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
    return root?.dataset.mapIdle==='true' && Number(root.dataset.mapZoom)>previousZoom;
  },beforeLossZoom);
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'exploring');
  const lossCenter=JSON.parse((await map.getAttribute('data-map-center'))!);
  const lossZoom=Number(await map.getAttribute('data-map-zoom'));
  await page.locator('.maplibregl-canvas').evaluate(canvas=>
    canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true})));
  const fallback=page.locator('[data-map-engine="leaflet-fallback"]');
  await fallback.waitFor();
  await page.waitForFunction(()=>!!document.querySelector<HTMLElement>('[data-map-engine="leaflet-fallback"]')?.dataset.mapCenter);
  const restoredCenter=JSON.parse((await fallback.getAttribute('data-map-center'))!);
  assert.ok(Math.abs(restoredCenter[0]-lossCenter[0])<0.00001 && Math.abs(restoredCenter[1]-lossCenter[1])<0.00001);
  assert.equal(Number(await fallback.getAttribute('data-map-zoom')),lossZoom,'fractional zoom survives fallback');
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'exploring');
  const fallbackPin=page.locator('.user-live-marker').first();await fallbackPin.waitFor();
  const pinBefore=await fallbackPin.getAttribute('style');
  await page.getByRole('button',{name:'Mover GPS',exact:true}).click();
  await page.waitForFunction(previous=>document.querySelector('.user-live-marker')?.getAttribute('style')!==previous,pinBefore);
  assert.equal(await fallback.getAttribute('data-map-center'),JSON.stringify(restoredCenter));
  assert.equal(Number(await fallback.getAttribute('data-map-zoom')),lossZoom);
  await page.getByRole('button',{name:'Seguir GPS',exact:true}).click();
  await page.waitForFunction(()=>{
    const root=document.querySelector<HTMLElement>('[data-map-engine="leaflet-fallback"]');
    if(!root?.dataset.mapCenter)return false;
    const [lat,lon]=JSON.parse(root.dataset.mapCenter);
    return Math.abs(lat+23.56)<0.00001 && Math.abs(lon+46.62)<0.00001;
  });
  assert.equal(await page.locator('[data-testid="mode"]').textContent(),'following');
  // Even in raster fallback, a refreshed itinerary cannot steal a resumed GPS view.
  const fallbackRouteCenter=await fallback.getAttribute('data-map-center');
  const fallbackRouteZoom=await fallback.getAttribute('data-map-zoom');
  await page.getByRole('button',{name:'Novo percurso',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="route-target"]')?.textContent==='-23.8,-46.5');
  assert.equal(await fallback.getAttribute('data-map-center'),fallbackRouteCenter);
  assert.equal(await fallback.getAttribute('data-map-zoom'),fallbackRouteZoom);
  await page.getByRole('button',{name:'Remover mapa',exact:true}).click();
  assert.equal(await page.locator('.maplibregl-canvas').count(),0);
  // A missing vector style must restore the existing hybrid/raster renderer.
  await page.route('https://tiles.openfreemap.org/**',route=>route.abort());
  await page.reload();
  await page.locator('.leaflet-container').waitFor({timeout:20000});
  assert.equal(await page.locator('[data-map-engine="maplibre-standalone"]').count(),0);
  // Home/Map share the standalone viewport, but never follow GPS automatically.
  await page.unroute('https://tiles.openfreemap.org/**');
  await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
    {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}
  ]}}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/standalone-explore.html');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true');
  assert.equal(await page.locator('.leaflet-container').count(),0);
  assert.equal(await page.getByRole('button',{name:'Orientar mapa na direção da viagem',exact:true}).count(),0);
  await page.waitForFunction(()=>document.querySelector('[data-testid="visible"]')?.textContent?.includes('Mirante local'));
  const placesCenter=await map.getAttribute('data-map-center');
  const placesZoom=await map.getAttribute('data-map-zoom');
  await page.getByRole('button',{name:'Atualizar descrição',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="visible-address"]')?.textContent==='Mirante atualizado');
  assert.equal(await map.getAttribute('data-map-center'),placesCenter,'place metadata does not move the camera');
  assert.equal(await map.getAttribute('data-map-zoom'),placesZoom,'place metadata does not change zoom');
  const beforeCenter=await map.getAttribute('data-map-center');
  const beforeZoom=await map.getAttribute('data-map-zoom');
  const tap=await map.evaluate(mapScreenPoint,[-23.545,-46.62] as [number,number]);
  await page.mouse.click(tap.x,tap.y);
  await page.waitForFunction(()=>document.querySelector('[data-testid="selected"]')?.textContent==='scenic');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true');
  assert.equal(await map.getAttribute('data-map-center'),beforeCenter,'choosing an alternative preserves the camera');
  assert.equal(await map.getAttribute('data-map-zoom'),beforeZoom);
  assert.equal(await page.locator('[data-testid="map-clicks"]').textContent(),'0','route selection must not trigger destination selection');
  const homeMarker=page.locator('.user-live-marker');
  const oldMarker=await homeMarker.getAttribute('style');
  await page.getByRole('button',{name:'Mover GPS',exact:true}).click();
  await page.waitForFunction(previous=>document.querySelector('.user-live-marker')?.getAttribute('style')!==previous,oldMarker);
  assert.equal(await map.getAttribute('data-map-center'),beforeCenter,'home GPS fixes update the pin without moving the viewport');
  await page.getByRole('button',{name:'Centralizar GPS',exact:true}).click();
  await page.waitForFunction(()=>{
    const el=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
    if(!el?.dataset.mapCenter)return false;
    const [lat,lon]=JSON.parse(el.dataset.mapCenter);
    return Math.abs(lat+23.555)<0.00001 && Math.abs(lon+46.625)<0.00001 && Number(el.dataset.mapZoom)===17;
  });
  await page.waitForFunction(()=>document.querySelector('[data-testid="visible"]')?.textContent==='');
  // Detail/convoy maps retain native markers and camera across base changes.
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#dce8d8'}}).png().toBuffer();
  await page.route('https://server.arcgisonline.com/**',route=>route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:tile}));
  await page.route('https://*.tile.opentopomap.org/**',route=>route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:tile}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/standalone-detail.html');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true');
  assert.equal(await page.locator('.leaflet-container').count(),0);
  const organizer=page.locator('.convoy-participant-marker[title="Organizador"]');
  const rider=page.locator('.convoy-participant-marker[title="Participante"]');
  await organizer.waitFor();await rider.waitFor();
  const organizerElement=await organizer.elementHandle();assert.ok(organizerElement);
  const canvasBox=await page.locator('.maplibregl-canvas').boundingBox();
  const selectorBox=await page.getByTitle('Alterar visual do mapa').boundingBox();
  assert.ok(canvasBox && selectorBox);
  assert.ok(selectorBox.y>=canvasBox.y+canvasBox.height,'closed base controls must not cover marker canvas');
  const detailCenter=await map.getAttribute('data-map-center');
  const detailZoom=await map.getAttribute('data-map-zoom');
  await page.locator('.meeting-point-marker').click();
  await page.locator('.maplibregl-popup').waitFor();
  for(const [style,label] of [['satellite','Satélite Real'],['topo','Relevo / Serras'],['light','Ruas (Rolê)']] as const){
    await page.getByTitle('Alterar visual do mapa').click();
    await page.locator('.maplibregl-popup').waitFor({state:'detached'});
    await page.getByRole('button',{name:new RegExp(label.replace(/[()]/g,'\\$&'))}).click();
    await page.waitForFunction(expected=>{
      const root=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
      return root?.dataset.mapStyleReady===expected && root.dataset.mapIdle==='true';
    },style);
    assert.equal(await map.getAttribute('data-map-center'),detailCenter);
    assert.equal(await map.getAttribute('data-map-zoom'),detailZoom);
    assert.equal(await organizerElement.evaluate(element=>element.isConnected),true,'style changes preserve existing participants');
    assert.equal(await page.locator('.meeting-point-marker').count(),1);
    assert.equal(await page.locator('.maplibregl-popup').count(),0,'outside tap closes the meeting popup, including when changing map style');
    await page.locator('.meeting-point-marker').click();
    await page.locator('.maplibregl-popup').waitFor();
    assert.equal(await page.locator('.maplibregl-popup').count(),1,'meeting balloon can reopen after the style change');
    assert.ok(Number(await page.locator('[data-role-vector-routes]').getAttribute('data-role-vector-routes'))>0);
  }
  await page.locator('.maplibregl-popup-close-button').click();
  const meeting=page.locator('.meeting-point-marker');
  await meeting.focus();
  await meeting.press('Enter');
  assert.equal(await page.locator('.maplibregl-popup').count(),1,'Enter opens exactly once');
  await meeting.press('Space');
  assert.equal(await page.locator('.maplibregl-popup').count(),0,'Space closes exactly once');
  const fixedBefore=await organizer.boundingBox(),riderBefore=await rider.boundingBox();
  assert.ok(fixedBefore && riderBefore);
  await page.getByRole('button',{name:'Mover participante',exact:true}).click();
  await page.waitForFunction(previous=>{
    const rect=document.querySelector('.convoy-participant-marker[title="Participante"]')?.getBoundingClientRect();
    return rect && Math.hypot(rect.x-previous.x,rect.y-previous.y)>2;
  },riderBefore);
  const fixedAfter=await organizer.boundingBox();assert.ok(fixedAfter);
  assert.ok(Math.hypot(fixedAfter.x-fixedBefore.x,fixedAfter.y-fixedBefore.y)<=1,
    'one GPS update must not move other participants (allow pixel rounding)');
  assert.equal(await organizerElement.evaluate(element=>element.isConnected),true);
  assert.equal(await map.getAttribute('data-map-center'),detailCenter);
  assert.equal(await map.getAttribute('data-map-zoom'),detailZoom);
  // A complete, licensed raster package draws with MapLibre even when browser
  // network access is disabled. This test seeds *only* the local test database.
  await page.evaluate(async base64=>{
    const req=indexedDB.open('role-offline-map-regions-v1',1);
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains('regions'))db.createObjectStore('regions',{keyPath:'id'});
        if(!db.objectStoreNames.contains('tiles')){
          const tiles=db.createObjectStore('tiles',{keyPath:'key'});
          tiles.createIndex('regionId','regionId');
        }
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    const bytes=Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
    const id='regiao-playwright';
    const tx=db.transaction(['regions','tiles'],'readwrite');
    tx.objectStore('regions').put({
      id,name:'Região local de teste',sourceId:'licensed-ui-test',
      attribution:'© Dados de teste licenciados',offlinePermissionConfirmed:true,
      bounds:{south:-23.5501,west:-46.6331,north:-23.55,east:-46.633},
      minZoom:12,maxZoom:12,expectedTiles:1,savedTiles:1,
      sizeBytes:bytes.byteLength,createdAt:Date.now()
    });
    tx.objectStore('tiles').put({
      key:id+'/12/1517/2323',regionId:id,z:12,x:1517,y:2323,
      mime:'image/png',data:new Blob([bytes],{type:'image/png'}),sizeBytes:bytes.byteLength
    });
    await new Promise<void>((resolve,reject)=>{
      tx.oncomplete=()=>resolve();
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error);
    });
    db.close();
    window.dispatchEvent(new Event('role-offline-regions-changed'));
  },tile.toString('base64'));
  await page.getByTitle('Alterar visual do mapa').click();
  await page.waitForFunction(()=>document.querySelector<HTMLElement>(
    '[data-map-engine="maplibre-standalone"]')?.dataset.mapOfflineAvailable==='1',null,{timeout:15000});
  await page.getByRole('button',{name:/Região local de teste · zoom 12/}).waitFor({timeout:8000});
  await page.context().setOffline(true);
  await page.getByRole('button',{name:/Região local de teste · zoom 12/}).click();
  await page.waitForFunction(()=>{
    const root=document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]');
    return root?.dataset.mapStyleReady==='offline' &&
      root.dataset.mapOfflineRegion==='regiao-playwright'&&root.dataset.mapIdle==='true';
  },null,{timeout:20000});
  assert.equal(await page.locator('.maplibregl-canvas').count(),1,
    'offline mode reuses the original MapLibre canvas');
  assert.ok((await page.getByRole('status').allTextContents()).some(v=>v.includes('Mapa local: Região local de teste')));
  await page.context().setOffline(false);
  await page.getByTitle('Alterar visual do mapa').click();
  await page.getByRole('button',{name:/Ruas \(Rolê\)/}).click();
  await page.evaluate(()=>localStorage.removeItem('role:offline-map-selected:v1'));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/standalone-detail.html');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true');
  // A raster provider failure retains that chosen style in the hybrid fallback.
  await page.unroute('https://server.arcgisonline.com/**');
  await page.route('https://server.arcgisonline.com/**',route=>route.abort());
  await page.getByTitle('Alterar visual do mapa').click();
  await page.getByRole('button',{name:/Satélite Real/}).click();
  await page.locator('.leaflet-container').waitFor({timeout:20000});
  assert.ok((await page.getByTitle('Alterar visual do mapa').textContent())?.includes('Satélite Real'));
  const rasterFallback=page.locator('[data-map-engine="leaflet-fallback"]');
  const rasterCenter=JSON.parse((await rasterFallback.getAttribute('data-map-center'))!);
  const oldDetailCenter=JSON.parse(detailCenter!);
  assert.ok(Math.abs(rasterCenter[0]-oldDetailCenter[0])<0.0001 && Math.abs(rasterCenter[1]-oldDetailCenter[1])<0.0001);
  assert.equal(await rasterFallback.getAttribute('data-map-zoom'),detailZoom);
  // Permission can be granted before the first position. Repeated center
  // requests coalesce and survive a renderer failure while GPS is unavailable.
  for(const scenario of ['native','cold-fallback','pending-handoff'] as const){
    await page.unroute('https://tiles.openfreemap.org/**');
    await page.route('https://tiles.openfreemap.org/**',route=>scenario==='cold-fallback'?route.abort():
      route.fulfill({json:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
    await page.goto('http://127.0.0.1:3000/tests/fixtures/standalone-pending-gps.html');
    const engine=scenario==='cold-fallback'?'leaflet-fallback':'maplibre-standalone';
    await page.waitForFunction(engine=>{
      const root=document.querySelector<HTMLElement>(`[data-map-engine="${engine}"]`);
      return root?.dataset.mapCenter && (engine==='leaflet-fallback'||root.dataset.mapIdle==='true');
    },engine);
    const camera=page.locator('[data-map-engine]');
    const waitingCenter=await camera.getAttribute('data-map-center');
    const waitingZoom=await camera.getAttribute('data-map-zoom');
    await page.getByRole('button',{name:'Centralizar GPS',exact:true}).click();
    await page.getByRole('button',{name:'Centralizar GPS',exact:true}).click();
    assert.equal(await page.locator('[data-testid="request"]').textContent(),'2');
    assert.equal(await camera.getAttribute('data-map-center'),waitingCenter,'missing GPS must not move camera');
    assert.equal(await camera.getAttribute('data-map-zoom'),waitingZoom);
    if(scenario==='pending-handoff'){
      await page.locator('.maplibregl-canvas').evaluate(canvas=>canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true})));
      await page.locator('[data-map-engine="leaflet-fallback"]').waitFor();
    }
    await page.getByRole('button',{name:'Receber GPS',exact:true}).click();
    await page.waitForFunction(()=>{
      const root=document.querySelector<HTMLElement>('[data-map-engine]');
      if(!root?.dataset.mapCenter)return false;
      const [lat,lon]=JSON.parse(root.dataset.mapCenter);
      return Math.abs(lat+23.555)<0.00001 && Math.abs(lon+46.625)<0.00001 && Number(root.dataset.mapZoom)===17;
    });
    const completedCenter=await camera.getAttribute('data-map-center');
    const livePin=page.locator('.user-live-marker').first();await livePin.waitFor();
    const oldPin=await livePin.getAttribute('style');
    await page.getByRole('button',{name:'Mover GPS',exact:true}).click();
    await page.waitForFunction(previous=>document.querySelector('.user-live-marker')?.getAttribute('style')!==previous,oldPin);
    assert.equal(await camera.getAttribute('data-map-center'),completedCenter,'later GPS fixes must not repeat a completed request');
    await page.getByRole('button',{name:'Centralizar GPS',exact:true}).click();
    await page.waitForFunction(()=>{
      const root=document.querySelector<HTMLElement>('[data-map-engine]');
      if(!root?.dataset.mapCenter)return false;
      const [lat,lon]=JSON.parse(root.dataset.mapCenter);
      return Math.abs(lat+23.58)<0.00001 && Math.abs(lon+46.6)<0.00001;
    });
    await page.getByRole('button',{name:'GPS indisponível',exact:true}).click();
    await page.getByRole('button',{name:'Centralizar GPS',exact:true}).click();
    await page.getByRole('button',{name:'Receber GPS',exact:true}).click();
    await page.waitForFunction(()=>{
      const root=document.querySelector<HTMLElement>('[data-map-engine]');
      if(!root?.dataset.mapCenter)return false;
      const [lat,lon]=JSON.parse(root.dataset.mapCenter);
      return Math.abs(lat+23.555)<0.00001 && Math.abs(lon+46.625)<0.00001;
    });
  }
  // Exercise the actual active-trip HUD, including the tracking distance wiring.
  await page.route('**/api/**',route=>route.fulfill({json:{alerts:[],stations:[],places:[]}}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/circular-guidance.html');
  const guidance=page.getByRole('status',{name:'Próxima orientação de navegação',exact:true});
  await guidance.getByText('Primeira curva',{exact:true}).waitFor();
  const reportButton=page.getByRole('button',{name:'Reportar problema na estrada',exact:true});
  const trafficButton=page.getByRole('button',{name:'Mostrar trânsito',exact:true});
  const voiceButton=page.getByRole('button',{name:/^Orientações por voz/});
  const gpsButton=page.getByRole('button',{name:'Centralizar mapa na minha localização',exact:true});
  const navViewports=[{width:390,height:844},{width:360,height:640}];
  const checkRightControls=async()=>{
    await trafficButton.waitFor();
    const [traffic,voice,gps]=await Promise.all([trafficButton.boundingBox(),voiceButton.boundingBox(),gpsButton.boundingBox()]);
    assert.ok(traffic&&voice&&gps&&traffic.y>=0&&traffic.y+traffic.height<voice.y&&voice.y+voice.height<gps.y,
      'trânsito, voz e GPS ficam em posições separadas');
    await trafficButton.click({trial:true});
    await gpsButton.click({trial:true});
  };
  assert.equal(await reportButton.count(),1,'navigation has one persistent report button');
  for(const viewport of navViewports){
    await page.setViewportSize(viewport);
    await checkRightControls();
    assert.equal(await reportButton.evaluate(element=>{
      const r=element.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return r.width>=56&&r.height>=56&&r.top>=0&&r.bottom<=innerHeight&&!!top&&(top===element||element.contains(top));
    }),true,'report button remains visible and clickable without opening trip details');
    await reportButton.click();
    await page.getByRole('menu',{name:'Escolher ocorrência'}).waitFor();
    await page.getByRole('button',{name:'Fechar opções de alerta',exact:true}).click();
  }
  await page.route('**/api/road-alerts/route',route=>route.fulfill({json:{alerts:[{
    id:'pardal:navigation',kind:'speed_camera',source:'pardal',lat:0,lng:.004,
    cameraKind:'FIXED',limitKmh:50,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()
  }]}}));
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  const radarBanner=page.getByTestId('road-alert-banner');
  await radarBanner.waitFor();
  for(const viewport of navViewports){
    await page.setViewportSize(viewport);
    await checkRightControls();
    const [gps,banner]=await Promise.all([gpsButton.boundingBox(),radarBanner.boundingBox()]);
    assert.ok(gps&&banner&&gps.y+gps.height<banner.y,'o alerta de radar fica abaixo do GPS');
  }
  await page.unroute('**/api/road-alerts/route');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await radarBanner.waitFor({state:'hidden'});
  await page.setViewportSize({width:420,height:850});
  const hud=await page.evaluate(()=>{
    const guidance=document.querySelector('.rdv-nav-guidance')!.getBoundingClientRect();
    const panel=document.querySelector('.rdv-nav-bottom')!,bounds=panel.getBoundingClientRect();
    return {top:guidance.top,height:bounds.height,bottom:bounds.bottom,viewport:innerHeight,background:getComputedStyle(panel).backgroundColor};
  });
  assert.ok(hud.top<=16,'turn instructions stay near the top safe area');
  assert.ok(hud.height<=160&&hud.bottom===hud.viewport,'a compact bottom panel leaves more map visible');
  assert.equal(hud.background,'rgb(229, 231, 235)');
  assert.equal(await page.locator('.map-destination-dot').count(),0,'the arrival pin must not cover the GPS arrow at the start of a circular trip');
  await page.getByRole('button',{name:'Detalhes de clima e pedágios',exact:true}).click();
  await page.getByRole('button',{name:'Concluir Viagem',exact:true}).click();
  assert.equal(await page.getByLabel('Distância percorrida manualmente',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Confirmar Chegada',exact:true}).isDisabled(),true,
    'completion cannot invent kilometres when GPS recorded no movement');
  await page.getByRole('button',{name:'Cancelar',exact:true}).click();
  await page.getByRole('button',{name:'Fechar detalhes da rota',exact:true}).click();
  await page.getByRole('button',{name:'Simular volta ao início',exact:true}).click();
  await guidance.getByText('Chegando ao destino',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Detalhes de clima e pedágios',exact:true}).click();
  await page.getByRole('button',{name:'Concluir Viagem',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Confirmar Chegada',exact:true}).isEnabled(),true,
    'recorded GPS distance still allows normal completion');
  await page.getByRole('button',{name:'Cancelar',exact:true}).click();
  await page.getByRole('button',{name:'Fechar detalhes da rota',exact:true}).click();
  await guidance.getByText('0 m',{exact:true}).waitFor();
  assert.equal(await guidance.getByText('Primeira curva',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Simular cruzamento na ida',exact:true}).click();
  await guidance.getByText('Trecho de ida',{exact:true}).waitFor();
  await guidance.getByText('À direita',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Simular cruzamento na volta',exact:true}).click();
  await guidance.getByText('Trecho de volta',{exact:true}).waitFor();
  await guidance.getByText('À esquerda',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Simular fora da rota',exact:true}).click();
  await guidance.getByText('Fora da rota',{exact:true}).waitFor();
  await guidance.getByText('Siga com atenção · recálculo indisponível',{exact:true}).waitFor();
  assert.equal(await guidance.getByText('Siga a rota',{exact:true}).count(),0);
  assert.equal(await guidance.locator('.rdv-nav-guidance-copy > strong').getByText(/^[0-9]+ m$/).count(),0);
  for (const openDetour of [false, true]) {
    let releaseDetour = () => {};
    const ready = new Promise<void>(resolve => { releaseDetour = resolve; });
    const routePath = openDetour ? [[0,0],[.0015,0],[.0015,.01],[0,.01]] : [[0,0],[0,.01]];
    await page.route('**/api/traffic/closures?**', route => route.fulfill({ json: { available: true, closures: [{
      id:'closed-segment', path:[[0,.004],[0,.006]], title:'Via interditada', startsAt:null, endsAt:null
    }] } }));
    let rerouteRequests = 0;
    await page.route('**/api/routes/itinerary', async route => {
      rerouteRequests++;
      assert.deepEqual(route.request().postDataJSON().originCoords,[0,0]);
      await ready;
      await route.fulfill({ json: {
        routePath, waypoints:[[0,0],[0,.01]], distanceKm:1.5, drivingMinutes:5, durationMinutes:5,
        routeSteps:[{coords:routePath[1],distanceFromStartKm:.16,type:'turn',modifier:'right',name:'Rua de desvio'}]
      } });
    });
    await page.goto('http://127.0.0.1:3000/tests/fixtures/circular-guidance.html?closure');
    await guidance.getByText('Interdição à frente',{exact:true}).waitFor();
    await guidance.getByText('Buscando desvio rodoviário',{exact:true}).waitFor();
    assert.equal(await guidance.getByText('Primeira curva',{exact:true}).count(),0);
    releaseDetour();
    if (openDetour) await guidance.getByText('Rua de desvio',{exact:true}).waitFor();
    else await guidance.getByText('Desvio rodoviário ainda indisponível',{exact:true}).waitFor();
    assert.equal(rerouteRequests,1);
    await page.unroute('**/api/routes/itinerary');
    await page.unroute('**/api/traffic/closures?**');
  }

  {
    // Turning into a street that is not on a scenic route recalculates from
    // the current position, through the scenic point, within a few seconds.
    let releaseDetour=()=>{};
    const ready=new Promise<void>(resolve=>{releaseDetour=resolve;});
    const adjustBodies:any[]=[];
    await page.route('**/api/routes/adjust',async route=>{
      const body=route.request().postDataJSON();adjustBodies.push(body);
      await ready;
      const origin=body.waypoints[0];
      await route.fulfill({json:{routePath:[origin,[0,.003],[0,.007],[0,.01]],
        routeSteps:[{coords:[0,.003],distanceFromStartKm:.05,type:'turn',modifier:'left',name:'Rua recalculada'}],
        distanceKm:.9,drivingMinutes:3,routingSource:'OSRM',stale:false}});
    });
    const started=Date.now();
    await page.goto('http://127.0.0.1:3000/tests/fixtures/circular-guidance.html?detour');
    await guidance.getByText('Recalculando...',{exact:true}).waitFor({timeout:20000});
    const seconds=(Date.now()-started)/1000;
    assert.ok(seconds<=12,`recálculo iniciou ${seconds.toFixed(1)} s depois de sair da rota`);
    await guidance.getByText('Buscando nova rota pela sua posição',{exact:true}).waitFor();
    releaseDetour();
    await guidance.getByText('Rua recalculada',{exact:true}).waitFor({timeout:10000});
    assert.equal(adjustBodies.length,1);
    assert.deepEqual(adjustBodies[0].waypoints.slice(1),[[0,.007],[0,.01]],'mantém a praça e o destino');
    await page.unroute('**/api/routes/adjust');
  }

  // Refreshing a different area must not momentarily show stations or places
  // from the previous GPS location while the next provider request is pending.
  const discoveryPage=await browser.newPage();
  const discoveryErrors:string[]=[];
  discoveryPage.on('pageerror',error=>discoveryErrors.push(error.message));
  let releaseWait:()=>void=()=>{};
  const bothPending=new Promise<void>(resolve=>{releaseWait=resolve;});
  const pendingReleases:Array<()=>void>=[];
  let waitingCount=0;
  const blockNewArea=async()=>{
    await new Promise<void>(resolve=>{
      pendingReleases.push(resolve);
      if(++waitingCount===2)releaseWait();
    });
  };
  await discoveryPage.route('**/api/stations/search',async route=>{
    const body=route.request().postDataJSON();
    const otherArea=body.points[0][0]===-23.6;
    if(otherArea)await blockNewArea();
    await route.fulfill({json:{
      stations:[{id:otherArea?'station-new':'station-old'}],mapUnavailable:false
    }});
  });
  await discoveryPage.route('**/api/places/search',async route=>{
    const body=route.request().postDataJSON();
    const otherArea=body.points[0][0]===-23.6;
    if(otherArea)await blockNewArea();
    await route.fulfill({json:{places:[{id:otherArea?'place-new':'place-old'}]}});
  });
  await discoveryPage.goto('http://127.0.0.1:3000/tests/fixtures/discovery-hooks.html');
  await discoveryPage.waitForFunction(()=>{
    return document.querySelector('[data-testid="stations"]')?.textContent==='station-old' &&
      document.querySelector('[data-testid="places"]')?.textContent==='place-old';
  });
  await discoveryPage.getByRole('button',{name:'Trocar região'}).click();
  await bothPending;
  assert.equal(await discoveryPage.getByTestId('stations').textContent(),'',
    'changing region immediately hides previous fuel stations');
  assert.equal(await discoveryPage.getByTestId('places').textContent(),'',
    'changing region immediately hides previous tourist and local places');
  for(const release of pendingReleases)release();
  await discoveryPage.waitForFunction(()=>{
    return document.querySelector('[data-testid="stations"]')?.textContent==='station-new' &&
      document.querySelector('[data-testid="places"]')?.textContent==='place-new';
  });
  await discoveryPage.getByRole('button',{name:'Desativar busca'}).click();
  assert.equal(await discoveryPage.getByTestId('stations').textContent(),'');
  assert.equal(await discoveryPage.getByTestId('places').textContent(),'');
  await discoveryPage.getByRole('button',{name:'Ativar busca',exact:true}).click();
  await discoveryPage.waitForFunction(()=>{
    return document.querySelector('[data-testid="stations"]')?.textContent==='station-new' &&
      document.querySelector('[data-testid="places"]')?.textContent==='place-new';
  });
  assert.deepEqual(discoveryErrors,[]);
  await discoveryPage.close();
  // Route changes must never display alerts from a previous journey; a
  // background/foreground transition must refresh without waiting two minutes.
  const alertPage=await browser.newPage();
  const alertErrors:string[]=[];
  alertPage.on('pageerror',error=>alertErrors.push(error.message));
  let releaseOld:()=>void=()=>{},releaseNew:()=>void=()=>{};
  let startedOld:()=>void=()=>{},startedNew:()=>void=()=>{},oldDelivered:()=>void=()=>{};
  const delayedOld=new Promise<void>(resolve=>{releaseOld=resolve;});
  const delayedNew=new Promise<void>(resolve=>{releaseNew=resolve;});
  const oldPending=new Promise<void>(resolve=>{startedOld=resolve;});
  const newPending=new Promise<void>(resolve=>{startedNew=resolve;});
  const oldFinished=new Promise<void>(resolve=>{oldDelivered=resolve;});
  let firstCalls=0,secondCalls=0;
  await alertPage.route('**/api/road-alerts/route',async route=>{
    const path=(route.request().postDataJSON() as {routePath:[number,number][]}).routePath;
    const first=path[0][0]===-23.5;
    const number=first?++firstCalls:++secondCalls;
    if(first && number===2){startedOld();await delayedOld;}
    if(!first && number===1){startedNew();await delayedNew;}
    const id=first?'hazard-first':number>=2?'hazard-second-refreshed':'hazard-second';
    try{
      await route.fulfill({json:{alerts:[{id,kind:'pothole',lat:path[0][0],
        lng:path[0][1],note:'Trecho de teste',createdAt:new Date().toISOString(),
        expiresAt:new Date(Date.now()+60000).toISOString()}]}});
    }catch{
      // Aborted in-flight requests cannot send their payload to a new route.
    }finally{
      if(first && number===2)oldDelivered();
    }
  });
  await alertPage.goto('http://127.0.0.1:3000/tests/fixtures/road-alert-hook.html');
  await alertPage.waitForFunction(()=>document.querySelector('[data-testid="road-alerts"]')?.textContent==='hazard-first');
  await alertPage.getByRole('button',{name:'Atualizar alertas',exact:true}).click();
  await oldPending;
  await alertPage.getByRole('button',{name:'Trocar rota',exact:true}).click();
  await newPending;
  assert.equal(await alertPage.getByTestId('road-alerts').textContent(),'',
    'new route never shows previous route hazards while loading');
  releaseNew();
  await alertPage.waitForFunction(()=>document.querySelector('[data-testid="road-alerts"]')?.textContent==='hazard-second');
  releaseOld();
  await oldFinished;
  assert.equal(await alertPage.getByTestId('road-alerts').textContent(),'hazard-second',
    'late response from old itinerary cannot replace current road alerts');
  await alertPage.getByRole('button',{name:'Voltar ao primeiro plano',exact:true}).click();
  await alertPage.waitForFunction(()=>document.querySelector('[data-testid="road-alerts"]')?.textContent==='hazard-second-refreshed');
  assert.equal(secondCalls,2,'foreground resume immediately checks alerts again');
  await alertPage.getByRole('button',{name:'Parar navegação',exact:true}).click();
  assert.equal(await alertPage.getByTestId('road-alerts').textContent(),'',
    'finishing a trip hides old reports immediately');
  assert.deepEqual(alertErrors,[]);
  await alertPage.close();

  // Same-named destinations may be different places. Stale OSRM responses
  // must not update the new destination, even when the previous fetch ends late.
  const destinationPage=await browser.newPage();
  const destinationErrors:string[]=[];
  destinationPage.on('pageerror',error=>destinationErrors.push(error.message));
  const releases:Record<string,()=>void>={};
  const started:Record<string,()=>void>={};
  const waiting=Object.fromEntries(['a','b','c'].map(id=>[id,new Promise<void>(resolve=>{started[id]=resolve;})])) as Record<string,Promise<void>>;
  const gates=Object.fromEntries(['a','b','c'].map(id=>[id,new Promise<void>(resolve=>{releases[id]=resolve;})])) as Record<string,Promise<void>>;
  await destinationPage.route('**/api/routes/alternatives',async route=>{
    const {destinationCoords}=route.request().postDataJSON() as {destinationCoords:[number,number]};
    const id=destinationCoords[1]===0.01?'a':destinationCoords[1]===0.02?'b':'c';
    started[id]();
    await gates[id];
    try{
      await route.fulfill({json:{options:[{
        id:'choice-'+id,kind:'fast',distanceKm:2,durationMinutes:8,
        routePath:[[0,0],destinationCoords],routeSteps:[],
        trafficStatus:'unavailable',tollStatus:'unchecked'
      }],trafficDataAvailable:false}});
    }catch{
      // Canceled fetches cannot update a now-closed destination.
    }
  });
  await destinationPage.goto('http://127.0.0.1:3000/tests/fixtures/destination-races.html');
  await waiting.a;
  await destinationPage.getByRole('button',{name:'Trocar para destino B',exact:true}).click();
  await waiting.b;
  assert.equal(await destinationPage.getByTestId('destination-route').textContent(),'',
    'different coordinates sharing a name must discard previous pending route');
  releases.b();
  await destinationPage.waitForFunction(()=>document.querySelector('[data-testid="destination-route"]')?.textContent==='choice-b');
  releases.a();
  await destinationPage.waitForTimeout(150);
  assert.equal(await destinationPage.getByTestId('destination-route').textContent(),'choice-b',
    'an old destination response must not overwrite the selected new destination');
  await destinationPage.getByRole('button',{name:'Trocar para destino C',exact:true}).click();
  await waiting.c;
  await destinationPage.getByRole('button',{name:'Sair da visualização do destino'}).click();
  releases.c();
  await destinationPage.waitForTimeout(150);
  assert.equal(await destinationPage.getByTestId('destination-route').textContent(),'',
    'closing the destination must cancel pending route calculations');
  assert.deepEqual(destinationErrors,[]);
  await destinationPage.close();
  assert.deepEqual(errors,[]);
  console.log('PASS: native navigation, home, detail/convoy, raster bases, participant updates and fallback.');
}catch(error){throw error;}
finally{await browser?.close();await vite.close();}
