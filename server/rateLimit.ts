import {ApiError} from './http';

/** Bounded per-process limiter: don't retain unbounded arbitrary client keys. */
export function createRateLimiter(maxEntries=10000, clock:()=>number=Date.now) {
  const attempts = new Map<string,{count:number;reset:number}>();
  return (key:string,max:number,windowMs:number):void => {
    const now=clock(),entry=attempts.get(key);
    if(entry && entry.reset>now) {
      if(++entry.count>max)throw new ApiError('Muitas tentativas. Aguarde alguns minutos e tente novamente.',429);
      return;
    }
    if(!entry && attempts.size>=maxEntries){
      for(const [id,item] of attempts)if(item.reset<=now)attempts.delete(id);
      // Do not give active attackers a new quota by evicting active counters.
      if(attempts.size>=maxEntries)throw new ApiError('Muitas tentativas. Aguarde alguns minutos e tente novamente.',429);
    }
    attempts.set(key,{count:1,reset:now+windowMs});
  };
}

/** Counts only failures (e.g. wrong passwords) per key; check() rejects once the quota is used up.
 * Successful attempts never consume quota, so a legitimate user is only blocked while under attack. */
export function createFailureLimiter(max:number,windowMs:number,maxEntries=10000,clock:()=>number=Date.now){
  const failures=new Map<string,{count:number;reset:number}>();
  const blocked=()=>new ApiError('Muitas tentativas. Aguarde alguns minutos e tente novamente.',429);
  return {
    check(key:string):void{
      const entry=failures.get(key);
      if(entry&&entry.reset>clock()&&entry.count>=max)throw blocked();
    },
    fail(key:string):void{
      const now=clock(),entry=failures.get(key);
      if(entry&&entry.reset>now){entry.count++;return;}
      if(!entry&&failures.size>=maxEntries)for(const [id,item] of failures)if(item.reset<=now)failures.delete(id);
      // Keep memory bounded; when full of active counters, skip new keys (the per-IP limit still applies).
      if(entry||failures.size<maxEntries)failures.set(key,{count:1,reset:now+windowMs});
    },
  };
}
