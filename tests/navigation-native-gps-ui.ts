import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';

// Simula o APK: serviço nativo de viagem (TravelNative) só com GPS de satélite
// e o plugin Geolocation (fused) que o Início/Explorar usam. Dentro de casa o
// serviço fica sem fix; a navegação não pode cair em "GPS indisponível".
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser:import('playwright').Browser|undefined;
const withTimeout=<T>(promise:Promise<T>,ms=15_000)=>Promise.race([promise,
  new Promise<never>((_,reject)=>setTimeout(()=>reject(Error(`timeout ${ms} ms`)),ms))]);
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const open=async(startError='')=>{
    const page=await browser!.newPage({viewport:{width:420,height:850}});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(startError=>{
      const w=window as any;
      w.__native={position:null,running:false,starts:0,watch:null};
      w.androidBridge={};
      w.Capacitor={
        PluginHeaders:[
          {name:'TravelNative',methods:['startTracking','stopTracking','state'].map(name=>({name,rtype:'promise'}))},
          {name:'Geolocation',methods:[{name:'watchPosition',rtype:'callback'},{name:'clearWatch',rtype:'promise'},
            {name:'getCurrentPosition',rtype:'promise'}]},
        ],
        async nativePromise(plugin:string,method:string,options:any){
          const n=w.__native;
          if(plugin==='TravelNative'&&method==='startTracking'){
            n.starts++;if(startError)throw Error(startError);
            n.running=true;n.tripId=options.tripId;return;
          }
          if(plugin==='TravelNative'&&method==='stopTracking'){n.running=false;return;}
          if(plugin==='TravelNative'&&method==='state')
            return {tripId:n.running?n.tripId:'',running:n.running,distanceKm:0,...(n.position?{position:n.position}:{})};
          if(plugin==='Geolocation'&&method==='clearWatch'){n.watch=null;return;}
          throw Error(`${plugin}.${method} não simulado`);
        },
        nativeCallback(plugin:string,method:string,_options:any,callback:Function){
          if(plugin==='Geolocation'&&method==='watchPosition'){w.__native.watch=callback;return 'watch-1';}
          throw Error(`${plugin}.${method} não simulado`);
        },
      };
    },startError as string);
    await page.route(/^https:\/\//,route=>route.abort());
    await page.goto('http://127.0.0.1:3000/tests/fixtures/navigation-gps-state.html');
    return {page,errors};
  };
  const status=(page:import('playwright').Page)=>page.getByTestId('gps-status').textContent();

  {
    const {page,errors}=await open();
    await withTimeout(page.waitForFunction(()=>(window as any).__native.starts===1&&typeof (window as any).__native.watch==='function'));
    // Serviço rodando, sem satélite, e um timeout do Geolocation: ainda é espera.
    await page.evaluate(()=>(window as any).__native.watch(null,{message:'Timeout',code:'OS-PLUG-GLOC-0010'}));
    await page.waitForTimeout(3_500);
    assert.equal(await status(page),'loading','sem satélite e com timeout a navegação continua aguardando, sem erro');
    assert.equal(await page.getByTestId('gps-error').textContent(),'');
    // A localização do Início (Wi-Fi/fused, 25 m) guia a navegação.
    await page.evaluate(()=>(window as any).__native.watch({coords:{latitude:-23.55,longitude:-46.63,accuracy:25,speed:null,heading:null},timestamp:Date.now()}));
    await withTimeout(page.waitForFunction(()=>document.querySelector('[data-testid="gps-status"]')?.textContent==='ready'));
    await withTimeout(page.waitForFunction(()=>document.querySelector('.user-live-marker')?.getAttribute('data-gps-state')==='live'));
    // Quando o satélite responde no serviço nativo, ele assume.
    await page.evaluate(()=>{(window as any).__native.position={coords:[-23.551,-46.631],accuracyMeters:5,speedMetersPerSecond:10,headingDegrees:90,timestamp:Date.now()};});
    await withTimeout(page.waitForFunction(()=>document.querySelector('[data-testid="speed"]')?.textContent==='36'));
    assert.equal(await status(page),'ready');
    assert.equal((await page.evaluate(()=>(window as any).__native.starts)),1,'nenhum reinício desnecessário do serviço');
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // Permissão negada é erro real e aparece de imediato, sem repetir o pedido sozinho.
    const {page,errors}=await open('Permita localização precisa para acompanhar a viagem.');
    await withTimeout(page.waitForFunction(()=>document.querySelector('[data-testid="gps-status"]')?.textContent==='error'));
    assert.match(await page.getByTestId('gps-error').textContent()??'',/Permita localização precisa/);
    await page.waitForTimeout(4_500);
    assert.equal(await page.evaluate(()=>(window as any).__native.starts),1,'permissão negada não reabre o pedido em loop');
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // Falha passageira ao iniciar o serviço: tenta de novo sozinho.
    const {page}=await open('Serviço ocupado');
    await withTimeout(page.waitForFunction(()=>(window as any).__native.starts>=2,undefined,{timeout:8_000}));
    await page.close();
  }
  console.log('PASS: navegação no Android usa a localização do Início quando o satélite não responde, timeout não vira "GPS indisponível", permissão negada aparece na hora e falha passageira repete sozinha.');
}finally{await browser?.close();await vite.close();}
