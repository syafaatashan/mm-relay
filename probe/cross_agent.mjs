import fs from 'node:fs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a = accs[7], b = accs[8];
const la = await loginWithPassword(a.email, a.password);
const lb = await loginWithPassword(b.email, b.password);
if (!la.ok || !lb.ok) { console.log('login gagal', la.code, lb.code); process.exit(1); }
const hdr=(tok,b='')=>{const ts=String(Math.floor(Date.now()/1000));return{Authorization:'Bearer '+tok,'x-timestamp':ts,'x-signature':md5(ts+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'};};
const get = async (tok,p)=>{const r=await fetch(CLOUD+p+(p.includes('?')?'&':'?')+'client=desktop',{headers:hdr(tok)});return {status:r.status, j:await r.json()};};
const post = async (tok,p,body)=>{const raw2=JSON.stringify(body);const r=await fetch(CLOUD+p+'?client=desktop',{method:'POST',headers:{...hdr(tok,raw2),'Content-Type':'application/json'},body:raw2});const t=await r.text();let j=null;try{j=JSON.parse(t)}catch{};return {status:r.status,j,t:t.slice(0,200)};};
const agA = await get(la.accessToken,'/minimax-cloud/api/v1/agent');
const agB = await get(lb.accessToken,'/minimax-cloud/api/v1/agent');
const idA = agA.j.agents[0].name, idB = agB.j.agents[0].name;
console.log('agentIdA=' + idA + ' agentIdB=' + idB + ' sama=' + (idA===idB));
// coba buat sesi di akun B memakai agentId milik akun A
const cross = await post(lb.accessToken,'/minimax-cloud/api/v1/agent/'+idA+'/session',{title:'cross-test'});
console.log('cross_agentId status=' + cross.status + ' body=' + JSON.stringify(cross.j||cross.t).slice(0,220));
if (cross.j && cross.j.session_id) {
  const msg = await post(lb.accessToken,'/minimax-cloud/api/v1/session/'+cross.j.session_id+'/message',{content:'halo',sender:{session_id:cross.j.session_id,device_name:'x',agent_name:'mavis',title:'t'}});
  console.log('message status=' + msg.status + ' body=' + JSON.stringify(msg.j||msg.t).slice(0,220));
}
