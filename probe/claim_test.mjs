import fs from 'node:fs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0,i).trim(), password: s.slice(i+1).trim() } : null; }).filter(Boolean);
const a = accs[1];
const lg = await loginWithPassword(a.email, a.password);
if (!lg.ok) { console.log('login fail', lg.code, lg.msg); process.exit(1); }
const tok = lg.accessToken;
const hdr = (b='') => { const ts = String(Math.floor(Date.now()/1000)); return { Authorization:'Bearer '+tok, 'x-timestamp':ts, 'x-signature':md5(ts+SALT+b), Accept:'application/json', 'User-Agent':'Mozilla/5.0 Chrome/156.0.0.0' }; };
const PARAMS = () => ({
  device_platform:'web', biz_id:'3', app_id:'3001', version_code:'22201',
  unix:String(Date.now()), timezone_offset:'28800', timezone_id:'Asia/Makassar',
  lang:'en', sys_language:'en', uuid:'mm-relay', device_id:'mm-relay',
  os_name:'Windows', browser_name:'chrome', device_memory:'4', cpu_core_num:'8',
  browser_language:'en-US', browser_platform:'Win32', screen_width:'1280', screen_height:'720', client:'web',
});
const q = (o) => new URLSearchParams(o).toString();
const st = await fetch(CLOUD + '/minimax-cloud/api/v1/signin/status?' + q(PARAMS()), { headers: hdr() });
const sj = await st.json();
const days = (sj.data && sj.data.days) || [];
const today = days.find(d => d.is_today) || null;
console.log('status http=' + st.status + ' today=' + JSON.stringify(today));
const cl = await fetch(CLOUD + '/minimax-cloud/api/v1/signin/claim?' + q(PARAMS()), { method:'POST', headers: { ...hdr(), 'Content-Type':'application/json' }, body: JSON.stringify({}) });
const cj = await cl.json();
console.log('claim http=' + cl.status + ' body=' + JSON.stringify(cj).slice(0, 400));
await new Promise(r => setTimeout(r, 6000));
const cr = await fetch(CLOUD + '/minimax-cloud/api/v1/credit/details?client=desktop', { headers: hdr() });
const cj2 = await cr.json();
const det = cj2.details || [];
console.log('credit http=' + cr.status + ' remaining=' + det.reduce((s,x)=>s+Number(x.remaining_amount||0),0) + ' entries=' + JSON.stringify(det).slice(0,300));
