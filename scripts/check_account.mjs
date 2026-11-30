// scripts/check_account.mjs - Cek apakah sebuah akun bisa dipakai sebagai akun utama.
//
// Uji: login (email|password dari file kredensial) -> agent id -> kredit.
// Dipakai sebelum memindahkan akun utama ke akun di luar pool.
//
// Pakai: node scripts/check_account.mjs <file-kredensial> <baris1> [baris2 ...]
import fs from 'node:fs';
import { loginWithPassword } from '../src/oauth.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const file = process.argv[2];
const cloud = new MiniMaxCloud({});
const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
for (const idx of process.argv.slice(3).map(Number)) {
  const l = lines[idx - 1];
  if (!l) { console.log('baris ' + idx + ': TIDAK ADA'); continue; }
  const i = l.indexOf('|');
  const email = l.slice(0, i).trim();
  const password = l.slice(i + 1).trim();
  try {
    const r = await loginWithPassword(email, password);
    if (!r.ok) { console.log('baris ' + idx + ' (' + email.slice(0, 3) + '): LOGIN GAGAL ' + r.code + ' ' + r.msg); continue; }
    const tok = r.accessToken;
    const ag = await cloud.resolveAgentId(tok);
    const cr = await cloud.credit(tok);
    console.log('baris ' + idx + ' (' + email.slice(0, 4) + '***) login=OK agent=' + (ag && ag.agentId ? ag.agentId : 'TIDAK ADA') + ' kredit=' + (cr && cr.remaining));
  } catch (e) {
    console.log('baris ' + idx + ' (' + email.slice(0, 4) + '***) ERROR: ' + String((e && e.message) || e).slice(0, 120));
  }
}