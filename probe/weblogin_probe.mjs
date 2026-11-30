import fs from 'node:fs';
import { webLogin } from '../src/weblogin.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a = accs[3];
const r = await webLogin(a.email, a.password);
console.log('ok=' + r.ok + ' err=' + (r.error||''));
if (r.ok) {
  console.log('token_len=' + r.token.length + ' prefix=' + r.token.slice(0,6));
  console.log('info_status=' + r.infoStatus + ' via=' + r.infoAuth);
  console.log('userDetail=' + JSON.stringify(r.userDetail).slice(0, 300));
  console.log('userInfo_keys=' + (r.userInfo ? Object.keys(r.userInfo).join(',') : 'none'));
  if (r.userInfo && r.userInfo.userInfo) {
    const u = r.userInfo.userInfo;
    console.log('nested keys=' + Object.keys(u).join(','));
    for (const k of Object.keys(u)) {
      const v = u[k];
      const s = typeof v === 'string' ? (v.length > 30 ? v.slice(0, 10) + '…(len ' + v.length + ')' : v) : JSON.stringify(v).slice(0, 90);
      console.log('  ' + k + ' = ' + s);
    }
  }
  if (r.userInfo && r.userInfo.relation) console.log('relation=' + JSON.stringify(r.userInfo.relation).slice(0, 200));
  try { const pl = JSON.parse(Buffer.from(r.token.split('.')[1], 'base64url').toString()); console.log('jwt_payload=' + JSON.stringify(pl).slice(0, 300)); } catch (e) { console.log('jwt decode gagal'); }
}
