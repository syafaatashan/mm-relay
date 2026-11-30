// scripts/clean_pool_sessions.mjs - Hapus semua sesi yang nyangkut di akun POOL.
//
// Aturan: setiap percakapan harus milik akun UTAMA. Sesi scratch di akun pool
// (ditinggalkan karena DELETE gagal / jalur API lama) dihapus di sini.
//
// Pakai: node scripts/clean_pool_sessions.mjs /data/vault.enc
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
  const cands = [process.env.MM_CRED_FILE, '/data/creds.txt', path.join(process.cwd(), 'data', 'creds.txt')].filter(Boolean);
  for (const c of cands) {
    try {
      const first = fs.readFileSync(c, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))[0] || '';
      const email = (first.split('|')[0] || '').trim().toLowerCase();
      if (email.includes('@')) return email;
    } catch { /* coba berikutnya */ }
  }
  return '';
}
const mainEmail = findMainEmail();
console.log('akun utama =', mainEmail.replace(/^(.{2}).*(@.*)$/, '$1***$2') || '(TIDAK TERDETEKSI)');

async function listSessions(token, aid) {
  const list = [];
  let before;
  for (let page = 0; page < 12; page++) {
    const q = { limit: 100 };
    if (before) q.before = before;
    const sj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(aid) + '/session', query: q, token });
    const batch = sj.sessions || (sj.data && sj.data.sessions) || [];
    list.push(...batch);
    const more = String(sj.has_more) === 'true';
    if (!more || !sj.next_cursor || !batch.length) break;
    if (before === sj.next_cursor) break;
    before = sj.next_cursor;
  }
  const uniq = new Map();
  for (const s of list) { const id = String(s.session_id ?? s.id ?? ''); if (id && !uniq.has(id)) uniq.set(id, s); }
  return [...uniq.values()];
}

async function handleAccount(acc) {
  const token = acc.accessToken;
  const ag = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token });
  const aid = String((ag.agents || [])[0]?.name || '');
  if (!aid) return { before: 0, after: 0, deleted: 0, failed: 0 };
  const before = await listSessions(token, aid);
  let deleted = 0, failed = 0;
  for (const s of before) {
    const sid = String(s.session_id ?? s.id ?? '');
    if (!sid) continue;
    try {
      await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token });
      deleted++;
    } catch (e) {
      failed++;
      console.log('  GAGAL hapus ' + sid + ' :: ' + String((e && e.message) || e).slice(0, 120));
    }
  }
  const after = await listSessions(token, aid);
  return { before: before.length, after: after.length, deleted, failed, titles: before.map((s) => String(s.title || '(kosong)').slice(0, 30)) };
}

const targets = vault.accounts.filter((a) => {
  const email = String(a.email || '').toLowerCase();
  return !(mainEmail && email === mainEmail);
});
console.log('akun pool diperiksa = ' + targets.length);

let totalBefore = 0, totalAfter = 0, totalDeleted = 0, totalFailed = 0;
const CONCURRENCY = 6;
let cursor = 0;
async function worker() {
  for (;;) {
    const i = cursor++;
    if (i >= targets.length) return;
    const acc = targets[i];
    try {
      const r = await handleAccount(acc);
      totalBefore += r.before; totalAfter += r.after; totalDeleted += r.deleted; totalFailed += r.failed;
      if (r.before) {
        console.log('  ' + acc.id + ' sebelum=' + r.before + ' dihapus=' + r.deleted + ' gagal=' + r.failed + ' sesudah=' + r.after + ' :: ' + r.titles.join(' | '));
      }
    } catch (e) {
      console.log('  ' + acc.id + ' GAGAL dicek: ' + String((e && e.message) || e).slice(0, 100));
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

console.log('RINGKASAN: sesi pool sebelum=' + totalBefore + ' dihapus=' + totalDeleted + ' gagal=' + totalFailed + ' sesudah=' + totalAfter);
console.log(totalAfter === 0 ? 'PASS: akun pool 0 sesi' : 'MASIH ADA SESI DI POOL: ' + totalAfter);
