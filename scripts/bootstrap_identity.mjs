// scripts/bootstrap_identity.mjs - Daftarkan akun pool yang memegang riwayat ke
// identitas utama, supaya sidebar menampirkan SEMUA percakapan (digabung).
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vault = new Vault({ file: process.argv[2], passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const raw = fs.readFileSync(process.env.MM_CRED_FILE, 'utf8');
const mainEmail = raw.split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !s.startsWith('#'))[0].split('|')[0].trim();
const key = 'main:' + mainEmail.toLowerCase();
console.log('identitas =', key.replace(/^(.{6}).*(@.*)$/,'$1***$2'));

// Cari akun pool dengan sesi terbaru
const scored = [];
for (const acc of vault.accounts) {
  if (!acc.accessToken && !acc.refreshToken) continue;
  try {
    const token = acc.accessToken;
    const ag = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent', query:{client:'desktop'}, token });
    const aid = String((ag.agents||[])[0].name);
    const sj = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent/'+aid+'/session', query:{limit:50}, token });
    const list = sj.sessions || (sj.data && sj.data.sessions) || [];
    if (!list.length) continue;
    const latest = Math.max(...list.map(s => Number(s.updated_at || s.created_at || 0)));
    const named = list.filter(s => String(s.title||'').trim()).length;
    scored.push({ id: acc.id, latest, total: list.length, named });
  } catch { /* skip */ }
}
scored.sort((a,b) => b.latest - a.latest);
console.log('akun dengan sesi:', scored.length);
for (const s of scored.slice(0, 12)) console.log('  ' + s.id + ' total=' + s.total + ' bernama=' + s.named + ' terbaru=' + new Date(s.latest).toISOString());

const pick = scored.slice(0, 12).map(s => s.id);
const rec = vault.data.visitors[key] || { accountId: pick[0] || '', accounts: [], at: Date.now() };
rec.accounts = Array.from(new Set([...(rec.accounts||[]), ...pick]));
rec.accountId = rec.accountId || pick[0];
rec.at = Date.now();
vault.data.visitors[key] = rec;
vault.save();
console.log('identitas utama -> ' + rec.accounts.length + ' akun, payer=' + rec.accountId);
