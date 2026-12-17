/** Short tones for the speed warning and the alert chime. Web Audio only:
 * no file download, no permission, and it does not interrupt the voice guidance. */
let context:AudioContext|null=null;
export const SPEED_ALERT_REPEAT_MS=20000;

type Tone={offset:number;frequency:number;length:number};
/** Over the limit: two equal high beeps. */
const SPEED_TONES:Tone[]=[{offset:0,frequency:880,length:.16},{offset:.22,frequency:880,length:.16}];
/** Road / convoy alert: a short rising three-note chime, RUAVO's own. */
const ALERT_TONES:Tone[]=[
  {offset:0,frequency:659,length:.12},{offset:.13,frequency:784,length:.12},{offset:.26,frequency:1047,length:.22}
];
/** How long the alert chime lasts; the voice starts after it. */
export const ALERT_CHIME_MS=560;

export const playSpeedAlert=()=>playTones(SPEED_TONES,.35);
export const playAlertChime=()=>playTones(ALERT_TONES,.3);

function playTones(tones:Tone[],peak:number):boolean{
  if(typeof window==='undefined')return false;
  const AudioCtor=window.AudioContext||(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
  if(!AudioCtor)return false;
  try{
    context??=new AudioCtor();
    if(context.state==='suspended')void context.resume();
    const start=context.currentTime+.02;
    for(const {offset,frequency,length} of tones){
      const oscillator=context.createOscillator(),gain=context.createGain();
      oscillator.type='sine';oscillator.frequency.value=frequency;
      gain.gain.setValueAtTime(0.0001,start+offset);
      gain.gain.exponentialRampToValueAtTime(peak,start+offset+.02);
      gain.gain.exponentialRampToValueAtTime(0.0001,start+offset+length);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start+offset);oscillator.stop(start+offset+length+.02);
    }
    return true;
  }catch{return false;}
}

/** True when a new alert should sound: on entering excess, then at most every SPEED_ALERT_REPEAT_MS while it lasts. */
export function shouldSoundSpeedAlert(inExcess:boolean,lastAlertAt:number|null,now:number):boolean{
  if(!inExcess)return false;
  return lastAlertAt===null||now-lastAlertAt>=SPEED_ALERT_REPEAT_MS;
}
