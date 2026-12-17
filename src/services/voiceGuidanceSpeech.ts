import {readDrivingPreferences,VOICE_RATES,type DrivingPreferences} from './drivingPreferences';
import {ALERT_CHIME_MS,playAlertChime} from './speedAlertSound';
import {DEVICE_DEFAULT_VOICE,isRuavoVoice,ruavoVoiceFolder,type SpokenPhrase} from './ruavoVoiceClips';

export const speechSupported=()=>typeof window!=='undefined'&&
  'speechSynthesis' in window&&typeof SpeechSynthesisUtterance!=='undefined';
const audioSupported=()=>typeof window!=='undefined'&&typeof window.Audio==='function';
/** True when any voice (RUAVO clips or the phone TTS) can play. */
export const voiceOutputSupported=()=>speechSupported()||audioSupported();

/** Portuguese voices installed on the device (Brazilian first). */
export function portugueseVoices():SpeechSynthesisVoice[]{
  if(!speechSupported())return [];
  return window.speechSynthesis.getVoices()
    .filter(voice=>/^pt([-_]|$)/i.test(voice.lang))
    .sort((a,b)=>Number(/br/i.test(b.lang))-Number(/br/i.test(a.lang))||a.name.localeCompare(b.name,'pt-BR'));
}

function speakWithDevice(text:string,preferences:DrivingPreferences){
  if(!speechSupported())return;
  window.speechSynthesis.cancel();
  const utterance=new SpeechSynthesisUtterance(text);
  utterance.lang='pt-BR';
  const uri=preferences.voiceURI;
  const voice=uri&&uri!==DEVICE_DEFAULT_VOICE&&!isRuavoVoice(uri)
    ?window.speechSynthesis.getVoices().find(item=>item.voiceURI===uri):undefined;
  if(voice){utterance.voice=voice;utterance.lang=voice.lang;}
  utterance.rate=VOICE_RATES[preferences.voiceRate];
  utterance.volume=1;
  window.speechSynthesis.speak(utterance);
}

let playback=0;
let current:HTMLAudioElement|null=null;
/** Stops RUAVO clips and the phone TTS. */
export function stopGuidance(){
  playback++;
  if(current){current.pause();current.src='';current=null;}
  if(speechSupported())window.speechSynthesis.cancel();
}

function playClip(url:string,rate:number,token:number):Promise<boolean>{
  return new Promise(resolve=>{
    if(token!==playback)return resolve(false);
    const audio=new Audio(url);
    current=audio;
    audio.playbackRate=rate;
    (audio as HTMLAudioElement&{preservesPitch?:boolean}).preservesPitch=true;
    audio.onended=()=>resolve(true);
    audio.onerror=()=>resolve(false);
    audio.play().catch(()=>resolve(false));
  });
}

/** Speaks with the voice and speed chosen in Configurações › Voz e som.
 * RUAVO voices play the bundled clips; a missing clip or a blocked audio
 * element falls back to the phone TTS saying the whole sentence. */
export function speakGuidance(phrase:SpokenPhrase|string,preferences=readDrivingPreferences()){
  const spoken=typeof phrase==='string'?{text:phrase,clips:[]}:phrase;
  stopGuidance();
  const token=playback;
  if(spoken.chime&&playAlertChime()){
    // The chime goes first; the sentence starts once it ends (unless something newer was said).
    window.setTimeout(()=>{if(token===playback)speakPhrase(spoken,preferences);},ALERT_CHIME_MS);
    return;
  }
  speakPhrase(spoken,preferences);
}

function speakPhrase(spoken:SpokenPhrase,preferences:DrivingPreferences){
  const folder=ruavoVoiceFolder(preferences.voiceURI);
  if(!folder||!spoken.clips.length||!audioSupported()){speakWithDevice(spoken.text,preferences);return;}
  const token=playback;
  const rate=VOICE_RATES[preferences.voiceRate];
  void (async()=>{
    for(const clip of spoken.clips){
      const played=await playClip(`${import.meta.env?.BASE_URL??'/'}voices/${folder}/${clip}.mp3`,rate,token);
      if(token!==playback)return;
      if(!played){speakWithDevice(spoken.text,preferences);return;}
    }
    current=null;
    if(spoken.tail&&preferences.speakStreetNames)speakWithDevice(spoken.tail,preferences);
  })();
}
