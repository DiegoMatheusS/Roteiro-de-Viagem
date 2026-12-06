import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';

// "Escolher destino" (also opened from Criar Comboio): after picking the destination the user can
// preview it on the map and add intermediate stops, which go to the itinerary in order.
const shots=process.env.UI_SCREENSHOT_DIR;
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:420,height:850},hasTouch:true,isMobile:true});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'geolocation',{value:{
      watchPosition(success:Function){(window as any).__searchGps=success;return 1;},
      getCurrentPosition(success:Function){success({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()});},clearWatch(){}
    }});
  });
  await page.route('**/*',route=>{
    const url=route.request().url();
    if(url.includes('tile.openstreetmap.org'))return route.fulfill({status:200,contentType:'image/png',
      body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64')});
    if(url.includes('tiles.openfreemap.org'))return route.fulfill({json:{version:8,sources:{},layers:[
      {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}});
    return route.fallback();
  });
  await page.route('**/api/**',route=>route.fulfill({json:{stations:[],places:[],options:[]}}));
  const park={id:'park-1',name:'Parque das árvores',kind:'park',lat:-23.5493,lng:-46.63,address:'Rua do parque',
    sourceUrl:'',description:'',website:'',phone:'',active:true,managed:true};
  await page.route('**/api/places/search',route=>route.fulfill({json:{places:[park]}}));
  let addressSearches=0;
  await page.route('**/api/tolls/route',route=>route.fulfill({json:{tolls:[],knownCost:0,status:'unknown',mapUnavailable:false,updatedAt:new Date().toISOString(),warning:''}}));
  await page.route('**/api/weather/route',route=>route.fulfill({json:{weatherPoints:[],hasRainRisk:false,source:'fixture',updatedAt:new Date().toISOString()}}));
  await page.route('**/api/addresses/search?**',route=>{
    const q=new URL(route.request().url()).searchParams.get('q')||'';addressSearches++;
    return route.fulfill({json:{results:q.startsWith('Posto')
      ?[{id:'osm:node:7',name:'Posto de teste',address:'Bairro de teste',coords:[-23.53,-46.65]}]
      :[{id:'osm:way:1',name:'Museu de teste',address:'Cidade de teste',coords:[-23.54,-46.62]}]}});
  });
  let itineraryBody:any=null;
  await page.route('**/api/routes/itinerary',route=>{
    itineraryBody=route.request().postDataJSON();
    return route.fulfill({json:{distanceKm:15,durationMinutes:25,drivingMinutes:25,
      routePath:[[-23.55,-46.63],[-23.53,-46.65],[-23.54,-46.62]],routeSteps:[],
      manualStops:[{id:itineraryBody.manualStops[0].id,location:{id:'osm:node:7',name:'Posto de teste',coords:[-23.53,-46.65]},stayMinutes:0}],
      acceptedSuggestions:[],waypoints:[[-23.55,-46.63],[-23.53,-46.65],[-23.54,-46.62]],warnings:[]}});
  });
  await page.goto('http://127.0.0.1:3000/tests/fixtures/navigation-home-search.html?vehicle=1');
  await page.waitForFunction(()=>typeof (window as any).__searchGps==='function');
  await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
  await page.getByRole('button',{name:'Rota com origem e destino'}).click();
  const form=page.getByRole('dialog',{name:'Escolher origem e destino'});
  const viewOnMap=form.getByRole('button',{name:'Ver no mapa',exact:true});
  await viewOnMap.waitFor();
  // Empty field: nearby passeios are offered without typing.
  const suggestions=form.getByRole('group',{name:'Sugestões perto de você'});
  await suggestions.getByRole('button',{name:/Parque das árvores/}).waitFor();
  if(shots)await page.screenshot({path:`${shots}/0-sugestoes.png`});
  // "Ver no mapa" works before choosing anything: the app map with the passeio icons; "Ir" picks the destination.
  await viewOnMap.click();
  const mapDialog=page.getByRole('dialog',{name:'Ver no mapa'});
  const parkPin=mapDialog.getByRole('button',{name:'Ver Parque das árvores',exact:true});
  await parkPin.waitFor({timeout:20000});
  assert.equal(await parkPin.locator('.rdv-map-place-icon').getAttribute('data-place-kind'),'park');
  if(shots)await page.screenshot({path:`${shots}/1-mapa-pontos.png`});
  // Panning the map must not snap back to the GPS arrow on the next GPS update; only after 8 s idle.
  const mapArea=mapDialog.getByTestId('place-preview-map');
  const arrow=mapDialog.locator('.user-live-marker');
  await arrow.waitFor({state:'attached'});
  const box=(await mapArea.boundingBox())!;
  const arrowOffset=async()=>{const b=(await arrow.boundingBox())!;
    return Math.hypot(b.x+b.width/2-(box.x+box.width/2),b.y+b.height/2-(box.y+box.height/2));};
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width/2-150,box.y+box.height/2-200,{steps:8});
  await page.mouse.up();
  const movedAt=Date.now();
  await page.waitForTimeout(400);
  assert.ok(await arrowOffset()>120,'the drag moved the map away from the arrow');
  for(const latitude of [-23.5501,-23.5502,-23.5503]){
    await page.evaluate(lat=>(window as any).__searchGps({coords:{latitude:lat,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}),latitude);
    await page.waitForTimeout(1000);
  }
  assert.ok(await arrowOffset()>120,'GPS updates within 8 s do not pull the map back');
  // Keep the GPS live (as on a phone) while waiting for the 8 s idle window.
  while(Date.now()-movedAt<10500){
    await page.evaluate(()=>(window as any).__searchGps({coords:{latitude:-23.5503,longitude:-46.63,accuracy:6,speed:0,heading:90},timestamp:Date.now()}));
    await page.waitForTimeout(1000);
  }
  assert.ok(await arrowOffset()<60,'after 8 s without touching, the map returns to the GPS arrow');
  await parkPin.press('Enter');
  await page.getByRole('button',{name:'Ir para Parque das árvores'}).click();
  await mapDialog.waitFor({state:'detached'});
  assert.equal(await form.getByRole('textbox',{name:'Destino',exact:true}).inputValue(),'Parque das árvores');
  // Typing suggests by itself, with no tap on "Buscar".
  const before=addressSearches;
  await form.getByRole('textbox',{name:'Destino',exact:true}).fill('');
  await form.getByRole('textbox',{name:'Destino',exact:true}).pressSequentially('Museu',{delay:40});
  await form.getByRole('button',{name:/Museu de teste Cidade de teste/}).click();
  assert.equal(addressSearches-before,1,'one debounced search while typing');
  const addStops=form.getByRole('button',{name:'Adicionar paradas',exact:true});
  const [mapBox,stopsBox]=[await viewOnMap.boundingBox(),await addStops.boundingBox()];
  assert.ok(mapBox&&stopsBox&&stopsBox.y>mapBox.y,'"Adicionar paradas" sits below "Ver no mapa"');
  if(shots)await page.screenshot({path:`${shots}/1-destino-escolhido.png`});

  await addStops.click();
  await form.getByRole('textbox',{name:'Parada 1',exact:true}).pressSequentially('Posto',{delay:40});
  await form.getByRole('button',{name:/Posto de teste Bairro de teste/}).click();
  await form.getByRole('button',{name:'Adicionar outra parada',exact:true}).waitFor();
  if(shots)await page.screenshot({path:`${shots}/3-parada-adicionada.png`});
  await viewOnMap.click();
  await mapDialog.getByText('1 parada(s) no caminho').waitFor();
  if(shots)await page.screenshot({path:`${shots}/4-mapa-com-parada.png`});
  await mapDialog.getByRole('button',{name:'Fechar mapa'}).click();

  await form.getByRole('button',{name:'Ver percurso',exact:true}).click();
  const preview=page.getByRole('dialog',{name:'Visualizar viagem'});
  await preview.waitFor({timeout:15000});
  assert.equal(itineraryBody.manualStops.length,1);
  assert.equal(itineraryBody.manualStops[0].locationId,'osm:node:7');
  assert.deepEqual(itineraryBody.destinationCoords,[-23.54,-46.62]);
  if(shots)await page.screenshot({path:`${shots}/5-percurso-com-parada.png`});
  assert.deepEqual(errors,[]);
  console.log('destination stops UI ok');
}finally{
  await browser?.close();
  await vite.close();
}
