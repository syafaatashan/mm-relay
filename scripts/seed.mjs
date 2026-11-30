// scripts/seed.mjs - Isi pool akun relay lewat login email+password.
// Pakai: node scripts/seed.mjs --cred <file> --limit 20 --workers 4
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';
import { Pool } from '../src/pool.mjs';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return (v && !v.startsWith('--')) ? v : true;
}
const log = (m) => process.stdout.write('[' + new Date().toISOString() + '] ' + m + '\n');

const vaultFile = arg('vault', process.env.MM_VAULT_FILE || path.join(process.cwd(), 'data', 'vault.enc'));
const credFile = arg('cred', process.env.MM_CRED_FILE || '');
const limit = Number(arg('limit', 0));
const workers = Number(arg('workers', 4));
const claim = !!arg('claim', false);
const mode = String(arg('mode', 'login'));

const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({ log });
const pool = new Pool({ vault, cloud, log, lockFile: process.env.MM_REFRESH_LOCK || path.join(path.dirname(vaultFile), 'refresh.lock') });

log('mode=' + mode + ' vault=' + vaultFile + ' akun_ada=' + vault.accounts.length);

if (mode === 'login') {
  if (!credFile) { log('ERROR: --cred wajib'); process.exit(1); }
  const stats = await pool.loginFromFile(credFile, { limit, workers, skipExisting: arg('relogin', false) !== true });
  log('login selesai: ' + JSON.stringify(stats));
  vault.save();
} else if (mode === 'checkin') {
  const stats = await pool.claimAll({ limit, workers });
  log('checkin selesai: ' + JSON.stringify(stats));
  vault.save();
} else if (mode === 'status') {
  log('status: ' + JSON.stringify(pool.status()));
} else if (mode === 'credit') {
  let idx = 0;
  const list = vault.accounts.slice(0, limit || undefined);
  const worker = async () => {
    for (;;) {
      const i = idx++;
      if (i >= list.length) return;
      try {
        const c = await pool.creditFor(list[i]);
        log('credit ' + list[i].id + ' = ' + c.remaining + ' (granted ' + c.granted + ')');
      } catch (e) {
        log('credit ' + list[i].id + ' GAGAL: ' + String(e.message || e).slice(0, 120));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, list.length)) }, worker));
  vault.save();
}
log('selesai');
process.exit(0);
