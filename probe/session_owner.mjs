import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const lg=await loginWithPassword(accs[3].email,accs[3].password);
const ts=Math.floor(Date.now()/1000);
const H=(b='')=>({Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(ts),'x-signature':md5(ts+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'});
const ag=await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop',{headers:H()})).json();
const aid=(ag.agents||[]).find(a=>a.agent_role==='mavis')?.name||ag.agents[0].name;
const sc=await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/'+aid+'/session?client=desktop',{method:'POST',headers:{...H(JSON.stringify({title:'own'})),'Content-Type':'application/json'},body:JSON.stringify({title:'own'})})).json();
const sid=sc.session_id;
console.log('created session='+sid);
const g=await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/session/'+sid+'?client=desktop',{headers:H()})).json();
const keys=Object.keys(g||{});
console.log('session keys='+keys.join(','));
for (const k of keys) {
  const v=g[k];
  if (v && typeof v==='object') console.log('  '+k+' = '+JSON.stringify(v).slice(0,300));
  else console.log('  '+k+' = '+String(v).slice(0,120));
}
