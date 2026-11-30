import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vaultFile = process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc');
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});

// --- tentukan akun utama ---
function findMainEmail() {
  // Sumber akun utama harus sama dengan relay: env > baris file kredensial.
  const envEmail = String(process.env.MM_MAIN_EMAIL || '').trim().toLowerCase();
  if (envEmail) return envEmail;
  const lineNo = Number(process.env.MM_MAIN_CRED_LINE || 0);
  const cands = [process.env.MM_CRED_FILE, '/data/creds.txt', path.join(process.cwd(), 'data', 'creds.txt')].filter(Boolean);
  for (const c of cands) {
    try {
      const lines = fs.readFileSync(c, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
      const idx = lineNo > 0 ? lineNo - 1 : 0;
      const l = lines[idx];
      if (l) {
        const i = l.indexOf('|');
        if (i > 0) return l.slice(0, i).trim().toLowerCase();
      }
    } catch { /* coba berikutnya */ }
  }
  // fallback: peta visitors di vault: kunci 'main:<email>'
  for (const key of Object.keys(vault.data.visitors || {})) {
    if (key.startsWith('main:')) return key.slice(5).toLowerCase();
  }
  return '';
}
const mainEmail = findMainEmail();
console.log('akun utama =', mainEmail.replace(/^(.{2}).*(@.*)$/, '$1***$2') || '(TIDAK TERDETEKSI)');

const perAccount = [];
let mainSessions = 0, poolSessions = 0, mainCredit = null, errAccounts = 0;
// Akun yang dikecualikan (akun utama lama): bek u, bukan payer.
const excludedEmails = new Set(String(process.env.MM_EXCLUDE_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
let frozenSessions = 0;
for (const acc of vault.accounts) {
  const email = String(acc.email || '').toLowerCase();
  const isMain = !!mainEmail && email === mainEmail;
  const isFrozen = !isMain && excludedEmails.has(email);
  try {
    const token = acc.accessToken;
    const ag = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token });
    const aid = String((ag.agents || [])[0]?.name || '');
    if (!aid) continue;
    // PAGINASI: limit 100 saja tidak cukup (akun utama bisa punya >100 sesi).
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
      if (before === sj.next_cursor) break;      // guard: cursor tidak maju
      before = sj.next_cursor;
    }
    // dedupe: pagination bisa mengulang halaman yang sama
    const uniq = new Map();
    for (const s of list) { const id = String(s.session_id ?? s.id ?? ''); if (id && !uniq.has(id)) uniq.set(id, s); }
    list.length = 0; list.push(...uniq.values());
    const titled = list.filter((s) => String(s.title || '').trim()).length;
    if (isMain) { mainSessions += list.length; try { const c = await cloud.credit(token); mainCredit = c.remaining; } catch {} }
    else if (isFrozen) { frozenSessions += list.length; }
    else { poolSessions += list.length; }
    if (list.length) perAccount.push({ id: acc.id, main: isMain, frozen: isFrozen, total: list.length, titled, sample: list.slice(0, 3).map((s) => String(s.title || '(kosong)').slice(0, 26)) });
  } catch (e) { errAccounts++; }
}
perAccount.sort((a, b) => b.total - a.total);
console.log('\n--- akun dengan sesi ---');
for (const p of perAccount.slice(0, 20)) console.log('  ' + p.id + (p.main ? ' [UTAMA]' : p.frozen ? ' [BEKU]' : ' [pool]') + ' total=' + p.total + ' bernama=' + p.titled + ' :: ' + p.sample.join(' | '));
console.log('\nHASIL: sesi di akun utama = ' + mainSessions + ' | sesi di akun pool payer = ' + poolSessions + ' | sesi di akun beku = ' + frozenSessions + ' | akun gagal dicek = ' + errAccounts);
console.log('kredit akun utama sekarang = ' + mainCredit);
console.log(mainSessions > 0 && poolSessions === 0
  ? 'PASS: percakapan aktif hanya di akun utama; pool payer 0 sesi'
  : 'PERLU TINDAKAN: ' + poolSessions + ' sesi masih di akun pool payer');
