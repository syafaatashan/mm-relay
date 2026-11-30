// Uji: kredit akun utama BEKU; semua biaya oleh akun lain.
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';
import { webLogin } from '../src/weblogin.mjs';

const vault = new Vault({ file: process.argv[2], passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const raw = fs.readFileSync(process.env.MM_CRED_FILE, 'utf8');
const firstLine = raw.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))[0];
const mainEmail = firstLine.split('|')[0].trim();
const main = vault.accounts.find(a => String(a.email||'').toLowerCase() === mainEmail.toLowerCase());
console.log('akun utama =', mainEmail.replace(/^(.{2}).*(@.*)$/,'$1***$2'), '| id=', main.id);

const creditOf = async (acc) => {
  const c = await cloud.credit(acc.accessToken);
  return c.remaining;
};
const before = await creditOf(main);
console.log('kredit akun utama SEBELUM =', before);

// 1) check-in tidak boleh menyentuh akun utama
const rl = await fetch('http://127.0.0.1:8788/ops/checkin', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
const cj = await rl.json();
console.log('check-in stats =', JSON.stringify(cj));

// 2) jalankan percakapan lewat relay (identitas = akun utama, payer = pool)
const jar = {};
const call = async (path, opts={}) => {
  const headers = Object.assign({ 'Content-Type':'application/json' }, opts.headers||{});
  if (jar.cookie) headers.Cookie = jar.cookie;
  const res = await fetch('http://127.0.0.1:8788'+path, Object.assign({}, opts, { headers }));
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const s of sc) { const kv = s.split(';')[0]; const i = kv.indexOf('='); if (i>0 && kv.slice(0,i).trim()==='mm_visitor') jar.cookie = kv.slice(0,i).trim()+'='+kv.slice(i+1).trim(); }
  return res;
};
const agRes = await call('/minimax-cloud/api/v1/agent?client=desktop');
const ag = await agRes.json();
const aid = (ag.agents||[]).find(a=>a.agent_role==='mavis')?.name || (ag.agents||[])[0].name;
const scRes = await call('/minimax-cloud/api/v1/agent/'+aid+'/session?client=desktop', { method:'POST', body: JSON.stringify({ model:{provider_id:'minimax',model_id:'MiniMax-M3.1-Flash',reasoning:true,context_limit:512000} }) });
const sc = await scRes.json();
console.log('sesi dibuat =', sc.session_id, '| akun payer =', scRes.headers.get('x-mm-account'));
const msgRes = await call('/minimax-cloud/api/v1/session/'+sc.session_id+'/message?client=desktop', { method:'POST', headers:{ Accept:'text/event-stream' }, body: JSON.stringify({ content:'Sebutkan satu kata: UJI', model:{provider_id:'minimax',model_id:'MiniMax-M3.1-Flash',reasoning:true,context_limit:512000} }) });
console.log('pesan -> http=' + msgRes.status + ' | akun payer = ' + msgRes.headers.get('x-mm-account'));
// habiskan stream
const reader = msgRes.body.getReader();
const timer = setTimeout(()=>reader.cancel().catch(()=>{}), 20000);
try { while (true) { const { done } = await reader.read(); if (done) break; } } catch {}
clearTimeout(timer);

const after = await creditOf(main);
console.log('kredit akun utama SESUDAH =', after, '| berubah?', (before - after).toFixed(3));
console.log('payer === akun utama?', (msgRes.headers.get('x-mm-account') === main.id) ? 'YA (BAHAYA)' : 'tidak (benar)');
