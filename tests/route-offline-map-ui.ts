import assert from 'node:assert/strict';
import {chromium,type Page} from 'playwright';
import {createServer} from 'vite';
import {fromGeojsonVt} from '@maplibre/vt-pbf';

// A route map saved on the phone keeps navigation's map when the signal
// drops: saved areas still draw streets, unsaved areas stay blank.
const out=process.argv[2];
const style={version:8,sources:{openmaptiles:{type:'vector',url:'https://tiles.openfreemap.org/planet'}},
  layers:[{id:'background',type:'background',paint:{'background-color':'#eef1f4'}},
    {id:'water',type:'fill',source:'openmaptiles','source-layer':'water',paint:{'fill-color':'#d62f2f'}}]};
const tileJson={tiles:['https://tiles.openfreemap.org/planet/test_v1/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:14};
const square=[[0,0],[4096,0],[4096,4096],[0,4096],[0,0]] as unknown as number[];
const fullTile=Buffer.from(fromGeojsonVt({water:{features:[{type:3,tags:{},geometry:[square]}]}} as never,{version:2,extent:4096}));

const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true},logLevel:'error'});
await vite.listen();
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:390,height:720}});
  const page=await context.newPage();
  await page.addInitScript({content:'window.__name = value => value;'});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  let network:'online'|'flaky'='online';let tileRequests=0,maxParallel=0,active=0;
  await page.context().route('**/*',async route=>{
    const url=route.request().url();
    if(!url.startsWith('https://'))return route.fallback();
    if(network==='flaky')return route.abort('timedout');
    if(url.endsWith('/styles/positron'))return route.fulfill({json:style});
    if(url.endsWith('/planet'))return route.fulfill({json:tileJson});
    if(url.includes('/planet/test_v1/')){
      tileRequests++;active++;maxParallel=Math.max(maxParallel,active);
      await new Promise(resolve=>setTimeout(resolve,5));active--;
      return route.fulfill({contentType:'application/x-protobuf',body:fullTile});
    }
    return route.fulfill({status:404,body:''});
  });
  await page.context().route('**/api/**',route=>route.fulfill({json:{}}));
  await page.goto('http://127.0.0.1:3000/tests/fixtures/route-offline-map.html');
  await page.waitForFunction(()=>document.querySelector<HTMLElement>('[data-map-engine="maplibre-standalone"]')?.dataset.mapIdle==='true',null,{timeout:60000});
  const button=page.getByRole('button',{name:'Salvar mapa da rota'});
  await button.waitFor({timeout:15000});
  tileRequests=0;maxParallel=0;
  await button.click();
  await page.getByRole('status').filter({hasText:'Salvo neste aparelho'}).waitFor({timeout:60000});
  assert.ok(tileRequests>10,`downloaded ${tileRequests} tiles`);
  assert.ok(maxParallel<=4,`at most 4 parallel requests (saw ${maxParallel})`);
  if(out)await page.screenshot({path:`${out}/1-salvo.png`});

  const route:[number,number][]=await page.evaluate(()=>(window as any).__offlineRoute);
  const showAt=async(p:Page,[lat,lon]:[number,number],name?:string)=>{
    await p.evaluate(([lat,lon])=>{(window as any).__offlineMap.jumpTo({center:[lon,lat],zoom:16,bearing:0,pitch:0});},[lat,lon]);
    await p.waitForTimeout(400);
    await p.waitForFunction(()=>(window as any).__offlineMap.areTilesLoaded(),null,{timeout:15000}).catch(()=>{});
    await p.waitForTimeout(700);
    if(out&&name)await p.screenshot({path:`${out}/${name}.png`});
    // Sample the map above the panel: water blue (navigation palette) means the saved layer drew.
    const shot=await p.screenshot({clip:{x:20,y:60,width:350,height:200}});
    return shot;
  };
  const drawnShare=async(shot:Buffer)=>{
    const sharp=(await import('sharp')).default;
    const {data,info}=await sharp(shot).raw().toBuffer({resolveWithObject:true});
    let red=0;for(let i=0;i<data.length;i+=info.channels)if(Math.abs(data[i]-0xb8)<20&&Math.abs(data[i+1]-0xe2)<20&&Math.abs(data[i+2]-0xf4)<20)red++;
    return red/(info.width*info.height);
  };

  await context.setOffline(true);
  const end=route.at(-1)!;
  assert.ok(await drawnShare(await showAt(page,end,'2-offline-fim-da-rota'))>0.5,'saved area draws offline at the end of the route');
  const outside:[number,number]=[end[0]+0.2,end[1]+0.2];
  assert.ok(await drawnShare(await showAt(page,outside,'3-offline-fora-da-rota'))<0.05,'unsaved area stays blank offline');
  await context.setOffline(false);

  // Weak signal: the phone says online but requests time out.
  network='flaky';
  const middle=route[Math.floor(route.length*0.66)];
  assert.ok(await drawnShare(await showAt(page,middle))>0.5,'saved area draws with a weak signal');

  // A fresh start without internet still opens the saved map.
  const fresh=await context.newPage();
  await fresh.addInitScript({content:'window.__name = value => value;'});
  await fresh.goto('http://127.0.0.1:3000/tests/fixtures/route-offline-map.html');
  await fresh.waitForFunction(()=>Boolean((window as any).__offlineMap),null,{timeout:60000});
  assert.ok(await drawnShare(await showAt(fresh,route[10],'4-reaberto-sem-sinal'))>0.5,'reopened app draws the saved map without signal');
  assert.deepEqual(errors,[]);
  console.log(`PASS: mapa da rota salvo (${tileRequests} tiles, até ${maxParallel} em paralelo) aparece sem internet e com sinal fraco; fora da rota fica em branco.`);
}finally{await browser?.close();await vite.close();}
