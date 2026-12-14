// Comboio de ponta a ponta no app real com dois membros (Diego organiza, Ana entra pelo código).
// THEME=dark repete tudo no modo escuro. OUT muda a pasta das capturas.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { createServer } from 'vite';
import { openDatabase } from '../server/db';
import { createApi } from '../server/app';
import { emptyTravelerSnapshot } from '../src/services/storageService';
import { createRoadDraft } from '../src/services/touristCircuit';
import type { Vehicle } from '../src/types';
const THEME=process.env.THEME||'light';
const out=(process.env.OUT||'test-results/convoy-e2e')+'/'+THEME;fs.mkdirSync(out,{recursive:true});
const car:Vehicle={id:'car',type:'car',brand:'Teste',model:'Carro',nickname:'Carro do Diego',year:2026,fuelType:'gasolina',tankCapacityLiters:50,maxPassengers:5,odometerKm:0,consumption:{referenceUrban:10,referenceHighway:13,referenceAverage:11,userConfigured:11,source:'teste',sourceDate:'2026'}};
const bike:Vehicle={...car,id:'bike',type:'motorcycle',model:'Moto',nickname:'Moto da Ana'};
const path:[number,number][]=[[0,0],[0,0.01],[0.01,0.01]];
const trip={...createRoadDraft({originName:'Praça Central',originCoords:path[0],destinationName:'Mirante da Serra',destinationCoords:path[2],vehicle:car,circular:false,limits:{mode:'destination'}}),routePath:path,routingSource:'OSRM' as const,distanceKm:2.2,durationMinutes:15,drivingMinutes:15};
const db=openDatabase(':memory:');
const server=createApi({db,mapFetch:async()=>new Response('{"elements":[]}'),weatherFetch:async()=>new Response('{}',{status:503})}).listen(3001,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true},logLevel:'error'});await vite.listen();
const executablePath=process.env.PLAYWRIGHT_EXECUTABLE_PATH;
const browser=await chromium.launch({headless:true,executablePath,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const tile=await sharp({create:{width:256,height:256,channels:3,background:THEME==='dark'?'#1d2733':'#eaf0ef'}}).png().toBuffer();
const gps=[{latitude:0,longitude:0.002,accuracy:3},{latitude:0,longitude:0.0034,accuracy:3}];
const contexts=await Promise.all(gps.map(g=>browser.newContext({viewport:{width:390,height:844},hasTouch:true,permissions:['geolocation','clipboard-read','clipboard-write'],geolocation:g})));
const errors:string[]=[];const findings:string[]=[];
const pages:Page[]=[];
for(const c of contexts){
  if(THEME==='dark')await c.addInitScript(()=>localStorage.setItem('role:map-appearance:v1','dark'));
  const p=await c.newPage();p.setDefaultTimeout(20000);
  p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource|net::ERR/.test(m.text()))errors.push('console: '+m.text());});
  await p.route(/^https:\/\//,route=>route.request().resourceType()==='image'?route.fulfill({contentType:'image/png',body:tile}):route.abort());
  await p.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':THEME==='dark'?'#1d2733':'#eaf0ef'}}]}}));
  pages.push(p);
}
const [owner,rider]=pages;
const refresh=()=>Promise.all(contexts.map((c,i)=>c.setGeolocation(gps[i])));
const timer=setInterval(()=>void refresh().catch(()=>{}),2000);
const register=async(email:string,name:string)=>{const r=await fetch('http://127.0.0.1:3001/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,displayName:name,password:'test-password-long'})});assert.equal(r.status,201);return {user:(await r.json() as any).user,cookie:r.headers.get('set-cookie')!.split(';')[0]};};
const login=async(c:BrowserContext,cookie:string)=>{const i=cookie.indexOf('=');await c.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),domain:'127.0.0.1',path:'/api',httpOnly:true,sameSite:'Lax'}]);};
const save=async(a:any,v:Vehicle,trips:any[])=>{const state={...emptyTravelerSnapshot(a.user.id,a.user.displayName),vehicles:[v],trips,selectedVehicleId:v.id};const r=await fetch('http://127.0.0.1:3001/api/me/state',{method:'PUT',headers:{'Content-Type':'application/json',Cookie:a.cookie},body:JSON.stringify({state,revision:0})});assert.equal(r.status,200);};
const shot=async(p:Page,name:string)=>{await p.waitForTimeout(500);await p.screenshot({path:`${out}/${name}.png`});};
const step=async(name:string,fn:()=>Promise<void>)=>{try{await fn();console.log('OK  ',name);}catch(e){console.log('FAIL',name,'->',(e as Error).message.split('\n')[0]);findings.push(`${name}: ${(e as Error).message.split('\n')[0]}`);await shot(owner,'erro-dono-'+name.replace(/\W+/g,'-')).catch(()=>{});await shot(rider,'erro-ana-'+name.replace(/\W+/g,'-')).catch(()=>{});throw e;}};
let code='',convoyId='';
try{
  const diego=await register('diego-e2e@test.example','Diego'),ana=await register('ana-e2e@test.example','Ana');
  await save(diego,car,[trip]);await save(ana,bike,[]);
  await login(contexts[0],diego.cookie);await login(contexts[1],ana.cookie);
  for(const p of pages)await p.goto('http://127.0.0.1:3000');
  await step('Diego cria o comboio pelo Início',async()=>{
    await owner.getByRole('button',{name:'Comboio',exact:true}).first().click();
    const action=owner.getByRole('dialog',{name:'Opções do comboio'});await action.waitFor();await shot(owner,'01-opcoes-do-comboio');
    await action.getByRole('button',{name:/Criar comboio/}).click();
    const create=owner.getByRole('dialog',{name:'Criar Comboio'});await create.waitFor();
    await create.getByText(/Praça Central → Mirante da Serra/).first().waitFor({state:'attached'});
    await shot(owner,'02-criar-comboio');
    await create.getByRole('button',{name:/Criar Comboio/}).click();
    await owner.getByText(/Comboio conectado · atualizações automáticas/).waitFor();
    const row=db.prepare('SELECT id,code FROM convoys').get() as any;code=row.code;convoyId=row.id;
    await owner.getByText(code).first().waitFor();
    await shot(owner,'03-comboio-criado');
  });
  await step('Ana entra pelo código',async()=>{
    await rider.getByRole('button',{name:'Comboio',exact:true}).first().click();
    await rider.getByRole('dialog',{name:'Opções do comboio'}).getByRole('button',{name:/Entrar no comboio/}).click();
    const join=rider.getByRole('dialog',{name:'Entrar no comboio'});await join.getByLabel('Código do comboio',{exact:true}).fill(code.toLowerCase());
    await shot(rider,'04-entrar-com-codigo');
    await join.getByRole('button',{name:'Entrar',exact:true}).click();
    await rider.getByText(/Comboio conectado · atualizações automáticas/).waitFor();
    await rider.getByText('Mirante da Serra').first().waitFor({timeout:3000}).catch(()=>findings.push('Ana não vê o nome do destino (Mirante da Serra) na tela do comboio'));
    assert.equal(await rider.getByRole('button',{name:'Adicionar Ponto',exact:true}).count(),0);
    assert.equal(await rider.getByRole('button',{name:'Encerrar Comboio',exact:true}).count(),0);
    await shot(rider,'05-ana-no-comboio');
  });
  await step('Os dois compartilham localização e se veem no mapa',async()=>{
    await owner.getByRole('button',{name:'Compartilhar Localização',exact:true}).click();
    await rider.getByRole('button',{name:'Compartilhar Localização',exact:true}).click();
    for(const p of pages)await p.getByRole('button',{name:'Localização ativa',exact:true}).waitFor();
    for(const p of pages)await p.waitForFunction(()=>document.querySelectorAll('.convoy-participant-marker').length===2,null,{timeout:20000});
    const vw=owner.viewportSize()!.width;
    for(const name of ['Encerrar Comboio','Convidar para o comboio']){const b=await owner.getByRole('button',{name,exact:true}).boundingBox();if(!b||b.x+b.width>vw+1)findings.push(`Botão "${name}" sai da tela no celular`);}
    assert.equal(await owner.getByRole('button',{name:'Sair do comboio'}).count(),0,'organizador ativo não vê Sair');
    const a=await owner.getByRole('button',{name:'Avisar o comboio'}).boundingBox(),st=await owner.getByText('Ruas (Rolê)').first().boundingBox();
    if(a&&st&&!(a.x>st.x+st.width||a.x+a.width<st.x||a.y>st.y+st.height||a.y+a.height<st.y))findings.push('Botão (!) cobre o botão de estilo do mapa');
    await owner.getByText(/^às \d\d:\d\d$/).first().waitFor({state:'attached'});
    await shot(owner,'06-diego-ve-ana-no-mapa');await shot(rider,'07-ana-ve-diego-no-mapa');
  });
  await step('Ana anda e o Diego vê a posição mudar',async()=>{
    const before=await owner.locator('.convoy-participant-marker[title="Ana"]').getAttribute('style');
    gps[1]={latitude:0.004,longitude:0.01,accuracy:3};await refresh();
    await owner.waitForFunction(b=>document.querySelector('.convoy-participant-marker[title="Ana"]')?.getAttribute('style')!==b,before,{timeout:20000});
  });
  await step('Diego adiciona uma parada (ponto de encontro) e a Ana vê',async()=>{
    await owner.getByRole('button',{name:'Adicionar Ponto',exact:true}).click();
    await owner.getByPlaceholder('Ex: Ponto de Encontro da Galera / Posto Graal').fill('Posto da Serra');
    await owner.locator('[data-map-engine="maplibre-standalone"], .leaflet-container').first().click({position:{x:300,y:120}});
    await owner.getByText(/Ponto escolhido:/).waitFor({timeout:8000});
    await shot(owner,'08-nova-parada');
    await owner.getByRole('button',{name:/Salvar|Adicionar ponto|Confirmar/i}).filter({hasNotText:'Adicionar Ponto'}).last().click();
    await rider.getByText('Posto da Serra').first().waitFor({timeout:15000});
    await rider.getByText('Posto da Serra').first().scrollIntoViewIfNeeded();
    await shot(rider,'09-ana-ve-parada');
    await rider.getByRole('button',{name:'Cheguei',exact:true}).last().click();
    await owner.getByText('1 no local',{exact:true}).last().waitFor({timeout:15000});
  });
  await step('Ana avisa "Abastecendo" e o Diego recebe',async()=>{
    await rider.getByRole('button',{name:'Avisar o comboio'}).click();
    const menu=rider.getByRole('menu',{name:'Avisar o comboio'});await menu.getByRole('menuitemradio',{name:'Abastecendo'}).waitFor();
    await shot(rider,'10-opcoes-de-alerta');
    await menu.getByRole('menuitemradio',{name:'Abastecendo'}).click();
    await rider.getByRole('button',{name:'Meu alerta no comboio: Abastecendo'}).waitFor();
    await owner.getByRole('alert').filter({hasText:'Ana'}).filter({hasText:'abastecendo'}).waitFor({timeout:20000});
    await owner.locator('.convoy-participant-marker[data-convoy-alert="fuel"] .rdv-convoy-alert-badge').waitFor({timeout:20000});
    await shot(owner,'11-diego-ve-alerta');
  });
  await step('Ana remove o alerta e some para o Diego',async()=>{
    await rider.getByRole('button',{name:'Meu alerta no comboio: Abastecendo'}).click();
    await rider.getByRole('menuitem',{name:'Remover meu alerta'}).click();
    await owner.locator('.convoy-participant-marker[title="Ana"]:not([data-convoy-alert])').waitFor({timeout:20000});
    await shot(owner,'12-alerta-removido');
  });
  await step('Diego avisa pausa e a Ana recebe',async()=>{
    await owner.getByRole('button',{name:'Avisar o comboio'}).click();
    await owner.getByRole('menu',{name:'Avisar o comboio'}).getByRole('menuitemradio',{name:'Fazendo uma pausa'}).click();
    await rider.getByRole('alert').filter({hasText:'Diego'}).filter({hasText:/pausa/}).waitFor({timeout:20000});
    await shot(rider,'13-ana-ve-pausa');
  });
  await step('Ana sai do comboio',async()=>{
    await rider.getByRole('button',{name:'Sair do comboio'}).click();
    await shot(rider,'14-confirmar-saida');
    await rider.getByRole('button',{name:'Sim, Sair',exact:true}).click();
    await rider.getByRole('button',{name:'Comboio',exact:true}).first().waitFor();
    await owner.waitForFunction(()=>document.querySelectorAll('.convoy-participant-marker').length===1,null,{timeout:20000});
    const m=db.prepare('SELECT COUNT(*) n FROM convoy_members WHERE convoy_id=?').get(convoyId) as any;assert.equal(m.n,1);
    await shot(rider,'15-ana-fora');
  });
  await step('Ana entra de novo e Diego encerra',async()=>{
    await rider.getByRole('button',{name:'Comboio',exact:true}).first().click();
    await rider.getByRole('dialog',{name:'Opções do comboio'}).getByRole('button',{name:/Entrar no comboio/}).click();
    const join=rider.getByRole('dialog',{name:'Entrar no comboio'});await join.getByLabel('Código do comboio',{exact:true}).fill(code);
    await join.getByRole('button',{name:'Entrar',exact:true}).click();await rider.getByText(/Comboio conectado/).waitFor();
    await owner.getByRole('button',{name:'Encerrar Comboio',exact:true}).click();
    await shot(owner,'16-confirmar-encerrar');
    await owner.getByRole('button',{name:'Sim, Encerrar',exact:true}).click();
    await rider.waitForFunction(()=>document.body.innerText.includes('Este comboio foi encerrado')||!document.querySelector('[aria-label="Voltar ao menu e manter comboio ativo"]'),null,{timeout:25000});
    await shot(rider,'17-ana-apos-encerrar');await shot(owner,'18-diego-apos-encerrar');
    const row=db.prepare('SELECT status FROM convoys WHERE id=?').get(convoyId) as any;assert.equal(row.status,'completed');
    const leftover=db.prepare('SELECT COUNT(*) n FROM convoy_members WHERE convoy_id=? AND (lat IS NOT NULL OR sharing=1 OR alert IS NOT NULL)').get(convoyId) as any;assert.equal(leftover.n,0);
  });
  if(THEME==='dark'){
    const bright=await owner.evaluate(()=>{const bad:string[]=[];for(const el of document.querySelectorAll<HTMLElement>('body *')){const r=el.getBoundingClientRect();if(r.width<120||r.height<30)continue;const bg=getComputedStyle(el).backgroundColor;const m=bg.match(/\d+(\.\d+)?/g);if(!m)continue;const [r_,g,b,a='1']=m.map(Number) as any;if(+a>0.6&&r_>225&&g>225&&b>225)bad.push(el.tagName+'.'+String(el.className).slice(0,60));}return bad.slice(0,10);});
    if(bright.length)findings.push('Modo escuro: blocos claros na tela final do Diego: '+bright.join(' | '));
  }
}finally{
  clearInterval(timer);
  await browser.close();await vite.close();server.close();
}
assert.deepEqual([...new Set(errors)],[],'erros na página');
assert.deepEqual(findings,[],'achados no comboio');
console.log(`convoy e2e UI ok (${THEME})`);
