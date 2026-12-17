import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';

/** Férias: any city (Belo Horizonte) → trip preview → "Pelo caminho" by group → add a stop. */
const shots=process.env.ROUTE_SUPPORT_SHOTS||'';
const origin:[number,number]=[-23.55,-46.63], bh:[number,number]=[-19.92,-43.94];
const routePath:[number,number][]=Array.from({length:60},(_,i)=>[origin[0]+(bh[0]-origin[0])*i/59,origin[1]+(bh[1]-origin[1])*i/59]);
const at=(t:number,off=0):[number,number]=>[origin[0]+(bh[0]-origin[0])*t+off,origin[1]+(bh[1]-origin[1])*t];
const item=(id:string,name:string,kind:string,group:string,t:number,extra:Record<string,unknown>={})=>({
  id,name,kind,group,coords:at(t,0.003),km:Math.round(586*t),offRouteKm:0.4,nearDestination:false,verified:false,onMap:true,...extra});
const empty={fuel:[],food:[],sleep:[],visit:[],safety:[]};
const full={
  fuel:[item('osm:node:1','Posto Fernão Dias','fuel','fuel',0.2),item('osm:node:2','Posto Graal','fuel','fuel',0.55)],
  food:[item('osm:node:3','Restaurante da Estrada','restaurant','food',0.4)],
  sleep:[item('osm:node:4','Pousada Serra Verde','inn','sleep',0.6),
    item('osm:node:5','Hotel Centro BH','hotel','sleep',1,{nearDestination:true,offRouteKm:2.1,km:586})],
  visit:[item('admin-1','Mirante da Serra','viewpoint','visit',0.7,{verified:true})],
  safety:[item('osm:node:6','Posto da Polícia Rodoviária Federal','police','safety',0.45,{phone:'(31) 3333-0000'})]
};

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eaf0ef'}}).png().toBuffer();
  for(const theme of ['light','dark']){
    const page=await browser.newPage({viewport:{width:402,height:874},hasTouch:true,reducedMotion:'reduce'});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    // Plain string: tsx would add __name helpers to functions passed to the page.
    await page.addInitScript(`(()=>{const lat=${origin[0]},lng=${origin[1]};
      const fix=()=>({coords:{latitude:lat,longitude:lng,accuracy:10,heading:null,speed:null},timestamp:Date.now()});
      Object.defineProperty(navigator,'geolocation',{value:{
        getCurrentPosition(success){success(fix());},
        watchPosition(success){setTimeout(()=>success(fix()),50);return window.setInterval(()=>success(fix()),1000);},
        clearWatch(id){window.clearInterval(id);}
      }});})()`);
    await page.route(/^https:\/\//,route=>route.fulfill({contentType:'image/png',body:tile}));
    await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
      {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
    await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[],results:[]}}));
    await page.route('**/api/addresses/search?**',route=>route.fulfill({json:{results:[
      {id:'osm:relation:2721',name:'Belo Horizonte',address:'Belo Horizonte, Minas Gerais',coords:bh,category:'city'}]}}));
    await page.route('**/api/routes/alternatives',route=>route.fulfill({json:{options:[{id:'bh-route',kind:'fast',
      distanceKm:586,durationMinutes:420,routePath,routeSteps:[],trafficStatus:'unavailable',tollStatus:'unchecked'}],trafficDataAvailable:false}}));
    const supportCalls:{discover:boolean;points:number}[]=[];
    await page.route('**/api/routes/support',route=>{
      const body=route.request().postDataJSON();
      supportCalls.push({discover:body.discover,points:body.routePath.length});
      // First answer: what RUAVO already knows; then the OpenStreetMap rounds fill the trip.
      const round=supportCalls.filter(call=>call.discover).length;
      return route.fulfill({json:body.discover
        ?{groups:full,pending:round<2,mapUnavailable:false}
        :{groups:{...empty,visit:full.visit},pending:true,mapUnavailable:false}});
    });
    const itineraryBodies:any[]=[];
    await page.route('**/api/routes/itinerary',route=>{
      const body=route.request().postDataJSON();itineraryBodies.push(body);
      const stops=body.manualStops.map((stop:any)=>({id:stop.id,stayMinutes:stop.stayMinutes,
        location:Object.values(full).flat().map(place=>({id:place.id,name:place.name,coords:place.coords,category:place.kind}))
          .find(place=>place.id===stop.locationId)}));
      return route.fulfill({json:{distanceKm:590,drivingMinutes:430,durationMinutes:430,routePath,routeSteps:[],
        waypoints:[body.originCoords,...stops.map((stop:any)=>stop.location.coords),body.destinationCoords],
        manualStops:stops,acceptedSuggestions:[],suggestions:[],warnings:[],exceedsLimit:false,tollsStatus:'unknown'}});
    });
    await page.goto(`http://127.0.0.1:3000/tests/fixtures/route-support.html?theme=${theme}`);
    const region=page.getByRole('region',{name:'Explorar passeios'});
    await region.getByRole('button',{name:'Para passear nas férias'}).click();
    await region.getByRole('searchbox',{name:'Buscar passeios'}).fill('Belo Horizonte');
    const cityTrip=region.getByRole('button',{name:'Planejar viagem de férias para Belo Horizonte'});
    await cityTrip.waitFor({timeout:10_000});
    if(shots&&theme==='light')await page.screenshot({path:`${shots}/1-ferias-buscar-cidade.png`});
    await cityTrip.click();

    const preview=page.getByRole('dialog',{name:'Visualizar viagem'});
    await preview.waitFor({timeout:10_000});
    const support=preview.getByRole('region',{name:'Pelo caminho'});
    await support.waitFor();
    const fuelChip=support.getByRole('button',{name:'Abastecer (2)'});
    await fuelChip.waitFor({timeout:10_000});
    await support.getByRole('button',{name:'Ver Posto Fernão Dias no mapa'}).waitFor();
    await support.getByText('km 117 · a 0,4 km da rota').waitFor();
    assert.ok(supportCalls.length>=3,'plain lookup, then discovery rounds until nothing is pending');
    assert.equal(supportCalls[0].discover,false);
    assert.equal(supportCalls.at(-1)!.discover,true);
    assert.ok(supportCalls.every(call=>call.points===routePath.length));
    await page.getByText('Procurando mais lugares ao longo da rota…').waitFor({state:'detached'});
    await preview.getByRole('button',{name:'Arrastar detalhes para expandir ou recolher'}).click();
    if(shots)await page.screenshot({path:`${shots}/${theme==='light'?'2':'5'}-pelo-caminho-abastecer${theme==='dark'?'-escuro':''}.png`});

    await support.getByRole('button',{name:'Dormir (2)'}).click();
    await support.getByRole('button',{name:'Ver Pousada Serra Verde no mapa'}).waitFor();
    await support.getByText('Perto do destino · a 2,1 km').waitFor();
    if(shots&&theme==='light')await page.screenshot({path:`${shots}/3-pelo-caminho-dormir.png`});
    await support.getByRole('button',{name:'Ver Pousada Serra Verde no mapa'}).click();
    // The selected group is pinned on the trip map.
    await page.locator('.managed-place-marker[aria-label="Ver Pousada Serra Verde"]').waitFor({state:'attached',timeout:10_000});
    await page.waitForTimeout(800);
    if(shots&&theme==='light')await page.screenshot({path:`${shots}/3b-pousada-no-mapa.png`});
    await support.getByRole('button',{name:'Segurança (1)'}).click();
    await support.getByRole('link',{name:'(31) 3333-0000'}).waitFor();

    // Add the second fuel stop, then the first: the trip keeps the road order.
    await support.getByRole('button',{name:'Abastecer (2)'}).click();
    await support.getByRole('button',{name:'Adicionar parada Posto Graal'}).click();
    await support.getByRole('button',{name:'Remover parada Posto Graal'}).waitFor();
    await support.getByRole('button',{name:'Adicionar parada Posto Fernão Dias'}).click();
    await support.getByRole('button',{name:'Remover parada Posto Fernão Dias'}).waitFor();
    assert.deepEqual(itineraryBodies.at(-1).manualStops.map((stop:any)=>stop.locationId),['osm:node:1','osm:node:2']);
    assert.deepEqual(itineraryBodies.at(-1).destinationCoords,bh);
    const callsBefore=supportCalls.length;
    await page.waitForTimeout(500);
    assert.equal(supportCalls.length,callsBefore,'adding a stop keeps the same road list');
    if(shots&&theme==='light')await page.screenshot({path:`${shots}/4-parada-adicionada.png`});
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('route support UI ok');
}finally{
  await browser?.close();
  await vite.close();
}
