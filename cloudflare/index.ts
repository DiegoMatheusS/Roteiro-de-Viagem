import type {DurableObjectNamespace,R2Bucket,ImagesBinding,Request as WorkerRequest} from '@cloudflare/workers-types';
import {httpServerHandler} from 'cloudflare:node';
import {DurableObject} from 'cloudflare:workers';
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';
import {createApi} from '../server/api';
import {initializeDatabase} from '../server/schema';
import {bootstrapInitialAdmin} from '../server/bootstrap-admin';
import {resetAdminTotp} from '../server/adminTotp';
import {createRadarSync,type RadarSourceStore} from '../server/radars';
import {createOfficialRadarSync} from '../server/officialRadars';
import {durableSqlite} from './sqlite';
import {edgeTrafficRedOnlyPng,sanitizeEdgePhoto,type PhotoImagesBinding} from './images';
import {restoreFromR2} from './restore';
import {seedCuratedDestinations} from '../server/curatedDestinations';
import {seedVacationRoutes} from '../server/vacationRoutes';
import {isAndroidChannel,parseAndroidUpdatePolicy} from '../src/services/androidUpdatePolicy';

interface Env{
  RUAVO_DATABASE:DurableObjectNamespace;
  RADAR_SOURCES:R2Bucket;
  IMAGES:ImagesBinding;
  WEB_PROXY_SECRET?:string;
  PUBLIC_APP_URL?:string;
  PUBLIC_ADMIN_URL?:string;
  PUBLIC_API_URL?:string;
  PARDAL_ENABLED?:string;
  OFFICIAL_RADARS_ENABLED?:string;
  TOMTOM_TRAFFIC_API_KEY?:string;
  RDV_BOOTSTRAP_ADMIN_EMAIL?:string;
  RDV_BOOTSTRAP_ADMIN_HASH?:string;
  RDV_ADMIN_2FA_RESET_EMAIL?:string;
  RESEND_API_KEY?:string;
  RDV_FEEDBACK_EMAIL_FROM?:string;
  RDV_FEEDBACK_EMAIL_TO?:string;
  RDV_PLACE_SUGGESTION_EMAIL_TO?:string;
  RUAVO_DATABASE_NAME?:string;
  RUAVO_RESTORE_OBJECT?:string;
  RUAVO_ANDROID_UPDATES?:string;
  RUAVO_BACKUP_SECRET?:string;
}
const defaultDatabase='ruavo-production';
const databaseId=(env:Env)=>env.RUAVO_DATABASE.idFromName(env.RUAVO_DATABASE_NAME||defaultDatabase);
type StartupComponent='database-storage'|'database-schema'|'database-admin'|'database-api';
type HealthComponent='proxy-secret'|'public-app-url'|'database-binding'|'durable-object'|StartupComponent|
  'database-restore'|'database-http'|'database-alarm';
class DatabaseStartupError extends Error{
  constructor(readonly component:StartupComponent,cause:unknown){
    super('Falha ao abrir a API do banco.',{cause});
  }
}
const healthCauses=[
  [/Configuração da conta administrativa inicial inválida/i,'admin-config'],
  [/conta selecionada está bloqueada ou excluída/i,'admin-account-inactive'],
  [/já recebeu outro arquivo de restauração/i,'restore-file-conflict'],
  [/Arquivo de restauração ausente/i,'restore-file-unavailable'],
  [/Migre o backup para o esquema atual/i,'legacy-alert-schema'],
  [/SQL is not (?:enabled|supported|available)|sqlite-backed Durable Objects/i,'sqlite-storage'],
  [/database or disk is full|(?:quota|storage limit).*(?:exceeded|reached)/i,'storage-limit'],
  [/no such (?:table|column|module)/i,'sqlite-missing-schema'],
  [/database disk image is malformed|database corruption/i,'sqlite-corrupt'],
  [/attempt to write a readonly database/i,'sqlite-readonly'],
  [/database is locked/i,'sqlite-locked'],
  [/not authorized|SQLITE_AUTH/i,'sqlite-unauthorized'],
  [/Durable Object class .*(?:not found|not exported|does not exist)|does not export a Durable Object class/i,'class-unavailable'],
  [/Durable Object .* (?:reset|restarted)/i,'actor-reset'],
  [/internal error/i,'runtime-internal'],
] as const;
function healthCause(error:object){
  if('overloaded' in error&&error.overloaded===true)return 'overloaded';
  if('message' in error&&typeof error.message==='string'){
    const message=error.message;
    const known=healthCauses.find(([pattern])=>pattern.test(message));
    if(known)return known[1];
    const sqlCode=/\bSQLITE_[A-Z0-9_]{1,40}\b/.exec(message);
    if(sqlCode)return sqlCode[0];
  }
  if('code' in error&&typeof error.code==='string'&&/^(?:ERR|SQLITE)_[A-Z0-9_]{1,48}$/.test(error.code))return error.code;
  if('retryable' in error&&error.retryable===true)return 'retryable';
  if('remote' in error&&error.remote===true)return 'remote';
  return 'unclassified';
}
function unavailable(url:URL,component:HealthComponent,error?:unknown){
  const headers=new Headers({'Cache-Control':'no-store'});
  if(url.pathname==='/api/health'){
    headers.set('X-Ruavo-Health-Error',component);
    if(error&&typeof error==='object'){
      headers.set('X-Ruavo-Health-Cause',healthCause(error));
      console.error('RUAVO health failure',component,error);
    }
  }
  return Response.json({error:'O servidor ainda não está configurado.'},{status:503,headers});
}
const validOrigin=(value:string|undefined)=>{
  try{const url=new URL(value||'');return url.protocol==='https:'&&url.origin===value&&!url.username&&!url.password;}catch{return false;}
};
const sources=(bucket:R2Bucket):RadarSourceStore=>({
  async put(key,data){await bucket.put(key,Uint8Array.from(data),{httpMetadata:{contentType:'text/csv'}});},
  async get(key){const object=await bucket.get(key);return object?new Uint8Array(await object.arrayBuffer()):null;},
});

/** One persistent SQLite actor retains the existing single-database model.
 * No local volume, process interval or ephemeral container stores user data. */
export class RuavoDatabase extends DurableObject<Env>{
  private runtime?:ReturnType<RuavoDatabase['openDatabase']>;
  private restoration?:Promise<void>;
  private curatedDestinationsReady=false;
  private openDatabase(){
    let component:StartupComponent='database-storage';
    try{
      const {ctx,env}=this;
      const db=durableSqlite(ctx.storage);
      db.prepare('SELECT 1').get();
      component='database-schema';
      initializeDatabase(db);
      component='database-admin';
      if(!env.RUAVO_RESTORE_OBJECT)
        bootstrapInitialAdmin(db,{email:env.RDV_BOOTSTRAP_ADMIN_EMAIL,passwordHash:env.RDV_BOOTSTRAP_ADMIN_HASH});
      if(!env.RUAVO_RESTORE_OBJECT)resetAdminTotp(db,env.RDV_ADMIN_2FA_RESET_EMAIL);
      component='database-api';
      const sourceStore=sources(env.RADAR_SOURCES);
      const api=createApi({db,migrateLocalPhotos:false,photoDirectory:'/tmp/ruavo-photos',
        sanitizePhoto:bytes=>sanitizeEdgePhoto(env.IMAGES as unknown as PhotoImagesBinding,bytes),
        backgroundTask:task=>ctx.waitUntil(task),
        feedbackMail:{apiKey:env.RESEND_API_KEY,from:env.RDV_FEEDBACK_EMAIL_FROM,to:env.RDV_FEEDBACK_EMAIL_TO,
          suggestionTo:env.RDV_PLACE_SUGGESTION_EMAIL_TO},
        backupSecret:env.RUAVO_BACKUP_SECRET,traffic:{key:()=>env.TOMTOM_TRAFFIC_API_KEY||'',redOnlyPng:edgeTrafficRedOnlyPng,
          publicOrigin:req=>req.get('X-Ruavo-Api-Origin')||''},radarSourceStore:sourceStore});
      const radarSync=createRadarSync(db,{enabled:env.PARDAL_ENABLED!=='0',sourceStore});
      const officialRadarSync=createOfficialRadarSync(db,{enabled:env.OFFICIAL_RADARS_ENABLED!=='0'});
      return {db,api,radarSync,officialRadarSync};
    }catch(error){
      throw new DatabaseStartupError(component,error);
    }
  }
  private async restoreIfConfigured(db:ReturnType<typeof durableSqlite>){
    const key=this.env.RUAVO_RESTORE_OBJECT;
    if(!key)return;
    this.restoration??=restoreFromR2(db,this.env.RADAR_SOURCES,key).catch(error=>{
      this.restoration=undefined;
      throw error;
    });
    await this.restoration;
  }
  private async schedule({db,api,officialRadarSync}:ReturnType<RuavoDatabase['openDatabase']>){
    const times:number[]=[];
    if(this.env.PARDAL_ENABLED!=='0'){
      const radar=db.prepare('SELECT next_attempt_at,next_check_at FROM radar_sync WHERE id=1').get() as {next_attempt_at:string;next_check_at:string|null};
      times.push(Math.max(Date.parse(radar.next_attempt_at),radar.next_check_at?Date.parse(radar.next_check_at):0));
    }
    const officialDue=officialRadarSync.nextDue();
    if(officialDue!==null)times.push(officialDue);
    times.push(...api.locals.feedbackMail.nextDue());
    const due=times.filter(Number.isFinite);
    if(!due.length){await this.ctx.storage.deleteAlarm();return;}
    const next=Math.max(Date.now()+1000,Math.min(...due));
    const previous=await this.ctx.storage.getAlarm();
    if(previous===null||previous>next)await this.ctx.storage.setAlarm(next);
  }
  async fetch(request:Request):Promise<Response>{
    let component:HealthComponent='database-storage';
    try{
      const runtime=this.runtime??=this.openDatabase();
      component='database-restore';
      await this.restoreIfConfigured(runtime.db);
      component='database-http';
      if(!this.curatedDestinationsReady){
        seedCuratedDestinations(runtime.db);
        seedVacationRoutes(runtime.db);
        this.curatedDestinationsReady=true;
      }
      const context={waitUntil:(task:Promise<unknown>)=>this.ctx.waitUntil(task),passThroughOnException(){},props:{}};
      const server=createServer(runtime.api);
      try{
        const response=await httpServerHandler(server).fetch(request,this.env,context);
        component='database-alarm';
        await this.schedule(runtime);
        component='database-http';
        return response;
      }finally{server.close();}
    }catch(error){
      const url=new URL(request.url);
      if(url.pathname!=='/api/health')throw error;
      if(error instanceof DatabaseStartupError)return unavailable(url,error.component,error.cause);
      return unavailable(url,component,error);
    }
  }
  async alarm(){
    if(this.ctx.id.toString()!==databaseId(this.env).toString())return;
    const runtime=this.runtime??=this.openDatabase();
    await this.restoreIfConfigured(runtime.db);
    try{await Promise.all([runtime.radarSync.run(),runtime.officialRadarSync.run(),runtime.api.locals.feedbackMail.flush()]);}
    finally{await this.schedule(runtime);}
  }
}

export default {
  async fetch(request:Request,env:Env):Promise<Response>{
    const url=new URL(request.url);
    if(url.pathname!=='/api'&&!url.pathname.startsWith('/api/'))return new Response('RUAVO API',{status:404});
    if(url.pathname==='/api/android/update'){
      const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
      if(request.method!=='GET')return Response.json({error:'Método não permitido.'},{status:405,headers:{...headers,Allow:'GET'}});
      const channel=url.searchParams.get('channel');
      if(!isAndroidChannel(channel))return Response.json({error:'Canal Android inválido.'},{status:400,headers});
      try{
        const config=JSON.parse(env.RUAVO_ANDROID_UPDATES||'{}');
        const rule=config?.[channel];
        const update=parseAndroidUpdatePolicy(rule);
        if(rule!=null&&!update)throw new Error('Regra inválida');
        return Response.json({update},{headers});
      }catch{
        return Response.json({error:'Configuração de atualização inválida.'},{status:503,headers});
      }
    }
    if(!env.WEB_PROXY_SECRET||env.WEB_PROXY_SECRET.length<32)return unavailable(url,'proxy-secret');
    if(!validOrigin(env.PUBLIC_APP_URL))return unavailable(url,'public-app-url');
    if(!env.RUAVO_DATABASE)return unavailable(url,'database-binding');
    const headers=new Headers(request.headers),provided=Buffer.from(headers.get('X-Rdv-Proxy-Key')||''),expected=Buffer.from(env.WEB_PROXY_SECRET);
    const forwarded=headers.get('X-Rdv-Client-Ip')||'';
    const trusted=provided.length===expected.length&&timingSafeEqual(provided,expected)&&isIP(forwarded);
    const client=trusted?forwarded:headers.get('CF-Connecting-IP')||'';
    for(const name of ['Forwarded','X-Forwarded-For','X-Forwarded-Host','X-Forwarded-Proto','X-Real-IP','X-Rdv-Proxy-Key','X-Rdv-Client-Ip'])headers.delete(name);
    headers.set('X-Rdv-Proxy-Key',env.WEB_PROXY_SECRET);
    headers.set('X-Ruavo-Api-Origin',url.origin);
    if(isIP(client))headers.set('X-Rdv-Client-Ip',client);
    try{
      const object=env.RUAVO_DATABASE.get(databaseId(env));
      // Importable Cloudflare types include platform-only extensions. This is
      // the same standard Request object at the runtime boundary.
      return await object.fetch(new Request(request,{headers}) as unknown as WorkerRequest) as unknown as Response;
    }catch(error){return unavailable(url,'durable-object',error);}
  },
};
