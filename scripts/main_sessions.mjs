// scripts/main_sessions.mjs - Daftar sesi yang ADA di akun utama di sisi vendor.
//
// Fungsi: cari sesi yang dibuat LANGSUNG di akun utama (bukan lewat relay).
// Suchi sesi ikut memakai kredit akun utama -> sumber kebocoran kredit.
//
// Pakai: node scripts/main_sessions.mjs /data/vault.enc
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vaultFile = process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc');
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});

function maskEmail(e) {
  const s = String(e || '');
  return s ? s.replace(/^(.{2}).*(@.*)$/, '$1***$2') : '';
}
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
const acc = vault.accounts.find((a) => String(a.email || '').toLowerCase() === mainEmail);
if (!acc) { console.log('akun utama tidak ada di vault'); process.exit(1); }

// Sesi yang dikenal relay: pin di vault + transkrip di vault.
const known = new Set([...Object.keys(vault.data.sessions || {}), ...Object.keys(vault.data.transcripts || {})]);

const list = [];
let before;
for (let page = 0; page < 12; page++) {
  const q = { limit: 100 };
  if (before) q.before = before;
  const sj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(acc.agentId || '') + '/session', query: q, token: acc.accessToken });
  const batch = sj.sessions || (sj.data && sj.data.sessions) || [];
  list.push(...batch);
  const more = String(sj.has_more) === 'true';
  if (!more || !sj.next_cursor || !batch.length) break;
  if (before === sj.next_cursor) break;
  before = sj.next_cursor;
}
const uniq = new Map();
for (const s of list) { const id = String(s.session_id ?? s.id ?? ''); if (id && !uniq.has(id)) uniq.set(id, s); }
const all = [...uniq.values()];
const foreign = all.filter((s) => !known.has(String(s.session_id ?? s.id ?? '')));

console.log('akun utama = ' + maskEmail(mainEmail) + ' | total sesi vendor = ' + all.length + ' | dikenal relay = ' + (all.length - foreign.length) + ' | ASING (dibuat di luar relay) = ' + foreign.length);
console.log('');
console.log('--- 15 sesi asing terbaru ((sorted by waktu) ---');
const ts = (s) => Number(s.update_time || s.updateTime || s.create_time || s.createTime || 0);
foreign.sort((a, b) => ts(b) - ts(a));
for (const s of foreign.slice(0, 15)) {
  const t = ts(s);
  const d = t ? new Date(t > 1e12 ? t : t * 1000).toISOString() : '?';
  console.log('  ' + d + '  ' + String(s.session_id ?? s.id).slice(0, 24) + '  ' + String(s.title || '(tanpa judul)').slice(0, 60));
}
