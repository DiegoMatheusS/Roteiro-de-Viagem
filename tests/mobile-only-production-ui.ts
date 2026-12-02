import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {preview} from 'vite';

// Validate the real production bundle, not the development-only browser path.
const server=await preview({preview:{host:'127.0.0.1',port:4173,strictPort:true}});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
  for(const mobile of [false,true]){
    const page=await browser.newPage(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{viewport:{width:1366,height:768}});
    const errors:string[]=[];const apiCalls:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://**',route=>route.abort());
    await page.route('**/api/**',route=>{
      const pathname=new URL(route.request().url()).pathname;apiCalls.push(pathname);
      return route.fulfill({status:404,json:{error:'Roteiro de teste indisponível'}});
    });
    await page.goto('http://127.0.0.1:4173/');
    await page.getByRole('heading',{name:'RUAVO é um aplicativo para celular'}).waitFor();
    assert.equal(await page.locator('.maplibregl-map,.leaflet-container').count(),0);
    assert.deepEqual(apiCalls,[],'public landing must not start a traveler account or map session');
    await page.goto('http://127.0.0.1:4173/admin');
    await page.getByText('Página não encontrada.',{exact:true}).waitFor();
    await page.goto('http://127.0.0.1:4173/#roteiro=fixture');
    await page.getByRole('heading',{name:'Roteiro compartilhado'}).waitFor();
    await page.getByRole('alert').filter({hasText:'Roteiro de teste indisponível'}).waitFor();
    assert.deepEqual(apiCalls,['/api/routes/share/fixture']);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('PASS: production web shows the app-only landing on desktop and mobile; shared links and admin isolation remain intact.');
}finally{
  await browser.close();
  await new Promise<void>((resolve,reject)=>server.httpServer.close(error=>error?reject(error):resolve()));
}
