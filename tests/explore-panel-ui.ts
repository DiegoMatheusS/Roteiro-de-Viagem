import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eaf0ef'}}).png().toBuffer();
  for(const fallback of [false,true]){
    const page=await browser.newPage({viewport:{width:fallback?360:402,height:fallback?740:874},hasTouch:true,reducedMotion:'reduce'});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'geolocation',{value:{
        watchPosition(success:Function){
          let latest:any;
          (window as any).__exploreGps=(fix:any)=>{latest=fix;success(fix);};
          return window.setInterval(()=>{if(latest)success({...latest,timestamp:Date.now()});},1000);
        },clearWatch(id:number){window.clearInterval(id);}
      }});
    });
    await page.route(/^https:\/\//,route=>route.fulfill({contentType:'image/png',body:tile}));
    let releaseBaseStyle=()=>{};
    const baseStyle=new Promise<void>(resolve=>{releaseBaseStyle=resolve;});
    if(fallback)releaseBaseStyle();
    await page.route('https://tiles.openfreemap.org/**',async route=>{
      await baseStyle;
      await route.fulfill({json:{version:8,sources:{},layers:[
        {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}});
    });
    await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[]}}));
    const startsAt = new Date(Date.now() + 3600000).toISOString();
    await page.route('**/api/traffic/closures?**', route=>route.fulfill({json:{available:true,closures:[{
      id:'scheduled-tunnel', title:'Túnel do teste', startsAt,
      endsAt:new Date(Date.parse(startsAt) + 3600000).toISOString(),
      path:[[-23.5477,-46.642],[-23.5473,-46.634]]
    }]}}));
    const closuresLoaded=page.waitForResponse(response=>response.url().includes('/api/traffic/closures?'));
    await page.route(/\/api\/road-alerts\/map\?/,route=>route.fulfill({json:{alerts:[{
      id:'pardal:explore',kind:'speed_camera',source:'pardal',lat:-23.552,lng:-46.627,
      cameraKind:'FIXED',limitKmh:50,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()
    }]}}));
    await page.route('**/api/places/search',route=>route.fulfill({json:{places:[
      {id:'admin:explore-park',name:'Parque do teste Explorar',kind:'park',lat:-23.54,lng:-46.61,address:'Endereço do teste',description:'',website:'',phone:'',active:true},
      {id:'admin:explore-museum',name:'Museu do teste Explorar',kind:'museum',lat:-23.56,lng:-46.65,address:'Endereço do teste',description:'',website:'',phone:'',active:true},
      ...Array.from({length:12},(_,i)=>({id:`admin:cafe-${i}`,name:`Café do teste ${i}`,kind:'cafe',lat:-23.55+i*.0001,lng:-46.63+i*.0001,address:'São Paulo, SP',description:'',website:'',phone:'',active:true}))
    ]}}));
    let photoRequests=0;
    await page.route('**/api/places/photos',route=>{
      photoRequests++;
      const {ids}=route.request().postDataJSON();
      return route.fulfill({json:{photos:Object.fromEntries(ids.map((id:string)=>[id,id==='admin:cafe-0'||id==='admin:explore-park'?{
        photo:'https://upload.wikimedia.org/fixture-photo.png',photoPage:'https://commons.wikimedia.org/wiki/File:Teste.jpg',photoCredit:'Autor do teste · CC BY-SA 4.0'
      }:id==='admin:explore-museum'?{photo:'https://upload.wikimedia.org/broken.jpg',photoPage:'https://commons.wikimedia.org/wiki/File:Missing.jpg',photoCredit:'Autor do teste · CC BY-SA 4.0'}:null]))}});
    });
    await page.route('https://upload.wikimedia.org/broken.jpg',route=>route.fulfill({status:404,body:''}));
    const routeRequests:Array<{originCoords:[number,number];destinationCoords:[number,number]}>=[];
    let routeReady=Promise.resolve(),releaseRoute=()=>{};
    await page.route('**/api/routes/alternatives',async route=>{
      const body=route.request().postDataJSON();routeRequests.push(body);
      await routeReady;
      await route.fulfill({json:{options:[{id:'explore-selected-route',kind:'fast',distanceKm:3,durationMinutes:7,
        routePath:[body.originCoords,body.destinationCoords],routeSteps:[],trafficStatus:'unavailable',tollStatus:'unchecked'}],
        trafficDataAvailable:false}});
    });
    await page.goto('http://127.0.0.1:3000/tests/fixtures/explore-panel.html');
    const region=page.getByRole('region',{name:'Explorar passeios'});
    const sheet=region.locator('.rdv-explore-sheet');
    const toggle=region.locator('.rdv-explore-sheet-toggle');
    const map=page.locator(`[data-map-engine="${fallback?'leaflet-fallback':'maplibre-standalone'}"]`);
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('#rdv-explore-results').isVisible(),false);
    if(fallback){
      await page.locator('[data-map-engine="maplibre-standalone"][data-map-ready="true"]').waitFor();
      await page.locator('.maplibregl-canvas').evaluate(canvas=>canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true})));
    }
    await map.waitFor();
    await page.waitForFunction(()=>typeof (window as any).__exploreGps==='function');
    const fix=async(lat=-23.55,lng=-46.63)=>page.evaluate(({lat,lng})=>(window as any).__exploreGps({
      coords:{latitude:lat,longitude:lng,accuracy:6,speed:0,heading:null},timestamp:Date.now()
    }),{lat,lng});
    await fix();
    const centered=async()=>page.waitForFunction(engine=>{
      const map=document.querySelector<HTMLElement>(`[data-map-engine="${engine}"]`);
      const center=JSON.parse(map?.dataset.mapCenter||'[0,0]');
      // Leaflet rounds pixel offsets on resize; at city zoom one pixel spans tens of metres.
      const tolerance=engine==='leaflet-fallback'?0.0005:0.00001;
      return Math.abs(center[0]+23.55)<tolerance&&Math.abs(center[1]+46.63)<tolerance&&Number(map?.dataset.mapZoom)===12.5;
    },fallback?'leaflet-fallback':'maplibre-standalone');
    await centered();
    if(!fallback){
      try{
        await map.locator('.road-alert-marker').waitFor({timeout:4000});
        await map.locator('[data-poi-id="admin:cafe-0"]:visible').waitFor({timeout:4000});
        assert.equal(await map.getAttribute('data-map-ready'),'false','the map style is still waiting on the network');
      }finally{releaseBaseStyle();}
      await page.locator('[data-map-engine="maplibre-standalone"][data-map-ready="true"]').waitFor();
    }
    await closuresLoaded;
    const closureDetails=map.getByText('Interdição programada',{exact:true});
    if(fallback){
      const orange=map.locator('.ruavo-road-closure-orange').first();
      await orange.waitFor();
      assert.equal(await orange.getAttribute('stroke'),'#f97316');
      assert.equal(await map.locator('.ruavo-road-closure-white').first().getAttribute('stroke-dasharray'),'10 10');
      await orange.click();
    }else{
      const canvas=await map.locator('.maplibregl-canvas').boundingBox();
      assert.ok(canvas);
      // Center of the test street in the visible 12.5-z Mercator canvas.
      const scale=512*2**12.5/360, yScale=scale/Math.cos(-23.55*Math.PI/180);
      for(let i=0;i<10 && !await closureDetails.isVisible();i++){
        await page.mouse.click(canvas.x+canvas.width/2-0.008*scale,canvas.y+canvas.height/2-0.0025*yScale);
        if(!await closureDetails.isVisible())await page.waitForTimeout(100);
      }
    }
    await closureDetails.waitFor({timeout:5000});
    assert.match(await closureDetails.locator('..').innerText(),/Túnel do teste[\s\S]*Início[\s\S]*Término/);
    await map.locator(fallback?'.leaflet-popup-close-button':'.maplibregl-popup-close-button').click();
    // Explore starts city-wide (12.5). Requesting full traffic must zoom to the
    // provider's permitted 5-km GPS viewport, not silently show an empty map.
    await region.getByRole('button',{name:'Mostrar trânsito',exact:true}).click();
    await page.waitForFunction(engine=>{
      const map=document.querySelector<HTMLElement>(`[data-map-engine="${engine}"]`);
      return Number(map?.dataset.mapZoom)>=15;
    },fallback?'leaflet-fallback':'maplibre-standalone');
    await region.locator('[data-traffic-state="unavailable"]').waitFor();
    assert.match(await region.locator('[data-traffic-control] [role="status"]').innerText(),/indisponíveis/,
      'quando a API não tem dados, o botão deve explicar a ausência do trânsito');
    await region.getByRole('button',{name:'Ocultar trânsito completo',exact:true}).click();
    {
      const gpsBox=(await region.getByRole('button',{name:'Centralizar nas redondezas do GPS'}).boundingBox())!;
      const trafficBox=(await region.getByRole('button',{name:'Mostrar trânsito',exact:true}).boundingBox())!;
      const mapBox=(await region.locator('.rdv-explore-map').boundingBox())!;
      const sheetTop=(await page.locator('.rdv-explore-sheet').boundingBox())!.y;
      assert.ok(Math.abs(gpsBox.x+gpsBox.width-(trafficBox.x+trafficBox.width))<=1,'GPS alinhado à direita com o trânsito');
      assert.ok(gpsBox.y>=trafficBox.y+trafficBox.height,'GPS fica abaixo do botão de trânsito, sem sobrepor');
      assert.ok(gpsBox.x>mapBox.x+mapBox.width/2,'GPS no lado direito do mapa');
      assert.ok(gpsBox.y+gpsBox.height<=sheetTop,'GPS não fica escondido pela folha de passeios');
    }
    await region.getByRole('button',{name:'Centralizar nas redondezas do GPS'}).click();
    await centered();
    assert.equal(photoRequests,0,'o painel fechado não carrega fotografias fora de vista');
    await page.locator('[data-poi-id="admin:cafe-0"]:visible').first().waitFor();
    assert.equal(await page.locator('[data-poi-id^="admin:cafe-"]:visible').count(),12,'Explorar mantém todos os ícones vizinhos, sem suprimir colisões');
    await map.locator('.road-alert-marker').waitFor();
    const keyboardMap=map.locator(fallback?'.leaflet-container':'.maplibregl-canvas');
    await keyboardMap.press('Minus');
    if(fallback){
      await page.waitForFunction(()=>Number(document.querySelector<HTMLElement>('[data-map-engine="leaflet-fallback"]')?.dataset.mapZoom)<=12);
      await keyboardMap.press('Minus');
    }
    await page.waitForFunction(engine=>Number(document.querySelector<HTMLElement>(`[data-map-engine="${engine}"]`)?.dataset.mapZoom)<12,
      fallback?'leaflet-fallback':'maplibre-standalone');
    await map.locator('.road-alert-marker').waitFor({state:'detached'});
    assert.equal(await map.locator('[data-poi-id^="admin:cafe-"]:visible').count(),12,
      'afastar o zoom em Explorar mantém os estabelecimentos');
    await region.getByRole('button',{name:'Centralizar nas redondezas do GPS'}).click();
    await centered();
    await map.locator('.road-alert-marker').waitFor();
    const pin=page.locator('.managed-place-marker[aria-label="Ver Parque do teste Explorar"]:visible').first();
    await pin.waitFor({state:'visible'});
    const pinBox=await pin.boundingBox(),collapsedBox=await sheet.boundingBox();
    assert.ok(pinBox&&collapsedBox&&pinBox.y+pinBox.height<collapsedBox.y,'o painel recolhido deixa os ícones acessíveis');
    const largeMap=(await region.locator('.rdv-explore-map').boundingBox())!.height;
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    await region.locator('.rdv-explore-route-row').first().waitFor({state:'visible'});
    const cafePhoto=region.getByRole('img',{name:'Fotografia de Café do teste 0',exact:true});
    await cafePhoto.waitFor();
    await cafePhoto.evaluate(el=>(el as HTMLImageElement).decode());
    assert.ok(await cafePhoto.evaluate(el=>(el as HTMLImageElement).naturalWidth>0));
    await region.locator('.rdv-explore-photo-credit').first().waitFor();
    await region.getByRole('button',{name:'Estabelecimentos',exact:true}).click();
    await region.getByRole('heading',{name:'Estabelecimentos',exact:true}).waitFor();
    assert.equal(await region.getByRole('heading',{name:/^Café do teste \d+$/}).count(),12,'estabelecimentos cadastrados também aparecem nos cartões');
    assert.equal(await region.getByRole('heading',{name:'Parque do teste Explorar',exact:true}).count(),0);
    await region.getByRole('button',{name:'Todos',exact:true}).click();
    const brokenImage=page.waitForResponse('https://upload.wikimedia.org/broken.jpg');
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill('Museu do teste Explorar');
    const missingPhoto=region.locator('article').filter({has:page.getByRole('heading',{name:'Museu do teste Explorar',exact:true})});
    await missingPhoto.scrollIntoViewIfNeeded();
    await brokenImage;
    await missingPhoto.getByText('Foto indisponível',{exact:true}).waitFor();
    assert.equal(await missingPhoto.locator('img').count(),0,'uma imagem que falhou mantém a categoria e a indicação de foto indisponível');
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill('');
    await page.waitForTimeout(250);
    const smallMap=(await region.locator('.rdv-explore-map').boundingBox())!.height;
    assert.ok(largeMap>smallMap+140,'recolher aumenta a área real do mapa');
    await centered();
    const list=page.locator('.rdv-explore-list');
    await list.evaluate(el=>{el.scrollTop=120;});
    assert.ok(await list.evaluate(el=>el.scrollTop)>0,'a lista expandida continua rolável');
    const cdp=await page.context().newCDPSession(page);
    async function swipe(delta:number){
      const box=(await toggle.boundingBox())!,x=box.x+box.width/2,y=box.y+box.height/2;
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(let i=1;i<=5;i++){
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+delta*i/5}]});
        await page.waitForTimeout(25);
      }
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await page.waitForTimeout(250);
    }
    await swipe(110);
    assert.equal(await toggle.getAttribute('aria-expanded'),'false','deslizar para baixo recolhe sem o clique reabrir');
    await swipe(-110);
    assert.equal(await toggle.getAttribute('aria-expanded'),'true','deslizar para cima abre a lista');
    await toggle.click();
    await page.waitForTimeout(250);
    const area=(await region.locator('.rdv-explore-map').boundingBox())!;
    await page.mouse.move(area.x+area.width/2,area.y+area.height/2);
    await page.mouse.down();await page.mouse.move(area.x+area.width/2+70,area.y+area.height/2+35,{steps:12});await page.mouse.up();
    await page.waitForTimeout(1200);
    const explored=await map.getAttribute('data-map-center');
    await fix(-23.551,-46.631);await page.waitForTimeout(350);
    assert.equal(await map.getAttribute('data-map-center'),explored,'leituras de GPS não roubam a câmera explorada');
    await fix();
    await region.getByRole('button',{name:'Centralizar nas redondezas do GPS'}).click();
    await centered();
    await toggle.focus();await page.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'),'true','o puxador funciona pelo teclado');
    await toggle.click();
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill('Ibirapuera');
    assert.equal(await toggle.getAttribute('aria-expanded'),'true','a busca abre os resultados');
    await region.getByRole('heading',{name:'Parque Ibirapuera',exact:true}).waitFor();
    await toggle.click();await page.waitForTimeout(250);
    await pin.waitFor({state:'visible'});
    // Photos and titles start navigation to the selected destination, using the same
    // GPS origin and preview as the existing route button. No double request.
    const parkName='Parque do teste Explorar';
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill(parkName);
    const parkRow=region.locator('article').filter({has:page.getByRole('heading',{name:parkName,exact:true})});
    const photoAction=parkRow.getByRole('button',{name:`Calcular percurso para ${parkName} pela foto`,exact:true});
    await parkRow.getByRole('img',{name:`Fotografia de ${parkName}`,exact:true}).waitFor();
    routeReady=new Promise<void>(resolve=>{releaseRoute=resolve;});
    const photoRequest=page.waitForRequest('**/api/routes/alternatives');
    await photoAction.click();await photoRequest;
    assert.equal(await photoAction.isDisabled(),true);
    assert.equal(await parkRow.getByRole('button',{name:parkName,exact:true}).isDisabled(),true);
    assert.equal(await parkRow.getByRole('button',{name:`Ver rota para ${parkName}`,exact:true}).isDisabled(),true);
    releaseRoute();
    const preview=page.getByRole('dialog',{name:'Visualizar viagem',exact:true});
    await page.waitForFunction(()=>(window as any).__exploreStartedTrips?.length===1);
    assert.deepEqual(routeRequests[0],{originCoords:[-23.55,-46.63],destinationCoords:[-23.54,-46.61]});
    assert.equal(routeRequests.length,1,'um toque na foto calcula uma única rota');
    assert.equal(await preview.count(),0,'toque na foto inicia navegação, sem abrir prévia/detalhes');
    assert.equal(await page.evaluate(()=>(window as any).__exploreStartedTrips[0].destinationName),parkName);
    const museumName='Museu do teste Explorar';
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill(museumName);
    const titleAction=region.getByRole('button',{name:museumName,exact:true});
    await titleAction.focus();await titleAction.press('Enter');
    await page.waitForFunction(()=>(window as any).__exploreStartedTrips?.length===2);
    assert.deepEqual(routeRequests[1],{originCoords:[-23.55,-46.63],destinationCoords:[-23.56,-46.65]});
    assert.equal(routeRequests.length,2,'o título inicia uma única navegação, inclusive pelo teclado');
    assert.equal(await preview.count(),0,'toque no título não abre prévia/detalhes');
    assert.equal(await page.evaluate(()=>(window as any).__exploreStartedTrips[1].destinationName),museumName);
    // O botão de percurso continua oferecendo a prévia, sem afetar os toques diretos.
    await region.getByRole('button',{name:`Ver rota para ${museumName}`,exact:true}).click();
    await preview.waitFor();
    assert.equal(routeRequests.length,3,'a prévia só abre ao pedir o percurso');
    await preview.getByRole('button',{name:'Fechar janela',exact:true}).click();
    await preview.waitFor({state:'hidden'});
    fs.mkdirSync('test-results',{recursive:true});
    await page.screenshot({path:`test-results/explore-panel-${fallback?'fallback':'native'}.png`});
    assert.deepEqual(errors,[]);await cdp.detach();await page.close();
  }
  console.log('PASS: Explorar com painel e GPS livres; foto e título calculam uma única rota ao destino selecionado, por toque e teclado, nativo e fallback.');
}finally{await browser?.close();await vite.close();}
