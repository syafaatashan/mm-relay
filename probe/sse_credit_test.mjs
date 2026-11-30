import fs from 'node:fs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('|'); return i>0 ? { email:s.slice(0,i).trim(), password:s.slice(i+1).trim() } : null; }).filter(Boolean);
const a = accs[2];
const lg = await loginWithPassword(a.email, a.password);
if (!lg.ok) { console.log('login fail', lg.code, lg.msg); process.exit(1); }
const tok = lg.accessToken;
const hdr = (b='') => { const ts = String(Math.floor(Date.now()/1000)); return { Authorization:'Bearer '+tok, 'x-timestamp':ts, 'x-signature':md5(ts+SALT+b), Accept:'application/json', 'User-Agent':'Mozilla/5.0 Chrome/156.0.0.0' }; };
const PARAMS = { device_platform:'web', biz_id:'3', app_id:'3001', version_code:'22201', unix:String(Date.now()), timezone_offset:'28800', timezone_id:'Asia/Makassar', lang:'en', sys_language:'en', uuid:'mm-relay', device_id:'mm-relay', os_name:'Windows', browser_name:'chrome', device_memory:'4', cpu_core_num:'8', browser_language:'en-US', browser_platform:'Win32', screen_width:'1280', screen_height:'720', client:'web' };
const q = (o) => new URLSearchParams(o).toString();
const cl = await fetch(CLOUD + '/minimax-cloud/api/v1/signin/claim?' + q(PARAMS), { method:'POST', headers:{...hdr(),'Content-Type':'application/json'}, body:'{}' });
const cj = await cl.json();
console.log('claim_result=', (cj.data||{}).claim_result, 'points=', (cj.data||{}).points);
await new Promise(r=>setTimeout(r,5000));
const cr = await fetch(CLOUD + '/minimax-cloud/api/v1/credit/details?client=desktop', { headers: hdr() });
const cj2 = await cr.json();
console.log('credit=', (cj2.details||[]).reduce((s,x)=>s+Number(x.remaining_amount||0),0));
const ag = await fetch(CLOUD + '/minimax-cloud/api/v1/agent?client=desktop', { headers: hdr() });
const agj = await ag.json();
const agentId = (agj.agents && agj.agents[0] && agj.agents[0].name);
console.log('agentId=', agentId);
const sc = await fetch(CLOUD + '/minimax-cloud/api/v1/agent/' + agentId + '/session?client=desktop', { method:'POST', headers:{...hdr('{}'),'Content-Type':'application/json'}, body: JSON.stringify({title:'relay-e2e2'}) });
const sj = await sc.json();
const sid = sj.session_id ?? sj.sessionId ?? (sj.data||{}).session_id;
console.log('session=', sid ? 'OK' : 'FAIL');
const body = { content: 'Balas dengan satu kata saja: SIAP', sender: { session_id: sid, device_name:'relay', agent_name:'relay', title:'relay' } };
const raw2 = JSON.stringify(body);
const res = await fetch(CLOUD + '/minimax-cloud/api/v1/session/' + sid + '/message?client=desktop', { method:'POST', headers:{...hdr(raw2),'Content-Type':'application/json'}, body: raw2 });
console.log('sse_http=', res.status);
let out='', frames=0;
const dec = new TextDecoder();
for await (const chunk of res.body) {
  const piece = dec.decode(chunk, { stream: true });
  for (const line of piece.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try { const o = JSON.parse(line.slice(5).trim()); frames++;
      if (o.base_resp && Number(o.base_resp.status_code||0)!==0) console.log('BASE_ERR', o.base_resp.status_code, o.base_resp.status_msg);
      if (o.type===6 && o.agent_message_chunk) out += (o.agent_message_chunk.msg_content||'');
      if (o.type===2 && o.agent_message && o.agent_message.role==='assistant') out = o.agent_message.msg_content || out;
    } catch {}
  }
}
console.log('frames=', frames, 'answer=', JSON.stringify(out.trim().slice(0,160)));
