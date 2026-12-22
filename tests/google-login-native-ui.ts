import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';

// Simula o APK: uma falha ao consultar /public-config não pode deixar o botão
// "Continuar com Google" desabilitado; tocar nele consulta de novo e entra.
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser:import('playwright').Browser|undefined;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage({viewport:{width:420,height:850}});
  page.setDefaultTimeout(15_000);
  await page.addInitScript(()=>{
    const w=window as any;
    w.__server={mode:'offline',signIns:[]};
    w.androidBridge={};
    w.Capacitor={
      PluginHeaders:[{name:'TravelNative',methods:['request','signInGoogle'].map(name=>({name,rtype:'promise'}))}],
      async nativePromise(_plugin:string,method:string,options:any){
        if(method==='signInGoogle'){w.__server.signIns.push(options.clientId);return {credential:'token-google'};}
        if(w.__server.mode==='offline')throw Error('Sem conexão');
        return {status:200,body:JSON.stringify({googleClientId:w.__server.mode==='ok'?'web.apps.googleusercontent.com':null})};
      },
    };
  });
  await page.route(/^https:\/\//,route=>route.abort());
  await page.goto('http://127.0.0.1:3000/tests/fixtures/google-login-native.html');
  const button=page.getByRole('button',{name:'Continuar com Google'});
  await button.click();
  await page.getByText('Sem conexão com o servidor. Toque de novo para tentar.').waitFor();
  assert.equal(await button.isEnabled(),true,'falha de rede não desabilita o botão');

  await page.evaluate(()=>{(window as any).__server.mode='unset';});
  await button.click();
  await page.getByText('O login com Google está indisponível no momento.').waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).__server.signIns),[],'sem Client ID o seletor do Google não abre');

  await page.evaluate(()=>{(window as any).__server.mode='ok';});
  await button.click();
  await page.waitForFunction(()=>(window as any).__result.credentials.length===1);
  assert.deepEqual(await page.evaluate(()=>(window as any).__server.signIns),['web.apps.googleusercontent.com']);
  assert.deepEqual(await page.evaluate(()=>(window as any).__result),{credentials:['token-google'],errors:[]});
  assert.equal(await page.getByRole('status').count(),0,'o aviso some depois que o login funciona');
  console.log('PASS: o botão Google no Android continua ativo após falha de rede e entra ao tocar de novo.');
}finally{await browser?.close();await vite.close();}
