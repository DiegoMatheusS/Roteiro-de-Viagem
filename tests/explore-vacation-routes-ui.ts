import assert from 'node:assert/strict';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';

// Explorar > Para passear nas férias no celular: o painel com as rotas prontas
// precisa rolar até o fim, e tocar numa rota abre a prévia do percurso.
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser:import('playwright').Browser|undefined;
const shots=process.env.EXPLORE_VACATION_SHOTS;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eaf0ef'}}).png().toBuffer();
  const page=await browser.newPage({viewport:{width:360,height:800},hasTouch:true,reducedMotion:'reduce'});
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
  await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
    {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
  await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[],alerts:[],closures:[]}}));
  const routes=Array.from({length:10},(_,i)=>({id:`vacation:seed-${i+1}`,title:i===0?'Litoral Norte':`Rota pronta ${i+1}`,
    description:'Praias e faróis de São Sebastião a Ubatuba, com Maresias e Ilhabela no caminho.',state:'SP',icon:'waves',
    published:true,sortOrder:i,ratingAverage:null,ratingCount:0,
    stops:[{id:`vacation-stop:a${i}`,name:'São Sebastião',address:'',lat:-23.7951,lng:-45.4143,stayMinutes:0},
      {id:`vacation-stop:b${i}`,name:'Ubatuba',address:'',lat:-23.4332,lng:-45.0834,stayMinutes:0}]}));
  await page.route('**/api/vacation-routes',route=>route.fulfill({json:{items:routes}}));
  let itineraryBody:any;
  await page.route('**/api/routes/itinerary',route=>{
    itineraryBody=route.request().postDataJSON();
    const path=[[-23.55,-46.63],[-23.7951,-45.4143],[-23.4332,-45.0834]];
    return route.fulfill({json:{distanceKm:245.8,drivingMinutes:246,durationMinutes:246,routePath:path,routeSteps:[],
      waypoints:path,manualStops:itineraryBody.manualStops.map((stop:any)=>({id:stop.id,stayMinutes:stop.stayMinutes,
        location:{id:stop.locationId,name:'São Sebastião',address:'',coords:[-23.7951,-45.4143],category:'city'}})),
      acceptedSuggestions:[],suggestions:[],warnings:[],exceedsLimit:false,tollsStatus:'unknown'}});
  });
  await page.goto('http://127.0.0.1:3000/tests/fixtures/explore-panel.html');
  await page.waitForFunction(()=>typeof (window as any).__exploreGps==='function');
  await page.evaluate(()=>(window as any).__exploreGps({
    coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:null},timestamp:Date.now()}));
  const region=page.getByRole('region',{name:'Explorar passeios'});
  await region.getByRole('button',{name:'Para passear nas férias'}).click();
  await region.getByRole('button',{name:'Abrir rota de férias Rota pronta 10'}).waitFor({state:'attached'});
  const list=region.locator('.rdv-explore-list');
  const sheet=(await region.locator('.rdv-explore-sheet').boundingBox())!;
  if(shots)await page.screenshot({path:`${shots}/1-ferias-topo.png`});

  // Rolar com o dedo dentro do painel (não com scrollIntoView, que força a rolagem).
  const box=(await list.boundingBox())!;
  assert.ok(box.height>120,`a área rolável tem altura útil (${box.height}px)`);
  const cdp=await page.context().newCDPSession(page);
  const x=Math.round(box.x+box.width/2);
  for(let i=0;i<40&&await list.evaluate(el=>el.scrollTop<el.scrollHeight-el.clientHeight-1);i++){
    const y=Math.round(box.y+box.height*0.85);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let step=1;step<=8;step++){
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-Math.round(box.height*0.7*step/8)}]});
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForTimeout(120);
  }
  const scrolled=await list.evaluate(el=>({top:el.scrollTop,h:el.scrollHeight,c:el.clientHeight}));
  assert.ok(scrolled.top>200,`o dedo rola a lista de rotas ${JSON.stringify(scrolled)}`);
  assert.ok(await list.evaluate(el=>el.scrollTop>=el.scrollHeight-el.clientHeight-1),'o dedo chega ao fim da lista');
  const end=(await list.locator(':scope > *').last().boundingBox())!;
  assert.ok(end.y+end.height<=sheet.y+sheet.height+1,`o último item da lista aparece dentro do painel (${JSON.stringify(end)})`);
  if(shots)await page.screenshot({path:`${shots}/2-ferias-rolado.png`});

  await list.evaluate(el=>{el.scrollTop=0;});
  await region.getByRole('button',{name:'Abrir rota de férias Litoral Norte'}).click();
  await page.getByText('Sem avaliações ainda — seja a primeira pessoa a avaliar.').waitFor({timeout:15000});
  assert.equal(itineraryBody.manualStops.length,1);
  assert.equal(itineraryBody.manualStops[0].locationId,'vacation-stop:a0');
  assert.deepEqual(itineraryBody.destinationCoords,[-23.4332,-45.0834]);
  assert.equal(await region.getByRole('alert').count(),0,'sem mensagem de erro');
  if(shots)await page.screenshot({path:`${shots}/3-rota-aberta.png`});
  assert.deepEqual(errors,[],errors.join('\n'));
  console.log('Explorar férias: lista rola até a última rota e a rota pronta abre o percurso.');
}finally{
  await browser?.close();
  await vite.close();
}
