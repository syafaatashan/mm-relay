import fs from 'node:fs';
import { loginWithPassword } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0, i).trim(), password: s.slice(i + 1).trim() } : null; })
  .filter(Boolean);
const N = Number(process.env.N || 6);
const res = [];
for (let i = 0; i < N; i++) {
  const a = accs[i];
  const t0 = Date.now();
  const r = await loginWithPassword(a.email, a.password);
  res.push({ i, email: a.email.slice(0, 3) + '***', ok: r.ok, code: r.code, msg: r.msg, hasRefresh: !!r.refreshToken, ms: Date.now() - t0 });
  console.log(JSON.stringify(res[res.length - 1]));
}
const okCount = res.filter(r => r.ok).length;
console.log('SUMMARY ok=' + okCount + '/' + N);
