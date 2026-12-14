import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {
  distanceBand,roadAlertPhrase,reroutePhrase,turnPhrase,voiceClipCatalog,RADAR_LIMITS,DEFAULT_RUAVO_VOICE
} from '../src/services/ruavoVoiceClips';
import {parseDrivingPreferences} from '../src/services/drivingPreferences';
import {ROAD_ALERT_TYPES} from '../src/types/roadAlerts';

const catalog=voiceClipCatalog();
const clipFile=(id:string)=>new URL(`../public/voices/dora/${id}.mp3`,import.meta.url);

test('every catalog clip is bundled for the Dora voice',()=>{
  const missing=Object.keys(catalog).filter(id=>!existsSync(clipFile(id)));
  assert.deepEqual(missing,[]);
  const listed=JSON.parse(readFileSync(new URL('../public/voices/dora/clips.json',import.meta.url),'utf8'));
  assert.deepEqual(listed,Object.keys(catalog).sort());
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
