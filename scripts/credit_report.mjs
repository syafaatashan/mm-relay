// scripts/credit_report.mjs - Ukur kredit satu akun (default: akun utama).
//
// Pakai:
//   node scripts/credit_report.mjs /data/vault.enc main
//   node scripts/credit_report.mjs /data/vault.enc pool   (ringkas semua pool)
//
// Output: remaining / granted / consumed per akun + rincian tiap kuota.
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vaultFile = process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc');
const want = String(process.argv[3] || 'main').toLowerCase();
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});

function maskEmail(e) {
  const s = String(e || '');
  return s ? s.replace(/^(.{2}).*(@.*)$/, '$1***$2') : '';
}
function findMainEmail() {
  // Sumber akun utama harus sama dengan relay: env > baris file kredensial.
  const envEmail = String(process.env.MM_MAIN_EMAIL || '').trim().toLowerCase();
  if (envEmail) return envEmail;
  const lineNo = Number(process.env.MM_MAIN_CRED_LINE || 0);
  const cands = [process.env.MM_CRED_FILE, '/data/creds.txt', path.join(process.cwd(), 'data', 'creds.txt')].filter(Boolean);
  for (const c of cands) {
    try {
      const lines = fs.readFileSync(c, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
      const l = lines[lineNo > 0 ? lineNo - 1 : 0];
      if (l) {
        const i = l.indexOf('|');
        if (i > 0) return l.slice(0, i).trim().toLowerCase();
      }
    } catch { /* coba berikutnya */ }
  }
  for (const key of Object.keys(vault.data.visitors || {})) {
    if (key.startsWith('main:')) return key.slice(5).toLowerCase();
  }
  return '';
}
const mainEmail = findMainEmail();
const targets = vault.accounts.filter((a) => {
  const e = String(a.email || '').toLowerCase();
  if (want === 'main') return e === mainEmail;
  if (want === 'pool') return e !== mainEmail;
  return e === want;
});
console.log('mode=' + want + ' | akun=' + targets.length + ' | utama=' + maskEmail(mainEmail));

let sumRemain = 0, sumConsumed = 0;
for (const acc of targets) {
  try {
    const raw = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/credit/details', token: acc.accessToken });
    const details = (raw && raw.details) || [];
    const n = (x) => Number(x || 0);
    const remaining = details.reduce((s, d) => s + n(d.remaining_amount), 0);
    const granted = details.reduce((s, d) => s + n(d.granted_amount), 0);
    const consumed = details.reduce((s, d) => s + n(d.consumed_amount), 0);
    sumRemain += remaining; sumConsumed += consumed;
    console.log(acc.id + ' ' + maskEmail(acc.email) + ' remaining=' + remaining.toFixed(3) + ' granted=' + granted.toFixed(3) + ' consumed=' + consumed.toFixed(3) + ' entri=' + details.length + ' status=' + acc.status);
    if (want !== 'pool') {
      for (const d of details) {
        console.log('    - remaining=' + n(d.remaining_amount).toFixed(3) + ' granted=' + n(d.granted_amount).toFixed(3) + ' consumed=' + n(d.consumed_amount).toFixed(3) + ' expire=' + (d.expire_at_ms || 0));
      }
    }
  } catch (e) {
    console.log(acc.id + ' GAGAL: ' + String((e && e.message) || e).slice(0, 140));
  }
}
console.log('TOTAL remaining=' + sumRemain.toFixed(3) + ' consumed=' + sumConsumed.toFixed(3));
