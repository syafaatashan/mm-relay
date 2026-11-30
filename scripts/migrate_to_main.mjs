// scripts/migrate_to_main.mjs - Pindahkan SEMUA percakapan ke akun utama.
//
// Untuk tiap sesi di akun pool:
//   1. baca transkrip pesannya
//   2. buat sesi BARU di akun utama dengan judul yang sama
//   3. simpan transkrip ke vault relay (terenkripsi)
//   4. hapus sesi lama di akun pool
// Hasil: akun utama = pemilik percakapan, akun pool = 0 sesi (hanya pembayar kredit).
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vaultFile = process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc');
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});

function findMainEmail() {
  for (const key of Object.keys(vault.data.visitors || {})) {
    if (key.startsWith('main:')) return key.slice(5).toLowerCase();
  }
  for (const c of [process.env.MM_CRED_FILE, '/data/creds.txt'].filter(Boolean)) {
    try {
      const first = fs.readFileSync(c, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))[0] || '';
      const email = (first.split('|')[0] || '').trim().toLowerCase();
      if (email.includes('@')) return email;
    } catch { /* lanjut */ }
  }
  return '';
}
const mainEmail = findMainEmail();
const mainAcc = vault.accounts.find((a) => String(a.email || '').toLowerCase() === mainEmail);
if (!mainAcc) { console.log('GAGAL: akun utama tidak ditemukan'); process.exit(1); }
console.log('akun utama =', mainEmail.replace(/^(.{2}).*(@.*)$/, '$1***$2'), '| id =', mainAcc.id);

const mainToken = mainAcc.accessToken;
const agMain = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token: mainToken });
const mainAgentId = String((agMain.agents || [])[0]?.name || '');
console.log('agentId akun utama =', mainAgentId);

const dry = process.env.DRY === '1';
let moved = 0, deleted = 0, dropped = 0, failed = 0;

for (const acc of vault.accounts) {
  const email = String(acc.email || '').toLowerCase();
  if (email === mainEmail) continue;                 // sudah milik utama
  if (!acc.accessToken && !acc.refreshToken) continue;
  let token, aid, list;
  try {
    token = acc.accessToken;
    const ag = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token });
    aid = String((ag.agents || [])[0]?.name || '');
    if (!aid) continue;
    const list = [];
    let before = undefined;
    for (let page = 0; page < 30; page++) {
      const q = { limit: 100 };
      if (before) q.before = before;
      const sj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(aid) + '/session', query: q, token });
      const batch = sj.sessions || (sj.data && sj.data.sessions) || [];
      list.push(...batch);
      const more = String(sj.has_more) === 'true';
      if (!more || !sj.next_cursor || !batch.length) break;
      before = sj.next_cursor;
    }
  } catch { continue; }
  for (const s of list) {
    const sid = String(s.session_id ?? s.id ?? '');
    const title = String(s.title || '').trim();
    if (!sid) continue;
    if (!title) { dropped++; if (!dry) { try { await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token }); deleted++; } catch {} } continue; }
    try {
      const mj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/message', query: { limit: 80 }, token });
      const msgs = (mj.messages || (mj.data && mj.data.messages) || []).map((m) => ({
        role: m.role, msg_content: m.msg_content, msg_type: m.msg_type || 1, timestamp: m.timestamp || Date.now(),
      }));
      if (!msgs.length) { dropped++; if (!dry) { try { await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token }); deleted++; } catch {} } continue; }
      if (dry) { moved++; continue; }
      // buat sesi di akun utama dengan judul sama
      const ns = await cloud.call({ method: 'POST', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(mainAgentId) + '/session', body: { title }, token: mainToken });
      const newSid = ns.session_id || (ns.data && ns.data.session_id);
      if (!newSid) { failed++; continue; }
      vault.setTranscript(String(newSid), msgs);
      vault.pinSession(String(newSid), mainAcc.id);
      moved++;
      // hapus sesi lama di pool
      try { await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token }); deleted++; }
      catch { failed++; }
    } catch (e) { failed++; }
  }
}
vault.save();
console.log('dipindah=' + moved + ' dihapus_dari_pool=' + deleted + ' draft_dibuang=' + dropped + ' gagal=' + failed + (dry ? ' (DRY RUN)' : ''));
