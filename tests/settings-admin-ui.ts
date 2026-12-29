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
  const openSettings=async(user:object|null,options:{meDelayMs?:number;cached?:object;onHome?:(page:import('playwright').Page)=>Promise<void>;beforeSettings?:(page:import('playwright').Page)=>Promise<void>}={})=>{
    const page=await browser!.newPage({viewport:{width:390,height:844}});
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(`Object.defineProperty(navigator,'geolocation',{value:{
      getCurrentPosition(ok){ok({coords:{latitude:-23.55,longitude:-46.63,accuracy:8}});},
      watchPosition(){return 1;},clearWatch(){}}});`);
    await page.route(/^https:\/\//,route=>route.abort());
    await page.route('**/api/**',route=>route.fulfill({json:{available:false,places:[],stations:[],items:[]}}));
    await page.route('**/api/auth/me',async route=>{
      if(options.meDelayMs)await new Promise(resolve=>setTimeout(resolve,options.meDelayMs));
      await route.fulfill({json:{user}}).catch(()=>{});
    });
    if(options.cached)await page.addInitScript(cached=>{
      if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');
        localStorage.setItem('rdv_auth_cache_v1',JSON.stringify({user:cached,until:Date.now()+86400000}));}
    },options.cached);
    await page.goto('http://127.0.0.1:3000/');
    await options.onHome?.(page);
    await page.getByRole('button',{name:'Aba Perfil'}).click();
    await options.beforeSettings?.(page);
    await page.getByRole('region',{name:'Perfil e garagem'}).getByRole('button',{name:'Configurações'}).click();
    await page.getByRole('region',{name:'Configurações do RUAVO'}).waitFor();
    return {page,errors};
  };

  {
    // Admins also get the "Ponto" shortcut on the Início map.
    const {page,errors}=await openSettings({id:'a1',displayName:'Admin',role:'admin'},{onHome:async page=>{
      const mapButton=page.getByRole('button',{name:'Adicionar ponto'});
      await mapButton.waitFor({timeout:10000});
      await page.screenshot({path:'test-results/home-admin-ponto.png'});
      await mapButton.click();
      const sheet=page.getByRole('dialog',{name:'Adicionar ponto'});
      await sheet.waitFor();
      await sheet.getByRole('button',{name:'Fechar',exact:true}).click();
      await sheet.waitFor({state:'detached'});
    }});
    const card=page.getByRole('region',{name:'Administrador'});
    await page.screenshot({path:'test-results/settings-admin.png'});
    await card.getByRole('button',{name:'Cadastrar estabelecimento'}).click();
    await page.getByRole('dialog',{name:'Adicionar ponto'}).waitFor();
    await page.screenshot({path:'test-results/settings-admin-add-place.png'});
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // A Google session of an admin account is a regular traveler in Configurações: no admin card or text.
    const {page,errors}=await openSettings({id:'a1',displayName:'Admin',role:'user',adminPasswordRequired:true});
    assert.equal(await page.getByRole('region',{name:'Administrador'}).count(),0);
    assert.equal(await page.getByText(/administrador/i).count(),0,'no admin wording for Google sessions');
    assert.equal(await page.getByRole('region',{name:'Perfil e garagem'}).count(),0);
    await page.screenshot({path:'test-results/settings-admin-google.png'});
    // The admin password sign-in stays reachable through a discreet link on the login dialog.
    await page.evaluate(()=>localStorage.removeItem('rdv_auth_cache_v1'));
    await page.getByRole('button',{name:/^Minha conta/}).click();
    await page.getByRole('region',{name:'Configurações da conta'}).getByRole('button',{name:'Sair da conta'}).click();
    await page.getByRole('region',{name:'Configurações da conta'}).getByRole('button',{name:'Entrar / Criar conta'}).click();
    const login=page.getByRole('dialog',{name:'Conta do viajante'});
    await login.getByRole('button',{name:'Acesso da equipe'}).click();
    await login.getByRole('heading',{name:'Entrar como administrador'}).waitFor();
    assert.equal(await login.getByText('Ainda não tenho conta').count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    const {page}=await openSettings({id:'u1',displayName:'Viajante',role:'user'},{onHome:async page=>{
      await page.getByRole('button',{name:'Aba Perfil'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Adicionar ponto'}).count(),0,'regular travelers never see the map shortcut');
    }});
    assert.equal(await page.getByRole('region',{name:'Administrador'}).count(),0,'regular travelers never see the admin card');
    await page.close();
  }
  {
    // Admins see a shortcut on the profile screen, and the card shows at once from the
    // remembered session even while /auth/me is still slow.
    const admin={id:'a1',displayName:'Admin',role:'admin'};
    const {page,errors}=await openSettings(admin,{meDelayMs:20000,cached:admin,
      onHome:async page=>{await page.getByRole('button',{name:'Adicionar ponto'}).waitFor({timeout:5000});},beforeSettings:async page=>{
      await page.getByRole('region',{name:'Perfil e garagem'}).getByRole('button',{name:/Cadastrar estabelecimento/}).waitFor({timeout:5000});
    }});
    await page.getByRole('region',{name:'Administrador'}).getByRole('button',{name:'Cadastrar estabelecimento'}).waitFor({timeout:5000});
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // "Sair da conta" signs out at once even when the server takes long to answer.
    const traveler={id:'u1',displayName:'Viajante',role:'user'};
    const {page,errors}=await openSettings(traveler);
    let logoutCalls=0;
    await page.route('**/api/auth/logout',async route=>{logoutCalls++;await new Promise(resolve=>setTimeout(resolve,15000));await route.fulfill({json:{ok:true}}).catch(()=>{});});
    await page.getByRole('button',{name:/^Minha conta/}).click();
    const account=page.getByRole('region',{name:'Configurações da conta'});
    await account.getByText('Conectado: Viajante').waitFor();
    const started=Date.now();
    await account.getByRole('button',{name:'Sair da conta'}).click();
    await account.getByRole('status').getByText('Você saiu da conta.').waitFor({timeout:2000});
    await account.getByRole('button',{name:'Entrar / Criar conta'}).waitFor({timeout:2000});
    assert.ok(Date.now()-started<2000,'logout must not wait for the server');
    assert.equal(logoutCalls,1,'the server logout still runs in the background');
    assert.equal(await page.evaluate(()=>localStorage.getItem('rdv_auth_cache_v1')),null);
    // A /auth/me answer that comes back while the logout is pending must not sign the user back in.
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(500);
    assert.equal(await account.getByText('Conectado: Viajante').count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // "Sair da conta" lives in the three-dots menu, not in the profile editing screen.
    const traveler={id:'u1',displayName:'Viajante',role:'user'};
    const {page,errors}=await openSettings(traveler,{beforeSettings:async page=>{
      const profileHome=page.getByRole('region',{name:'Perfil e garagem'});
      await profileHome.getByRole('button',{name:/editar/i}).first().click();
      await page.getByText('Conectado: Viajante').waitFor();
      assert.equal(await page.locator('.rdv-profile-details').getByRole('button',{name:/^Sair/}).count(),0,'no sign-out while editing the profile');
      await page.screenshot({path:'test-results/profile-edit-no-logout.png'});
      await page.getByRole('button',{name:'Voltar ao perfil'}).click();
      await page.getByRole('button',{name:'Abrir menu'}).click();
      const menu=page.getByRole('dialog',{name:'Menu do RUAVO'});
      const signOut=menu.getByRole('button',{name:'Sair da conta'});
      await signOut.waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({path:'test-results/menu-logout.png'});
      await page.evaluate(()=>{document.documentElement.dataset.roleTheme='dark';});
      await page.screenshot({path:'test-results/menu-logout-dark.png'});
      await page.evaluate(()=>{delete document.documentElement.dataset.roleTheme;});
      await signOut.click();
      await menu.getByRole('status').getByText('Você saiu da conta.').waitFor({timeout:2000});
      await menu.getByText('Entrar ou criar conta').waitFor({timeout:2000});
      assert.equal(await signOut.count(),0,'signed-out travelers have nothing to sign out of');
      assert.equal(await page.evaluate(()=>localStorage.getItem('rdv_auth_cache_v1')),null);
      await menu.getByRole('button',{name:'Fechar menu'}).click();
    }});
    assert.deepEqual(errors,[]);
    await page.close();
  }
  {
    // Voz e som: RUAVO's own recorded voice (Dora) is the default and plays the bundled clip.
    const {page,errors}=await openSettings({id:'u1',displayName:'Viajante',role:'user'});
    const clips:string[]=[];
    page.on('request',request=>{if(request.url().includes('/voices/'))clips.push(new URL(request.url()).pathname);});
    await page.getByRole('button',{name:/^Voz e som/}).click();
    const voz=page.getByRole('region',{name:'Voz e som'});
    const select=voz.getByLabel('Voz',{exact:true});
    assert.equal(await select.inputValue(),'ruavo:dora');
    await voz.getByText('Voz gravada do RUAVO. No app Android funciona sem internet.').waitFor();
    await voz.getByRole('switch',{name:'Falar nome da rua'}).or(voz.getByRole('checkbox',{name:'Falar nome da rua'})).first().waitFor();
    await page.screenshot({path:'test-results/settings-voz-ruavo.png'});
    await page.evaluate(()=>{const w=window as unknown as {phoneSpoken:string[]};w.phoneSpoken=[];
      window.speechSynthesis.speak=(utterance:SpeechSynthesisUtterance)=>{w.phoneSpoken.push(utterance.text);};});
    await voz.getByRole('button',{name:'Ouvir exemplo'}).click();
    for(let i=0;i<50&&!clips.length;i++)await page.waitForTimeout(100);
    assert.ok(clips.includes('/voices/dora/exemplo.mp3'),clips.join(','));
    await page.waitForTimeout(4500);
    assert.deepEqual(await page.evaluate(()=>(window as unknown as {phoneSpoken:string[]}).phoneSpoken),[],'the clip played, no phone TTS fallback');
    // The male RUAVO voice plays its own folder.
    assert.deepEqual(await select.locator('optgroup[label="Vozes RUAVO"] option').allTextContents(),['Dora (feminina)','Alex (masculina)']);
    await select.selectOption('ruavo:alex');
    await voz.getByRole('button',{name:'Ouvir exemplo'}).click();
    for(let i=0;i<50&&!clips.includes('/voices/alex/exemplo.mp3');i++)await page.waitForTimeout(100);
    assert.ok(clips.includes('/voices/alex/exemplo.mp3'),clips.join(','));
    await page.waitForTimeout(4500);
    assert.deepEqual(await page.evaluate(()=>(window as unknown as {phoneSpoken:string[]}).phoneSpoken),[],'Alex clip played');
    await page.screenshot({path:'test-results/settings-voz-alex.png'});
    await select.selectOption('device');
    assert.equal(await voz.getByText('Falar nome da rua').count(),0,'street toggle only applies to RUAVO voices');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('role:driving-preferences:v1')||'{}').voiceURI),'device');
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('settings admin UI ok');
}finally{await browser?.close();await vite.close();}
