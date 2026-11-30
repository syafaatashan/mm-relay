import fs from 'node:fs';
import { webLogin } from '../src/weblogin.mjs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const acc = accs[9];
const lg = await loginWithPassword(acc.email, acc.password);
const wl = await webLogin(acc.email, acc.password);
const ts2 = Math.floor(Date.now()/1000);
const q2 = 'device_platform=web&biz_id=3&app_id=3001&version_code=22201&unix='+(ts2*1000)+'&timezone_offset=28800&lang=en&sys_language=en&client=web&token='+encodeURIComponent(wl.token);
const info = await (await fetch('https://account.minimax.io/v1/api/user/info?'+q2, { headers:{ 'x-timestamp':String(ts2),'x-signature':md5(ts2+SALT+''),'User-Agent':'Mozilla/5.0 Chrome/156.0.0.0' } })).json();
const realUserID = (info.data && (info.data.realUserID ?? info.data.userInfo?.realUserID)) || 0;
console.log('realUserID =', realUserID, '| jwt len =', (wl.token||'').length);

const H=(b='',extra={})=>({Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(Math.floor(Date.now()/1000)),'x-signature':md5(Math.floor(Date.now()/1000)+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0',...extra});

async function run(label, extraParams) {
  const ag = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop',{headers:H()})).json();
  const aid = (ag.agents||[]).find(a=>a.agent_role==='mavis')?.name||(ag.agents||[])[0].name;
  const q = 'client=desktop' + (extraParams ? '&' + extraParams : '');
  const createBody = JSON.stringify({model:{provider_id:'minimax',model_id:'MiniMax-M3.1-Flash',reasoning:true,context_limit:512000}});
  const sc = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/'+aid+'/session?'+q, { method:'POST', headers:{...H(createBody),'Content-Type':'application/json'}, body: createBody })).json();
  const sid = sc.session_id;
  if (!sid) { console.log(label + ' -> create gagal ' + JSON.stringify(sc).slice(0,120)); return; }
  const body = JSON.stringify({ content: 'Buat ringkasan satu kalimat tentang UJI', model:{provider_id:'minimax',model_id:'MiniMax-M3.1-Flash',reasoning:true,context_limit:512000} });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch('https://agent-stream.minimax.io/minimax-cloud/api/v1/session/'+sid+'/message?'+q, { method:'POST', headers:{...H(body),'Content-Type':'application/json',Accept:'text/event-stream'}, body, signal: ctrl.signal });
    const reader = res.body.getReader();
    while (true) { const { done } = await reader.read(); if (done) break; }
  } catch (e) { /* timeout */ }
  clearTimeout(timer);
  await new Promise(r=>setTimeout(r,3500));
  const g = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/session/'+sid+'?client=desktop',{headers:H()})).json();
  const s = g.session || {};
  console.log(label);
  console.log('   judul=' + JSON.stringify(s.title) + ' (len ' + (s.title||'').length + ')');
}

const dev = 'device_id=60557883&uuid=4045bd09-939e-4266-bdfc-1dcaf8a7fda3';
await run('A. tanpa user_id (kondisi relay skrg)', '');
await run('B. user_id saja', 'user_id='+realUserID);
await run('C. user_id + device_id + uuid', 'user_id='+realUserID+'&'+dev);
await run('D. params lengkap + token', 'user_id='+realUserID+'&'+dev+'&token='+encodeURIComponent(wl.token));
