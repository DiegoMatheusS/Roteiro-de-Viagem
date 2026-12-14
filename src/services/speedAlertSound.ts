/** Two short tones when the driver goes above the speed limit. Web Audio only:
 * no file download, no permission, and it does not interrupt the voice guidance. */
let context:AudioContext|null=null;
export const SPEED_ALERT_REPEAT_MS=20000;

export function playSpeedAlert():boolean{
  if(typeof window==='undefined')return false;
  const AudioCtor=window.AudioContext||(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
  if(!AudioCtor)return false;
  try{
    context??=new AudioCtor();
    if(context.state==='suspended')void context.resume();
    const start=context.currentTime+.02;
    [0,.22].forEach(offset=>{
      const oscillator=context!.createOscillator(),gain=context!.createGain();
      oscillator.type='sine';oscillator.frequency.value=880;
      gain.gain.setValueAtTime(0.0001,start+offset);
      gain.gain.exponentialRampToValueAtTime(0.35,start+offset+.02);
      gain.gain.exponentialRampToValueAtTime(0.0001,start+offset+.16);
      oscillator.connect(gain).connect(context!.destination);
      oscillator.start(start+offset);oscillator.stop(start+offset+.18);
    });
    return true;
  }catch{return false;}
}

/** True when a new alert should sound: on entering excess, then at most every SPEED_ALERT_REPEAT_MS while it lasts. */
export function shouldSoundSpeedAlert(inExcess:boolean,lastAlertAt:number|null,now:number):boolean{
  if(!inExcess)return false;
  return lastAlertAt===null||now-lastAlertAt>=SPEED_ALERT_REPEAT_MS;
}
