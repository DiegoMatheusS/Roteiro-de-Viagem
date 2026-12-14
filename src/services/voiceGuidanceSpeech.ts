import {readDrivingPreferences,VOICE_RATES} from './drivingPreferences';

export const speechSupported=()=>typeof window!=='undefined'&&
  'speechSynthesis' in window&&typeof SpeechSynthesisUtterance!=='undefined';

/** Portuguese voices installed on the device (Brazilian first). */
export function portugueseVoices():SpeechSynthesisVoice[]{
  if(!speechSupported())return [];
  return window.speechSynthesis.getVoices()
    .filter(voice=>/^pt([-_]|$)/i.test(voice.lang))
    .sort((a,b)=>Number(/br/i.test(b.lang))-Number(/br/i.test(a.lang))||a.name.localeCompare(b.name,'pt-BR'));
}

/** Speaks with the voice and speed chosen in Configurações › Voz e som. */
export function speakGuidance(text:string,preferences=readDrivingPreferences()){
  if(!speechSupported())return;
  window.speechSynthesis.cancel();
  const utterance=new SpeechSynthesisUtterance(text);
  utterance.lang='pt-BR';
  const voice=preferences.voiceURI?window.speechSynthesis.getVoices().find(item=>item.voiceURI===preferences.voiceURI):undefined;
  if(voice){utterance.voice=voice;utterance.lang=voice.lang;}
  utterance.rate=VOICE_RATES[preferences.voiceRate];
  utterance.volume=1;
  window.speechSynthesis.speak(utterance);
}
