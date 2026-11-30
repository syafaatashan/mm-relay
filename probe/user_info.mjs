import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a = accs[1];
const lg = await loginWithPassword(a.email, a.password);
if (!lg.ok) { console.log('login gagal', lg.code, lg.msg); process.exit(1); }
const tok = lg.accessToken;
const ts = Math.floor(Date.now()/1000);
const mk = (body) => ({ 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 Chrome/156.0.0.0', 'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + (body || '')) });
// GET /v1/api/user/info di account.minimax.io dengan header token
const res = await fetch('https://account.minimax.io/v1/api/user/info', { headers: { ...mk(''), token: tok } });
const txt = await res.text();
let j = null; try { j = JSON.parse(txt); } catch {}
const d = (j && j.data) || {};
console.log('info_http=' + res.status);
console.log('keys=' + Object.keys(d).join(','));
console.log('realUserID=' + d.realUserID + ' op_ticket_len=' + String(d.op_ticket||'').length + ' hasToken=' + !!d.token);
console.log('email=' + (d.email||d.mail||''));
console.log('plan=' + JSON.stringify(d.plan_type ?? d.planType ?? d.member_type ?? '') + ' user_id=' + (d.user_id ?? d.userID ?? ''));
