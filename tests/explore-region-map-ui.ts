import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import {chromium} from 'playwright';
import {createServer} from 'vite';

// Explorar: escolher uma região no seletor leva o mapa até ela e mostra os
// passeios de lá, inclusive longe do GPS (o mapa só busca pontos a partir do zoom 9).
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser:import('playwright').Browser|undefined;
const shots=process.env.EXPLORE_REGION_SHOTS;
try{
  const launched=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  browser=launched;
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eaf0ef'}}).png().toBuffer();
  for(const fallback of [false,true]){
    const engine=fallback?'leaflet-fallback':'maplibre-standalone';
    const page=await launched.newPage({viewport:{width:402,height:874},hasTouch:true,reducedMotion:'reduce'});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'geolocation',{value:{
        watchPosition(success:Function){
          (window as any).__exploreGps=success;return 1;
        },clearWatch(){}
      }});
    });
    await page.route(/^https:\/\//,route=>route.fulfill({contentType:'image/png',body:tile}));
    await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[
      {id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
    await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[],alerts:[],closures:[]}}));
    await page.goto('http://127.0.0.1:3000/tests/fixtures/explore-panel.html');
    if(fallback){
      await page.locator('[data-map-engine="maplibre-standalone"][data-map-ready="true"]').waitFor();
      await page.locator('.maplibregl-canvas').evaluate(canvas=>canvas.dispatchEvent(new Event('webglcontextlost',{cancelable:true})));
    }
    const map=page.locator(`[data-map-engine="${engine}"]`);
    await map.waitFor();
    await page.waitForFunction(()=>typeof (window as any).__exploreGps==='function');
    await page.evaluate(()=>(window as any).__exploreGps({
      coords:{latitude:-23.55,longitude:-46.63,accuracy:6,speed:0,heading:null},timestamp:Date.now()}));
    const view=async()=>map.evaluate(element=>({center:JSON.parse((element as HTMLElement).dataset.mapCenter||'[0,0]') as [number,number],
      zoom:Number((element as HTMLElement).dataset.mapZoom)}));
    await page.waitForFunction(engine=>Number(document.querySelector<HTMLElement>(`[data-map-engine="${engine}"]`)?.dataset.mapZoom)===12.5,engine);
    const region=page.getByRole('region',{name:'Explorar passeios'});
    const picker=region.getByLabel('Região dos passeios');
    const summary=region.locator('.rdv-explore-sheet-title span');
    const pin=(id:string)=>map.locator(`[data-poi-id="${id}"]`);
    const waitView=async(test:(center:[number,number],zoom:number)=>boolean,label:string)=>{
      for(let i=0;i<60;i++){const {center,zoom}=await view();if(test(center,zoom))return;await page.waitForTimeout(100);}
      assert.fail(`${label}: ${JSON.stringify(await view())}`);
    };
    assert.equal(await pin('sp-ubatuba').isVisible(),false,'Ubatuba fica fora da tela no início');
    if(shots)await page.screenshot({path:`${shots}/${fallback?'fallback':'nativo'}-0-inicio.png`});

    await picker.selectOption('coast');
    await summary.filter({hasText:'Litoral de SP'}).waitFor();
    await waitView(([lat,lng],zoom)=>lat<-23.4&&lat>-24.8&&lng>-47.5&&lng<-45&&zoom<10,'o mapa vai até o litoral');
    await pin('sp-ubatuba').waitFor({state:'visible'});
    await pin('sp-ilhabela').waitFor({state:'visible'});
    assert.equal(await pin('sp-holambra').isVisible(),false,'pontos do interior não são fixados no litoral');
    if(shots)await page.screenshot({path:`${shots}/${fallback?'fallback':'nativo'}-1-litoral.png`});

    await picker.selectOption('inland');
    await summary.filter({hasText:'Interior de SP'}).waitFor();
    await waitView(([lat],zoom)=>lat>-23.5&&zoom<9,'o mapa vai até o interior');
    await pin('sp-holambra').waitFor({state:'visible'});
    await pin('sp-campos-do-jordao').waitFor({state:'visible'});
    if(shots)await page.screenshot({path:`${shots}/${fallback?'fallback':'nativo'}-2-interior.png`});

    await picker.selectOption('metropolitan');
    await summary.filter({hasText:'Capital e Grande SP'}).waitFor();
    await waitView(([lat,lng],zoom)=>Math.abs(lat+23.6)<0.5&&Math.abs(lng+46.6)<0.6&&zoom>=7,'o mapa volta para a capital');
    await pin('sp-parque-ibirapuera').waitFor({state:'visible'});
    if(shots)await page.screenshot({path:`${shots}/${fallback?'fallback':'nativo'}-3-capital.png`});

    await picker.selectOption('all');
    await summary.filter({hasText:'Todas as regiões'}).waitFor();
    await waitView((_center,zoom)=>zoom<7.5,'Todas as regiões enquadra todos os pontos');
    await pin('sp-ubatuba').waitFor({state:'visible'});
    await pin('sp-holambra').waitFor({state:'visible'});
    await pin('sp-parque-ibirapuera').waitFor({state:'visible'});
    if(shots)await page.screenshot({path:`${shots}/${fallback?'fallback':'nativo'}-4-todas.png`});

    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('PASS: o seletor de regiões do Explorar leva o mapa até a região e mostra os passeios dela, nativo e fallback.');
}finally{await browser?.close();await vite.close();}
