import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser;
let releaseSearch:()=>void=()=>{};
let releaseNearby:()=>void=()=>{};
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  for(const screen of ['home','map']){
  const page=await browser.newPage({viewport:{width:420,height:850},hasTouch:true,isMobile:true});
  if(screen==='home')await page.clock.install();
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'geolocation',{value:{
      watchPosition(success:Function){(window as any).__searchGps=success;return 1;},
      getCurrentPosition(success:Function){success({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()});},clearWatch(){}
    }});
  });
  await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
    {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
  await page.route('**/api/**',route=>route.fulfill({json:{stations:[],places:[],options:[]}}));
  const nearbyQueries:number[]=[];
  if(screen==='home'){
    const pendingNearby=new Promise<void>(resolve=>{releaseNearby=resolve;});
    await page.route('**/api/places/search',async route=>{
      const {points,bounds,radiusKm}=route.request().postDataJSON();
      if(bounds||radiusKm!==5)return route.fallback();
      const latitude=points[0][0];
      nearbyQueries.push(latitude);
      if(latitude===-23.554)await pendingNearby;
      const name=latitude===-23.554?'Parque da nova área':'Parque sugerido';
      const places=[{id:name,name,kind:'park',lat:latitude,lng:-46.63,active:true,address:''}];
      await route.fulfill({json:{places}});
    });
  }
  const fastest={id:'fast-route',kind:'fast',distanceKm:10,durationMinutes:10,
    routePath:[[-23.55,-46.63],[-23.54,-46.62]],routeSteps:[],trafficStatus:'unavailable',tollStatus:'unchecked'};
  const tourist={id:'museum-route',kind:'tourist',distanceKm:20,durationMinutes:30,
    routePath:[[-23.55,-46.63],[-23.53,-46.65],[-23.54,-46.62]],routeSteps:[],
    scenicStop:{name:'Museu de teste',coords:[-23.53,-46.65]},trafficStatus:'unavailable',tollStatus:'unchecked'};
  await page.route('**/api/routes/alternatives',route=>route.fulfill({json:{options:[tourist,fastest],trafficDataAvailable:false}}));
  await page.route('**/api/tolls/route',route=>route.fulfill({json:{tolls:[],knownCost:0,status:'unknown',mapUnavailable:false,updatedAt:new Date().toISOString(),warning:''}}));
  await page.route('**/api/weather/route',route=>route.fulfill({json:{weatherPoints:[],hasRainRisk:false,source:'fixture',updatedAt:new Date().toISOString()}}));
  let itineraryRequests=0;
  await page.route('**/api/routes/itinerary',route=>{
    itineraryRequests++;
    return route.fulfill({status:503,json:{error:'Este teste deve manter o passeio já verificado.'}});
  });
  const queries:string[]=[];
  const pendingResponse=new Promise<void>(resolve=>{releaseSearch=resolve;});
  let mode:'error'|'empty'|'success'='error';
  await page.route('**/api/addresses/search?**',async route=>{
    queries.push(new URL(route.request().url()).searchParams.get('q')!);
    if(queries.length===1)await pendingResponse;
    await route.fulfill(mode==='error'?{status:503,json:{error:'Busca indisponível. Tente novamente.'}}:
      {json:{results:mode==='empty'?[]:queries.at(-1)!.startsWith('Av. Paulista')?[
        {id:'near-namesake',name:'Avenida Paulista, 1000',address:'Centro, Campinas, SP',coords:[-23.55,-46.63]},
        {id:'correct-city',name:'Avenida Paulista, 1000',address:'Bela Vista, São Paulo, SP',coords:[-23.54,-46.62]},
        {id:'duplicate',name:'Avenida Paulista, 1000',address:'Bela Vista, São Paulo, SP',coords:[-23.54,-46.62]}
      ]:queries.at(-1)!.startsWith('Rua das Flores')?[
        {id:'street-only',name:'Rua das Flores',address:'Rua das Flores, São Paulo',coords:[-23.55,-46.63]}
      ]:[{id:'osm:way:1',name:'Museu de teste',address:'Cidade de teste',coords:[-23.54,-46.62]}]}});
  });
  await page.goto('http://127.0.0.1:3000/tests/fixtures/navigation-home-search.html?screen='+screen);
  await page.waitForFunction(()=>typeof (window as any).__searchGps==='function');
  await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
  const marker=page.locator('.user-live-marker');
  await marker.waitFor().catch(async error=>{
    console.error(screen,errors,await page.evaluate(()=>({text:document.body.innerText,
      map:document.querySelector<HTMLElement>('[data-map-engine]')?.dataset,
      marker:document.querySelector('.user-live-marker')?.outerHTML})));
    throw error;
  });
  await marker.evaluate(element=>(window as any).__searchArrow=element);
  const suggested=page.getByRole('region',{name:'Viagens sugeridas'});
  const originalSuggestion=suggested.getByRole('button',{name:/Parque sugerido/});
  if(screen==='home')await originalSuggestion.waitFor();
  await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()-6_001}));
  await page.waitForFunction(()=>document.querySelector('.user-live-marker')?.getAttribute('data-gps-state')==='stale');
  assert.equal(await marker.evaluate(element=>element===(window as any).__searchArrow),true,`${screen}: signal loss must keep the same arrow`);
  if(screen==='home')assert.equal(await originalSuggestion.isVisible(),true,
    'a temporary GPS signal loss keeps the loaded suggestion');
  await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
  await page.waitForFunction(()=>document.querySelector('.user-live-marker')?.getAttribute('data-gps-state')==='live');
  const input=page.getByRole('searchbox',{name:'Para onde quer ir?'});
  const submit=page.getByRole('button',{name:'Pesquisar destino',exact:true});
  if(screen==='home'){
    const homeGps=page.getByRole('button',{name:'Atualizar GPS',exact:true});
    assert.equal(await homeGps.locator('svg.lucide-locate-fixed').getAttribute('width'),'22');
    await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.5501,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
    const nextNearby=page.waitForRequest(request=>{
      if(!request.url().endsWith('/api/places/search'))return false;
      const {points,bounds,radiusKm}=request.postDataJSON();
      return radiusKm===5&&!bounds&&points[0][0]===-23.554;
    });
    await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.554,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
    await nextNearby;
    assert.equal(await originalSuggestion.isVisible(),true,
      'the card stays visible while an updated search for the nearby area is pending');
    releaseNearby();
    await suggested.getByRole('button',{name:/Parque da nova área/}).waitFor();
    assert.deepEqual(nearbyQueries,[-23.55,-23.554],'small GPS changes do not repeat the nearby search');
    assert.equal(await originalSuggestion.count(),0,'a successful search replaces previous cards');
    await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
    const layout=await page.evaluate(()=>{
      const heading=document.querySelector('.rdv-figma-home-sheet h2');
      const search=document.querySelector('[data-testid="home-inline-destination-search"]');
      const sheet=document.querySelector('[data-testid="home-main-sheet"]');
      const map=document.querySelector('.rdv-navigation-screen');
      const searchRect=search?.getBoundingClientRect(),titleRect=heading?.getBoundingClientRect(),sheetRect=sheet?.getBoundingClientRect();
      return {nested:!!search&&!!sheet?.contains(search),
        titleBeforeSearch:!!titleRect&&!!searchRect&&searchRect.top>titleRect.bottom,
        searchInsideSheet:!!searchRect&&!!sheetRect&&searchRect.bottom<=sheetRect.bottom,
        noFloatingSearch:!(map?.querySelector(':scope > form[role="search"]')),
        collapsedHeight:sheetRect?.height||0,
        searchVisible:!!searchRect&&searchRect.height>40};
    });
    assert.equal(layout.nested,true,'address search is contained in the home panel');
    assert.equal(layout.titleBeforeSearch,true,'address search is below RUAVO title');
    assert.equal(layout.searchInsideSheet,true,'the initial mobile search stays inside the panel');
    assert.equal(layout.noFloatingSearch,true,'no duplicate search overlays the map');
    assert.equal(layout.searchVisible,true);
    assert.ok(layout.collapsedHeight>=300,'the sheet rises to make room for the search');
    const savedShortcut=page.getByRole('button',{name:'Salvos',exact:true});
    assert.equal(await savedShortcut.getAttribute('aria-expanded'),'false');
    await savedShortcut.tap();
    await page.getByRole('region',{name:'Endereços salvos na busca'}).waitFor();
    await page.getByText('Entre para acessar os salvos.').waitFor();
    assert.equal(await savedShortcut.getAttribute('aria-expanded'),'true');
    await savedShortcut.tap();
    await page.getByRole('region',{name:'Endereços salvos na busca'}).waitFor({state:'hidden'});
    assert.equal(await savedShortcut.getAttribute('aria-expanded'),'false');
  }
  await input.fill('Museu de teste');
  await submit.tap();
  const progress=page.getByRole('status').filter({hasText:'Pesquisando endereço...'});
  await progress.waitFor();await page.waitForTimeout(350);
  assert.equal(await progress.evaluate(element=>{
    const r=element.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return !!top&&(top===element||element.contains(top));
  }),true,`${screen}: search progress must stay visible above the map`);
  releaseSearch();
  const alert=page.getByRole('alert').filter({hasText:'Busca indisponível'});
  await alert.waitFor();
  assert.equal(await alert.evaluate(element=>{
    const r=element.getBoundingClientRect();
    const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return !!top&&(top===element||element.contains(top));
  }),true,'search failures must appear above the full-screen map, inside the viewport');
  mode='empty';
  await input.press('Enter');
  await page.getByRole('alert').filter({hasText:'Nenhum destino encontrado'}).waitFor();
  mode='success';
  await submit.tap();
  const destinationPanel=page.getByRole('region',{name:'Destino no mapa'});
  await destinationPanel.getByRole('heading',{name:'Museu de teste'}).waitFor();
  const fastCard=destinationPanel.getByRole('button',{name:/^Rota mais rápida/});
  const touristCard=destinationPanel.getByRole('button',{name:/^Rota turística/});
  await fastCard.waitFor();
  assert.equal(await fastCard.getAttribute('aria-pressed'),'true',`${screen}: direct search must select the fastest route`);
  assert.equal(await touristCard.getAttribute('aria-pressed'),'false');
  if(screen==='home'){
    await page.evaluate(()=>{
      (window as any).__countdownGpsTimer=setInterval(()=>(window as any).__searchGps({
        coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()
      }),1000);
    });
    // Use the browser's simulated clock, not the runner's real Date.now().
    // A short lead keeps pauseAt in the future despite CI/Playwright RPC delays.
    const browserNow=await page.evaluate(()=>Date.now());
    await page.clock.pauseAt(browserNow+5_000);
    await fastCard.tap();
    await page.clock.runFor(100);
    assert.equal(await destinationPanel.getByRole('timer').innerText(),'10s');
    const dimensions=await destinationPanel.locator('.rdv-route-countdown-frame').evaluate(element=>{
      const svg=element as SVGSVGElement,button=svg.parentElement!;
      return {width:svg.viewBox.baseVal.width,height:svg.viewBox.baseVal.height,
        buttonWidth:button.clientWidth,buttonHeight:button.clientHeight,
        stroke:getComputedStyle(svg.querySelector('.rdv-route-countdown-border')!).strokeWidth};
    });
    assert.equal(dimensions.width,dimensions.buttonWidth);
    assert.equal(dimensions.height,dimensions.buttonHeight);
    assert.equal(dimensions.stroke,'2.5px');
    await page.clock.runFor(8900);
    assert.equal(await page.evaluate(()=>!!(window as any).__startedRouteTrip),false,'must not depart after only 9 seconds');
    await fastCard.tap();
    await page.clock.runFor(100);
    assert.equal(await destinationPanel.getByRole('timer').innerText(),'10s','tapping the selected route restarts the full countdown');
    await page.clock.runFor(9800);
    assert.equal(await page.evaluate(()=>!!(window as any).__startedRouteTrip),false);
    await page.clock.runFor(200);
    assert.equal(await page.evaluate(()=>(window as any).__startedRouteTrip?.modality),'rapida');
    await page.evaluate(()=>clearInterval((window as any).__countdownGpsTimer));
    await page.clock.resume();
  }
  await destinationPanel.getByRole('button',{name:'Iniciar rota selecionada'}).tap();
  assert.equal(await page.evaluate(()=>(window as any).__startedRouteTrip.modality),'rapida');
  await touristCard.tap();
  await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
  assert.equal(await touristCard.getAttribute('aria-pressed'),'true',`${screen}: GPS updates must preserve manual route selection`);
  await destinationPanel.getByRole('button',{name:'Iniciar rota selecionada'}).tap();
  assert.equal(await page.evaluate(()=>(window as any).__startedRouteTrip.modality),'turistica');
  assert.deepEqual(queries,['Museu de teste','Museu de teste','Museu de teste'],'one request per tap or keyboard submit');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='Para onde quer ir?'),false,'close the keyboard after locating the address');
  await page.getByRole('button',{name:'Sair da visualização do destino'}).click();
  await input.fill('Outra rua próxima');
  const results=page.getByRole('group',{name:'Sugestões de endereços'});
  const choice=results.getByRole('button',{name:/^Escolher destino Museu de teste/});
  await choice.waitFor();
  assert.match(await results.innerText(),/km em linha reta/,
    `${screen}: suggestions must distinguish geodesic distance from driving kilometres`);
  assert.equal(await choice.evaluate(element=>{
    const box=element.getBoundingClientRect(),top=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    return !!top&&(top===element||element.contains(top));
  }),true,`${screen}: suggestions must remain clickable above map controls`);
  const requestsAfterTyping=queries.length;
  for(let update=0;update<3;update++)await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
  await page.waitForTimeout(650);
  assert.equal(queries.length,requestsAfterTyping,`${screen}: GPS ticks must not repeat a text query`);
  await choice.tap();
  await page.getByRole('region',{name:'Destino no mapa'}).getByRole('heading',{name:'Museu de teste'}).waitFor();
  assert.equal(queries.length,requestsAfterTyping,`${screen}: choosing a suggestion must not search it again`);
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')==='Para onde quer ir?'),false);
  await page.getByRole('button',{name:'Sair da visualização do destino'}).click();
  await input.fill('Texto a cancelar');
  await input.fill('ab');
  await page.waitForTimeout(650);
  assert.equal(queries.length,requestsAfterTyping,`${screen}: short text cancels the pending suggestion request`);
  assert.equal(await results.count(),0);
  // Street-only results must open a fixed-center pin instead of routing to a centroid.
  await input.fill('Rua das Flores');
  await submit.tap();
  const picker=page.getByRole('dialog',{name:'Marcar endereço no mapa'});
  await picker.waitFor();
  const mapPicker=picker.getByTestId('manual-address-map');
  await mapPicker.waitFor();
  assert.equal(await picker.getByRole('button',{name:'Confirmar local do pino'}).isDisabled(),true,
    'opening the road center must not create a confirmed house position');
  assert.equal(await page.getByRole('region',{name:'Destino no mapa'}).count(),0,
    'street-level search must not start navigation before the user chooses a point');
  await picker.getByRole('button',{name:'Fechar mapa'}).click();
  await picker.waitFor({state:'hidden'});
  if(screen==='home'){
    await input.fill('Av. Paulista São Paulo');
    await results.waitFor();
    const addresses=results.getByRole('button');
    const numbered=addresses.filter({has:page.getByText('Avenida Paulista, 1000',{exact:true})});
    assert.equal(await numbered.count(),2,'duplicate entries must not fill the list, while stored tourist addresses remain eligible');
    assert.match(await numbered.first().innerText(),/Bela Vista, São Paulo/,'the written city takes precedence over a nearby namesake');
    await numbered.first().click();
    await destinationPanel.getByRole('heading',{name:'Avenida Paulista, 1000'}).waitFor();
    await page.getByRole('button',{name:'Sair da visualização do destino'}).click();
    await page.getByRole('button',{name:'Rota com origem e destino'}).click();
    const guestForm=page.getByRole('dialog',{name:'Escolher origem e destino'});
    await guestForm.getByRole('textbox',{name:'Destino',exact:true}).fill('Museu de teste');
    await guestForm.getByRole('button',{name:'Buscar destino',exact:true}).click();
    await guestForm.getByRole('button',{name:/Museu de teste Cidade de teste/}).click();
    await guestForm.getByRole('button',{name:'Ver percurso'}).click();
    const guestPreview=page.getByRole('dialog',{name:'Visualizar viagem'});
    await guestPreview.getByRole('button',{name:'Ajustar',exact:true}).click();
    assert.equal(await guestForm.getByRole('textbox',{name:'Destino',exact:true}).inputValue(),'Museu de teste');
    await page.goto('http://127.0.0.1:3000/tests/fixtures/navigation-home-search.html?vehicle=1');
    await page.waitForFunction(()=>typeof (window as any).__searchGps==='function');
    await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
    const openPlanning=page.getByRole('button',{name:'Rota com origem e destino'});
    await openPlanning.click();
    const form=page.getByRole('dialog',{name:'Escolher origem e destino'});
    assert.equal(await form.getByRole('radio',{name:/^Mais rápida/}).isChecked(),true,'a rota normal é a mais rápida');
    await form.getByRole('radio',{name:/^Mais turística/}).check();
    await form.getByRole('textbox',{name:'Destino',exact:true}).fill('Museu de teste');
    await form.getByRole('button',{name:'Buscar destino',exact:true}).click();
    await form.getByRole('button',{name:/Museu de teste Cidade de teste/}).click();
    await form.getByRole('button',{name:'Ver percurso',exact:true}).click();
    let preview=page.getByRole('dialog',{name:'Visualizar viagem'});
    await preview.waitFor();
    await preview.getByRole('button',{name:'Iniciar viagem',exact:true}).click();
    let trip=await page.evaluate(()=>(window as any).__startedRouteTrip);
    assert.equal(trip.modality,'turistica');assert.equal(trip.durationMinutes,30);
    assert.deepEqual(trip.waypointOrder,[[-23.55,-46.63],[-23.53,-46.65],[-23.54,-46.62]]);
    await openPlanning.click();
    assert.equal(await form.getByRole('radio',{name:/^Mais rápida/}).isChecked(),true,
      'reopening origin/destination restores the fast default');
    await form.getByRole('button',{name:'Ver percurso',exact:true}).click();
    await preview.waitFor();
    await preview.getByRole('button',{name:'Iniciar viagem',exact:true}).click();
    trip=await page.evaluate(()=>(window as any).__startedRouteTrip);
    assert.equal(trip.modality,'rapida');assert.equal(trip.durationMinutes,10);
    await openPlanning.click();
    assert.equal(await form.getByRole('radio',{name:/^Mais rápida/}).isChecked(),true,
      'reopening origin/destination restores the fast default');
    await form.getByRole('radio',{name:/^Mais turística/}).check();
    await form.getByRole('button',{name:'Ver percurso',exact:true}).click();
    await preview.waitFor();
    await preview.getByRole('button',{name:'Ajustar',exact:true}).click();
    const adjustment=page.getByRole('dialog',{name:'Planejamento da viagem'});
    await adjustment.waitFor();await page.waitForTimeout(650);
    assert.equal(itineraryRequests,0,'opening budget adjustment must not erase verified scenic waypoints');
    await adjustment.getByRole('button',{name:'Iniciar Viagem',exact:true}).click();
    trip=await page.evaluate(()=>(window as any).__startedRouteTrip);
    assert.equal(trip.modality,'turistica');assert.equal(trip.durationMinutes,30);
    assert.deepEqual(trip.waypointOrder,[[-23.55,-46.63],[-23.53,-46.65],[-23.54,-46.62]]);
    assert.deepEqual(trip.routePath,tourist.routePath);
  }
  assert.deepEqual(errors,[]);
  await page.close();
  }
  console.log('PASS: Home/Map search defaults to fastest; origin/destination defaults to fastest, tourist only when chosen, manual switching and scenic route survive adjustment.');
}finally{releaseSearch();releaseNearby();await browser?.close();await vite.close();}
