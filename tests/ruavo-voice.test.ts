import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {
  distanceBand,roadAlertPhrase,reroutePhrase,turnPhrase,voiceClipCatalog,RADAR_LIMITS,DEFAULT_RUAVO_VOICE,
  RUAVO_VOICES,convoyAlertPhrase,eventsPhrase,roadAlertWarning
} from '../src/services/ruavoVoiceClips';
import {CONVOY_ALERT_TYPES} from '../src/services/convoyAlerts';
import {nextNavigationGuidance} from '../src/services/navigationGuidance';
import {parseDrivingPreferences} from '../src/services/drivingPreferences';
import {ROAD_ALERT_TYPES} from '../src/types/roadAlerts';

const catalog=voiceClipCatalog();
test('every catalog clip is bundled for every RUAVO voice',()=>{
  assert.deepEqual(RUAVO_VOICES.map(voice=>voice.folder),['dora','alex']);
  for(const {folder} of RUAVO_VOICES){
    const missing=Object.keys(catalog).filter(id=>!existsSync(new URL(`../public/voices/${folder}/${id}.mp3`,import.meta.url)));
    assert.deepEqual(missing,[],folder);
    const listed=JSON.parse(readFileSync(new URL(`../public/voices/${folder}/clips.json`,import.meta.url),'utf8'));
    assert.deepEqual(listed,Object.keys(catalog).sort(),folder);
  }
  assert.equal(Object.keys(catalog).length,146);
});

test('special maneuvers use their own recorded sentence',()=>{
  assert.deepEqual(turnPhrase({meters:300,road:'',direction:'roundabout',exit:2}).clips,['em_300_roundabout','rotatoria_saida_2']);
  assert.deepEqual(turnPhrase({meters:20,road:'',direction:'roundabout',exit:3}).clips,['rotatoria_saida_3']);
  assert.deepEqual(turnPhrase({meters:20,road:'',direction:'roundabout',exit:5}).clips,['agora_roundabout']);
  assert.deepEqual(turnPhrase({meters:20,road:'',direction:'right',kind:'keep'}).clips,['mantenha_direita']);
  assert.deepEqual(turnPhrase({meters:20,road:'',direction:'left',kind:'exit'}).clips,['pegue_saida']);
  assert.deepEqual(turnPhrase({meters:100,road:'',direction:'straight',kind:'uturn'}).clips,['faca_retorno']);
  assert.deepEqual(turnPhrase({meters:800,road:'',direction:'straight',kind:'uturn'}),{text:'Em 800 metros, faça o retorno.',clips:[],tail:undefined});
  assert.deepEqual(turnPhrase({meters:10,road:'',direction:'arrive',side:'right'}).clips,['agora_arrive','destino_direita']);
  assert.deepEqual(turnPhrase({meters:300,road:'',direction:'arrive',side:'left'}).clips,['em_300_arrive','destino_esquerda']);
  assert.deepEqual(reroutePhrase('recalculating',true).clips,['saiu_da_rota','rota_recalculating']);
  assert.deepEqual(eventsPhrase('interdicao_frente','buscando_desvio').text,'Interdição à frente. Buscando desvio.');
  for(const {id} of CONVOY_ALERT_TYPES)assert.ok(catalog[convoyAlertPhrase(id).clips[0]],id);
});

test('guidance reports roundabout exit, U-turn, fork and destination side',()=>{
  const path:[number,number][]=[[-23,-46],[-23,-45.99],[-23,-45.98]];
  const at=(step:{type:string;modifier?:string;exit?:number})=>nextNavigationGuidance(path,
    [{coords:[-23,-46],distanceFromStartKm:0,type:'depart',name:''},{coords:[-23,-45.99],distanceFromStartKm:1,name:'Rua A',...step}],[-23,-45.995]);
  assert.equal(at({type:'roundabout',modifier:'right',exit:2})?.exit,2);
  assert.equal(at({type:'turn',modifier:'uturn'})?.kind,'uturn');
  assert.equal(at({type:'fork',modifier:'slight right'})?.kind,'keep');
  assert.equal(at({type:'off ramp',modifier:'right'})?.kind,'exit');
  assert.equal(at({type:'turn',modifier:'right'})?.kind,'turn');
  assert.equal(at({type:'arrive',modifier:'left'})?.side,'left');
});

test('distances snap to the nearest recorded band',()=>{
  assert.equal(distanceBand(10),50);
  assert.equal(distanceBand(130),150);
  assert.equal(distanceBand(320),300);
  assert.equal(distanceBand(2400),2000);
  assert.equal(distanceBand(42000),10000);
});

test('turn phrases use one clip and keep the street for the phone voice',()=>{
  const phrase=turnPhrase({meters:320,road:'Avenida Paulista',direction:'right'});
  assert.deepEqual(phrase.clips,['em_300_right']);
  assert.equal(phrase.text,'Em 320 metros, vire à direita na Avenida Paulista.');
  assert.equal(phrase.tail,'na Avenida Paulista');
  assert.equal(catalog.em_300_right,'Em 300 metros, vire à direita.');
  const now=turnPhrase({meters:10,road:'',direction:'left'});
  assert.deepEqual(now,{text:'Agora, vire à esquerda.',clips:['agora_left'],tail:undefined});
  assert.equal(turnPhrase({meters:150,road:'Rua X',direction:'arrive'}).tail,undefined);
});

test('every road alert and radar limit has a clip',()=>{
  for(const {id} of ROAD_ALERT_TYPES)for(const clip of roadAlertPhrase({kind:id}).clips)assert.ok(catalog[clip],clip);
  for(const limit of RADAR_LIMITS){
    assert.deepEqual(roadAlertPhrase({kind:'speed_camera',limitKmh:limit}).clips,[`radar_${limit}`]);
    assert.deepEqual(roadAlertPhrase({kind:'speed_camera',cameraKind:'SECTION',limitKmh:limit}).clips,[`radar_trecho_${limit}`]);
  }
  // Unusual limits are spoken by the phone voice instead of a wrong clip.
  assert.deepEqual(roadAlertPhrase({kind:'speed_camera',limitKmh:45}).clips,[]);
  assert.deepEqual(roadAlertPhrase({kind:'speed_camera',cameraKind:'RED_LIGHT',limitKmh:60}).clips,['radar_semaforo']);
  assert.ok(catalog[reroutePhrase('recalculating').clips[0]]);
});

test('the RUAVO voice is the default, the phone voice stays selectable',()=>{
  assert.equal(parseDrivingPreferences(null).voiceURI,DEFAULT_RUAVO_VOICE);
  assert.equal(parseDrivingPreferences({voiceURI:''}).voiceURI,DEFAULT_RUAVO_VOICE);
  assert.equal(parseDrivingPreferences({voiceURI:'device'}).voiceURI,'device');
  assert.equal(parseDrivingPreferences({}).speakStreetNames,false);
});

test('route start greets with "Vamos começar!" and alerts come with the chime',()=>{
  assert.equal(catalog.vamos_comecar,'Vamos começar!');
  assert.equal(catalog.iniciando_navegacao,undefined);
  assert.equal(roadAlertWarning({kind:'accident'}).chime,true);
  assert.deepEqual(roadAlertWarning({kind:'accident'}).clips,roadAlertPhrase({kind:'accident'}).clips);
  assert.equal(roadAlertPhrase({kind:'accident'}).chime,undefined);
  assert.equal(convoyAlertPhrase('fuel').chime,true);
});
