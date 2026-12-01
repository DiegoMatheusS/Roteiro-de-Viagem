import type {FuelDatabase} from './db';

export interface PlaceFeedbackMailOptions {apiKey?:string;from?:string;to?:string;suggestionTo?:string;fetcher?:typeof fetch;now?:()=>number}
type Mailbox = {table: 'place_feedback_mail'|'place_suggestion_mail'; recipient: string};
const email=(value:string)=>value.length<=180&&/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value);
export function createPlaceFeedbackMailQueue(db:FuelDatabase,options:PlaceFeedbackMailOptions={}){
  const apiKey=options.apiKey??process.env.RESEND_API_KEY;
  const from=options.from??process.env.RDV_FEEDBACK_EMAIL_FROM??'';
  const feedback:Mailbox={table:'place_feedback_mail',recipient:options.to??process.env.RDV_FEEDBACK_EMAIL_TO??''};
  const suggestions:Mailbox={table:'place_suggestion_mail',recipient:options.suggestionTo??process.env.RDV_PLACE_SUGGESTION_EMAIL_TO??'contato@criabyte.com.br'};
  const mailboxes=[feedback,suggestions];
  const fetcher=options.fetcher??fetch,clock=options.now??Date.now;
  const isConfigured=({recipient}:Mailbox)=>Boolean(apiKey&&email(from)&&email(recipient));
  let running:Promise<void>|null=null,closed=false;
  const deliverPending=async(mailbox:Mailbox)=>{
    if(!isConfigured(mailbox)||closed)return;
    const {table,recipient}=mailbox;
    const due=db.prepare(`SELECT id,subject,body,attempts FROM ${table}
      WHERE sent_at IS NULL AND next_attempt_at<=? ORDER BY created_at LIMIT 10`).all(new Date(clock()).toISOString()) as {id:string;subject:string;body:string;attempts:number}[];
    for(const item of due){
      if(closed)return;
      try{
        const response=await fetcher('https://api.resend.com/emails',{method:'POST',
          headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json','Idempotency-Key':`${table===feedback.table?'place-feedback':'place-suggestion'}/${item.id}`},
          body:JSON.stringify({from,to:[recipient],subject:item.subject,text:item.body}),signal:AbortSignal.timeout(8000),redirect:'manual'});
        if(!response.ok)throw new Error(`provider_${response.status}`);
        const result=await response.json() as {id?:unknown};
        if(typeof result.id!=='string'||!result.id)throw new Error('provider_invalid_response');
        if(!closed)db.prepare(`UPDATE ${table} SET sent_at=?,attempts=attempts+1,last_error='' WHERE id=?`)
          .run(new Date(clock()).toISOString(),item.id);
      }catch(error){
        // Provider bodies may contain secrets or mailbox details. Persist only a
        // bounded status code; keep the report and retry it with the same key.
        const message=error instanceof Error&&/^provider_(\d{3}|invalid_response)$/.test(error.message)?error.message:'provider_unavailable';
        const delay=Math.min(6*3600_000,60_000*2**Math.min(item.attempts,9));
        if(!closed)db.prepare(`UPDATE ${table} SET attempts=attempts+1,next_attempt_at=?,last_error=? WHERE id=?`)
          .run(new Date(clock()+delay).toISOString(),message,item.id);
      }
    }
  };
  const status=(mailbox:Mailbox)=>({configured:isConfigured(mailbox),recipient:mailbox.recipient||null,
    pending:(db.prepare(`SELECT COUNT(*) AS count FROM ${mailbox.table} WHERE sent_at IS NULL`).get() as {count:number}).count});
  return {
    flush(){if(!running)running=Promise.all(mailboxes.map(deliverPending)).then(()=>{}).finally(()=>{running=null;});return running;},
    status(){return {...status(feedback),suggestions:status(suggestions)};},
    nextDue(){
      return mailboxes.filter(isConfigured).flatMap(({table})=>{
        const {due}=db.prepare(`SELECT MIN(next_attempt_at) AS due FROM ${table} WHERE sent_at IS NULL`).get() as {due:string|null};
        return due?[Date.parse(due)]:[];
      });
    },
    close(){closed=true;}
  };
}
export type PlaceFeedbackMailQueue=ReturnType<typeof createPlaceFeedbackMailQueue>;
