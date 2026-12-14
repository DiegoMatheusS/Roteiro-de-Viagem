import {useSyncExternalStore} from 'react';
import {DEFAULT_DRIVING_PREFERENCES,DRIVING_PREFERENCES_EVENT,DRIVING_PREFERENCES_KEY,
  readDrivingPreferences,writeDrivingPreferences} from '../services/drivingPreferences';

function subscribe(changed:()=>void){
  const storage=(event:StorageEvent)=>{if(event.key===DRIVING_PREFERENCES_KEY||event.key===null)changed();};
  window.addEventListener(DRIVING_PREFERENCES_EVENT,changed);
  window.addEventListener('storage',storage);
  return()=>{window.removeEventListener(DRIVING_PREFERENCES_EVENT,changed);window.removeEventListener('storage',storage);};
}
export function useDrivingPreferences(){
  return {preferences:useSyncExternalStore(subscribe,readDrivingPreferences,()=>DEFAULT_DRIVING_PREFERENCES),
    update:writeDrivingPreferences};
}
