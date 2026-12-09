import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import {chromium,type BrowserContext} from 'playwright';
import {createServer} from 'vite';
import {openDatabase} from '../server/db';
import {createApi} from '../server/app';

const out=process.env.CONVOY_ALERT_SHOTS||'test-results/convoy-alerts';
fs.mkdirSync(out,{recursive:true});
const db=openDatabase(':memory:');
const server=createApi({db,mapFetch:async()=>new Response('{"elements":[]}')}).listen(3001,'127.0.0.1');
await new Promise<void>(r=>server.once('listening',r));
const vite=await createServer({server:{host:'127.0.0.1',port:3000,strictPort:true}});await vite.listen();
const api=async(path:string,body:unknown,cookie:string,method='POST')=>{
  const r=await fetch('http://127.0.0.1:3001/api'+path,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  return {status:r.status,data:await r.json() as any,cookie:r.headers.get('set-cookie')?.split(';')[0]||''};
};
const register=async(email:string,displayName:string)=>{const r=await api('/auth/register',{email,displayName,password:'test-password-long'},'');assert.equal(r.status,201);return {id:r.data.user.id as string,cookie:r.cookie};};
const share=async(convoyId:string,cookie:string,coords:[number,number])=>{
  const on=await api(`/convoys/${convoyId}/location`,{enabled:true,deviceId:'device-'+cookie.slice(-6)},cookie,'PUT');assert.equal(on.status,200);
  const fix=await api(`/convoys/${convoyId}/location`,{enabled:true,coords,timestamp:new Date().toISOString(),accuracyMeters:5,locationToken:on.data.ownLocationToken},cookie,'PUT');
  assert.equal(fix.status,200);
};
const login=async(context:BrowserContext,cookie:string)=>{const i=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,i),value:cookie.slice(i+1),domain:'127.0.0.1',path:'/api',httpOnly:true,sameSite:'Lax'}]);};
const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH,
  args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const errors:string[]=[];
try{
  const owner=await register('alert-ui-owner@test.example','Diego Organizador'),rider=await register('alert-ui-rider@test.example','Ana Motociclista');
  const path:[number,number][]=[[0,0],[0,.01],[.01,.01]];
  const created=await api('/convoys',{trip:{id:'t1',title:'Rolê do comboio',originName:'Saída',destinationName:'Mirante',routePath:path},organizerUser:{id:owner.id,name:'Diego',vehicleType:'car'},meetingPoints:[]},owner.cookie);
  const convoyId=created.data.id;
  assert.equal((await api('/convoys/join',{code:created.data.code,vehicleType:'motorcycle'},rider.cookie)).status,200);
  const ownerPos:[number,number]=[0,.002],riderPos:[number,number]=[0,.0034];
  await share(convoyId,owner.cookie,ownerPos);await share(convoyId,rider.cookie,riderPos);
  const tile=await sharp({create:{width:256,height:256,channels:4,background:'#eaf0ef'}}).png().toBuffer();
  const open=async(account:{id:string;cookie:string},pos:[number,number])=>{
    const context=await browser.newContext({viewport:{width:400,height:820},hasTouch:true});await login(context,account.cookie);
    const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://**',route=>route.fulfill({contentType:'image/png',body:tile}));
    await page.route('https://tiles.openfreemap.org/**',route=>route.fulfill({json:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}}));
    await page.goto(`http://127.0.0.1:3000/tests/fixtures/convoy-alerts.html?convoy=${convoyId}&me=${account.id}&pos=${JSON.stringify(pos)}`);
    await page.getByRole('button',{name:'Avisar o comboio'}).waitFor();
    return page;
  };
  const ownerPage=await open(owner,ownerPos),riderPage=await open(rider,riderPos);
  await ownerPage.locator('.convoy-participant-marker[aria-label="Ana Motociclista"]').waitFor();
  await ownerPage.waitForTimeout(800);
  await ownerPage.screenshot({path:`${out}/1-antes-sem-alerta.png`});
  // Ana abre o botão (!) e vê as opções.
  await riderPage.getByRole('button',{name:'Avisar o comboio'}).click();
  const menu=riderPage.getByRole('menu',{name:'Avisar o comboio'});
  for(const label of ['Abastecendo','Fazendo uma pausa','Problema no veículo','Acidente'])await menu.getByRole('menuitemradio',{name:label}).waitFor();
  await riderPage.waitForTimeout(400);
  await riderPage.screenshot({path:`${out}/2-opcoes-de-alerta.png`});
  await menu.getByRole('menuitemradio',{name:'Abastecendo'}).click();
  await riderPage.getByRole('button',{name:'Meu alerta no comboio: Abastecendo'}).waitFor();
  await riderPage.waitForTimeout(300);
  await riderPage.screenshot({path:`${out}/3-meu-alerta-ativo.png`});
  // Diego recebe a notificação e vê a bomba de combustível pulsando sobre a Ana.
  await ownerPage.getByRole('alert').filter({hasText:'Ana'}).filter({hasText:'está abastecendo'}).waitFor();
  const badge=ownerPage.locator('.convoy-participant-marker[data-convoy-alert="fuel"] .rdv-convoy-alert-badge');
  await badge.waitFor();
  assert.equal(await badge.locator('.rdv-convoy-alert-ring').count(),2,'two expanding rings');
  const box=await badge.boundingBox(),marker=await ownerPage.locator('.convoy-participant-marker[data-convoy-alert="fuel"]').boundingBox();
  assert.ok(box&&marker&&box.y+box.height<=marker.y+2,'badge sits above the marker');
  await ownerPage.waitForTimeout(700);
  await ownerPage.screenshot({path:`${out}/4-outro-membro-ve-alerta.png`});
  await ownerPage.locator('.convoy-participant-marker[data-convoy-alert="fuel"]').screenshot({path:`${out}/5-icone-zoom.png`,omitBackground:false}).catch(()=>{});
  // Ana remove o alerta: some do mapa do Diego.
  await riderPage.getByRole('button',{name:'Meu alerta no comboio: Abastecendo'}).click();
  await riderPage.getByRole('menuitem',{name:'Remover meu alerta'}).click();
  await riderPage.getByRole('button',{name:'Avisar o comboio'}).waitFor();
  await ownerPage.locator('.convoy-participant-marker[aria-label="Ana Motociclista"]:not([data-convoy-alert])').waitFor();
  assert.equal(await ownerPage.locator('.rdv-convoy-alert-badge').count(),0);
  // Diego segue à frente e marca pausa; Ana é notificada.
  const token=(db.prepare('SELECT location_token FROM convoy_members WHERE convoy_id=? AND user_id=?').get(convoyId,owner.id) as any).location_token;
  assert.equal((await api(`/convoys/${convoyId}/location`,{enabled:true,coords:[0,.0047],timestamp:new Date().toISOString(),accuracyMeters:5,locationToken:token},owner.cookie,'PUT')).status,200);
  await riderPage.getByText('Alerta removido').waitFor({state:'detached'});
  await ownerPage.getByRole('button',{name:'Avisar o comboio'}).click();
  await ownerPage.getByRole('menuitemradio',{name:'Fazendo uma pausa'}).click();
  await riderPage.getByRole('alert').filter({hasText:'está fazendo uma pausa'}).waitFor();
  await riderPage.locator('.convoy-participant-marker[data-convoy-alert="pause"]').waitFor();
  await riderPage.waitForTimeout(700);
  await riderPage.screenshot({path:`${out}/6-pausa-notificada.png`});
  assert.deepEqual(errors,[]);
  console.log('convoy alerts UI ok');
}finally{
  await browser.close();await vite.close();server.close();
}
