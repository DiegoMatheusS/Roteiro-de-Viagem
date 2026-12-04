import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright';
import {createServer} from 'vite';

// The admin "Cadastrar estabelecimento" entry lives in Configurações (Android app / dev build only).
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});
await vite.listen();
let browser:Browser|undefined;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const openSettings=async(user:object|null)=>{
    const page=await browser!.newPage({viewport:{width:390,height:844}});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(`Object.defineProperty(navigator,'geolocation',{value:{
      getCurrentPosition(ok){ok({coords:{latitude:-23.55,longitude:-46.63,accuracy:8}});},
      watchPosition(){return 1;},clearWatch(){}}});`);
    await page.route(/^https:\/\//,route=>route.abort());
    await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[]}}));
    await page.route('**/api/auth/me',route=>route.fulfill({json:{user}}));
    await page.goto('http://127.0.0.1:3000/');
    await page.getByRole('button',{name:'Aba Perfil'}).click();
    await page.getByRole('region',{name:'Perfil e garagem'}).getByRole('button',{name:'Configurações'}).click();
    await page.getByRole('navigation',{name:'Categorias de configurações'}).waitFor();
    return {page,errors};
  };

  {
    const {page,errors}=await openSettings({id:'a1',displayName:'Admin',role:'admin'});
    const card=page.getByRole('region',{name:'Administrador'});
    await card.getByRole('button',{name:'Cadastrar estabelecimento'}).click();
    await page.getByRole('dialog',{name:'Adicionar ponto'}).waitFor();
    await page.screenshot({path:'test-results/settings-admin-add-place.png'});
    assert.equal(await page.getByRole('button',{name:'Adicionar ponto'}).count(),0,'no floating map button any more');
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    const {page,errors}=await openSettings({id:'a1',displayName:'Admin',role:'user',adminPasswordRequired:true});
    const card=page.getByRole('region',{name:'Administrador'});
    await card.getByText('Você entrou com Google').waitFor();
    await page.screenshot({path:'test-results/settings-admin-google.png'});
    await card.getByRole('button',{name:'Entrar como administrador'}).click();
    const login=page.getByRole('dialog',{name:'Conta do viajante'});
    await login.getByRole('heading',{name:'Entrar como administrador'}).waitFor();
    assert.equal(await login.getByText('Ainda não tenho conta').count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    const {page}=await openSettings({id:'u1',displayName:'Viajante',role:'user'});
    assert.equal(await page.getByRole('region',{name:'Administrador'}).count(),0,'regular travelers never see the admin card');
    await page.close();
  }
  console.log('settings admin UI ok');
}finally{await browser?.close();await vite.close();}
