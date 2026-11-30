import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a=accs[3];
const lg=await loginWithPassword(a.email,a.password);
const ts=Math.floor(Date.now()/1000);
const H=(extra={},body='')=>({Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(ts),'x-signature':md5(ts+SALT+body),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0',...extra});
// agent id milik akun ini
const ag=await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop',{headers:H()});
const aj=await ag.json();
const aid=(aj.agents||[]).find(a=>a.agent_role==='mavis')?.name || aj.agents[0].name;
console.log('agentId='+aid+' agents='+(aj.agents||[]).length);
// T1: create session HANYA Bearer (tanpa param token)
const t1=await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/'+aid+'/session?client=desktop',{method:'POST',headers:H({},JSON.stringify({title:'t1'})),body:JSON.stringify({title:'t1'})});
const t1b=await t1.text();
console.log('T1 bearer-only status='+t1.status+' body='+t1b.slice(0,220));
// T2: tanpa client=desktop
const t2=await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/'+aid+'/session',{method:'POST',headers:H({},JSON.stringify({title:'t2'})),body:JSON.stringify({title:'t2'})});
console.log('T2 no-client status='+t2.status+' body='+(await t2.text()).slice(0,220));
