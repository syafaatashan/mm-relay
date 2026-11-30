import fs from 'node:fs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
// ambil akun yang BELUM diklaim (cari yang credit-nya nol): pakai akun index berbeda
const a = accs[5];
const lg = await loginWithPassword(a.email, a.password);
console.log('login ok=', lg.ok);
const tok = lg.accessToken;
const hdr=(b='')=>{const ts=String(Math.floor(Date.now()/1000));return{Authorization:'Bearer '+tok,'x-timestamp':ts,'x-signature':md5(ts+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'};};
const cr = await fetch(CLOUD+'/minimax-cloud/api/v1/credit/details?client=desktop',{headers:hdr()});
const cj = await cr.json();
console.log('credit_before=', (cj.details||[]).reduce((s,x)=>s+Number(x.remaining_amount||0),0));
const ag = await fetch(CLOUD+'/minimax-cloud/api/v1/agent?client=desktop',{headers:hdr()});
const agj = await ag.json();
const agentId = agj.agents[0].name;
const sc = await fetch(CLOUD+'/minimax-cloud/api/v1/agent/'+agentId+'/session?client=desktop',{method:'POST',headers:{...hdr('{}'),'Content-Type':'application/json'},body:JSON.stringify({title:'nofail'})});
const sj = await sc.json();
const sid = sj.session_id ?? (sj.data||{}).session_id;
const body={content:'Halo, jawab singkat',sender:{session_id:sid,device_name:'relay',agent_name:'relay',title:'relay'}};
const raw2=JSON.stringify(body);
const res = await fetch(CLOUD+'/minimax-cloud/api/v1/session/'+sid+'/message?client=desktop',{method:'POST',headers:{...hdr(raw2),'Content-Type':'application/json','Accept':'text/event-stream'},body:raw2});
console.log('sse_http=', res.status);
let n=0;
const dec=new TextDecoder();
for await (const chunk of res.body) {
  const piece = dec.decode(chunk,{stream:true});
  for (const line of piece.split('\n')) {
    if (!line.startsWith('data:')) continue;
    n++;
    console.log('FRAME' + n + ' ' + line.slice(0, 320));
    if (n >= 12) { console.log('...potong'); process.exit(0); }
  }
}
