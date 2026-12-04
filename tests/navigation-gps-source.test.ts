import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {DeviceLocation} from '../src/services/locationService';
import {
  FALLBACK_MAX_ACCURACY_METERS, GPS_UNAVAILABLE_AFTER_MS, PROLONGED_GPS_ABSENCE_MESSAGE,
  gpsErrorNeedsUser, pickLastKnownPosition, resolveNavigationGps,
} from '../src/services/navigationGpsSource';

const now=1_750_000_000_000;
const fix=(over:Partial<DeviceLocation>={}):DeviceLocation=>({coords:[-23.55,-46.63],accuracyMeters:8,
  speedMetersPerSecond:null,headingDegrees:null,timestamp:now,...over});
const base={nativePosition:null,nativeError:null,fallbackPosition:null,waitingSince:now,now};

test('dentro de casa: serviço só-GPS sem fix, mas a localização do Início guia a navegação',()=>{
  const indoor=fix({accuracyMeters:25});
  const result=resolveNavigationGps({...base,fallbackPosition:indoor});
  assert.equal(result.status,'ready');
  assert.equal(result.source,'device');
  assert.equal(result.position,indoor);
  assert.equal(result.error,null);
});

test('GPS nativo fresco tem prioridade sobre a localização do aparelho',()=>{
  const native=fix({accuracyMeters:5,coords:[-23.551,-46.631]});
  const result=resolveNavigationGps({...base,nativePosition:native,fallbackPosition:fix()});
  assert.equal(result.source,'native');
  assert.equal(result.position,native);
});

test('um timeout ou alguns segundos sem sinal é espera, não "GPS indisponível"',()=>{
  for(const elapsed of [0,5_000,20_000,GPS_UNAVAILABLE_AFTER_MS-1]){
    const result=resolveNavigationGps({...base,now:now+elapsed});
    assert.equal(result.status,'loading',`${elapsed} ms`);
    assert.equal(result.error,null);
  }
});

test('só a ausência prolongada de qualquer fix vira "GPS indisponível"',()=>{
  const result=resolveNavigationGps({...base,now:now+GPS_UNAVAILABLE_AFTER_MS});
  assert.equal(result.status,'error');
  assert.equal(result.error,PROLONGED_GPS_ABSENCE_MESSAGE);
});

test('permissão negada ou GPS desligado aparecem na hora, mesmo com fix do aparelho',()=>{
  for(const error of ['Permita localização precisa para acompanhar a viagem.','Ative o GPS do celular para acompanhar a viagem.',
    'GPS interrompido pela notificação. Toque em tentar novamente para retomá-lo.']){
    assert.equal(gpsErrorNeedsUser(error),true,error);
    const result=resolveNavigationGps({...base,nativeError:error,fallbackPosition:fix()});
    assert.equal(result.status,'error');
    assert.equal(result.error,error);
  }
});

test('falha passageira do serviço é coberta pela localização do aparelho e repetida sozinha',()=>{
  const error='GPS interrompido. Toque em tentar novamente para retomá-lo.';
  assert.equal(gpsErrorNeedsUser(error),false,'o hook tenta de novo automaticamente');
  assert.equal(resolveNavigationGps({...base,nativeError:error,fallbackPosition:fix()}).status,'ready');
  assert.equal(resolveNavigationGps({...base,nativeError:error}).status,'error');
});

test('fix do aparelho velho ou grosseiro não guia a seta',()=>{
  assert.equal(resolveNavigationGps({...base,fallbackPosition:fix({timestamp:now-7_000})}).status,'loading');
  assert.equal(resolveNavigationGps({...base,fallbackPosition:fix({accuracyMeters:FALLBACK_MAX_ACCURACY_METERS+1})}).status,'loading');
  assert.equal(resolveNavigationGps({...base,nativePosition:fix({timestamp:now-7_000})}).status,'loading');
});

test('simulação 1 Hz dentro de casa: nunca mostra indisponível enquanto o aparelho tem fix',()=>{
  let waitingSince=now;
  for(let second=0;second<120;second++){
    const t=now+second*1000;
    // Fused/Wi-Fi responde 4 em cada 5 segundos; o GPS nativo nunca responde.
    const fallbackPosition=second%5===4?null:fix({timestamp:t-300,accuracyMeters:30});
    const result=resolveNavigationGps({...base,fallbackPosition,waitingSince,now:t});
    assert.notEqual(result.status,'error',`segundo ${second}`);
    if(result.position)waitingSince=t;
  }
});

test('referência visual usa o fix mais recente entre viagem e Início/Explorar',()=>{
  const home=fix({timestamp:now-60_000});
  const trip=fix({timestamp:now-2_000});
  assert.equal(pickLastKnownPosition(null,home),home);
  assert.equal(pickLastKnownPosition(trip,undefined,home),trip);
  assert.equal(pickLastKnownPosition(null,undefined),null);
});

const servicePath='android/app/src/main/java/br/com/roteirodeviagem/app/TravelLocationService.java';

test('serviço Android também assina fused/rede e não pede só satélite',()=>{
  const service=readFileSync(servicePath,'utf8');
  assert.match(service,/requestLocationUpdates\(LocationManager.GPS_PROVIDER,750,0,this\)/);
  assert.match(service,/LocationManager\.FUSED_PROVIDER/);
  assert.match(service,/LocationManager\.NETWORK_PROVIDER/);
  assert.match(service,/requestAssistUpdates\(\);/);
  assert.match(service,/getLastKnownLocation\(provider\)/);
  // Fix grosseiro posiciona a seta mas não soma distância nem vai para o comboio.
  assert.match(service,/location\.getAccuracy\(\)>GPS_MAX_ACCURACY_METERS\) \{\s*\/\/ Fix grosseiro/);
  assert.match(service,/location\.getAccuracy\(\)<=GPS_MAX_ACCURACY_METERS && convoyId/);
  const hook=readFileSync('src/hooks/useTripTracking.ts','utf8');
  assert.doesNotMatch(hook,/'Aguardando sinal GPS recente\.'/,'espera não é erro');
  assert.match(hook,/useDeviceLocation\(!!tripId, tripId\)/,'Android usa a mesma localização do Início como reserva');
});

const javac=spawnSync('javac',['-version'],{stdio:'ignore'}).status===0;
test('regra Java acceptFix: GPS lidera, rede cobre quando o satélite some',{skip:!javac&&'javac indisponível'},()=>{
  const source=readFileSync(servicePath,'utf8');
  const constants=source.match(/ {2}static final [^\n]+\n/g)!.join('');
  const pick=(name:string)=>source.match(new RegExp(` {2}static boolean ${name}[\\s\\S]*?\\n {2}\\}\\n`))![0];
  const dir=mkdtempSync(join(tmpdir(),'ruavo-gps-'));
  writeFileSync(join(dir,'AcceptFixCheck.java'),`public class AcceptFixCheck {\n${constants}${pick('isFreshGpsFix')}${pick('acceptFix')}
  public static void main(String[] a){
    long n=1_000_000L, never=Long.MAX_VALUE;
    check(acceptFix(true,true,8f,n,n-500,never),true,"gps bom");
    check(acceptFix(true,true,60f,n,n,never),false,"gps ruim");
    check(acceptFix(false,true,35f,n,n,never),true,"rede dentro de casa");
    check(acceptFix(false,true,35f,n,n,1000),false,"gps recente lidera");
    check(acceptFix(false,true,35f,n,n,5000),true,"rede volta quando o gps some");
    check(acceptFix(false,true,150f,n,n,never),false,"rede grosseira");
    check(acceptFix(false,true,20f,n,n-10000,never),false,"cache velho");
    check(acceptFix(false,false,20f,n,n,never),false,"sem precisão");
  }
  static void check(boolean got,boolean want,String m){ if(got!=want) throw new AssertionError(m); }
}\n`);
  execFileSync('javac',['AcceptFixCheck.java'],{cwd:dir,stdio:'pipe'});
  execFileSync('java',['-cp',dir,'AcceptFixCheck'],{stdio:'pipe'});
});
