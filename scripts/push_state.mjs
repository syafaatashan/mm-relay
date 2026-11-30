// scripts/push_state.mjs - Dorong state terenkripsi ke repo privat (sekali jalan dari laptop).
// Isi: vault.enc (akun+token) + creds.enc (email|password) + manifest.json (tanpa rahasia).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { encryptJson, resolvePassphrase } from '../src/vault.mjs';

const repo = process.env.MM_STATE_REPO || 'syafaatashan/mm-relay-state';
const dir = process.argv[2] || path.join(process.cwd(), 'data');
const pass = resolvePassphrase();

const vaultPath = path.join(dir, 'vault.enc');
const credPath = process.env.MM_CRED_FILE || 'C:\\Users\\M SYFAFA\'AT ASHAN\\Desktop\\.env';

const vaultBlob = fs.readFileSync(vaultPath, 'utf8');
const credText = fs.readFileSync(credPath, 'utf8');
const credBlob = encryptJson({ v: 1, creds: credText }, pass);

const manifest = {
  updatedAt: new Date().toISOString(),
  note: 'Relay state terenkripsi (scrypt+aes-256-gcm). Passphrase ada di Northflank secret.',
  files: { vault: 'vault.enc', creds: 'creds.enc' },
};

fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
fs.writeFileSync(path.join(dir, 'state', 'vault.enc'), vaultBlob, 'utf8');
fs.writeFileSync(path.join(dir, 'state', 'creds.enc'), credBlob, 'utf8');
fs.writeFileSync(path.join(dir, 'state', 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

const stage = path.join(dir, 'state');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
run('git', ['init', '-q'], stage);
run('git', ['config', 'user.email', 'kiflyr@gmail.com'], stage);
run('git', ['config', 'user.name', 'Muh Syafaat Ashan'], stage);
run('git', ['add', '-A'], stage);
run('git', ['commit', '-q', '-m', 'state relay ' + new Date().toISOString()], stage);
run('git', ['branch', '-M', 'master'], stage);
try { run('git', ['remote', 'remove', 'origin'], stage); } catch { /* belum ada remote */ }
try { run('git', ['remote', 'add', 'origin', 'https://github.com/' + repo + '.git'], stage); } catch {}
run('git', ['push', '-q', '--force', 'origin', 'master'], stage);
console.log('state推到 ' + repo + ' (vault ' + vaultBlob.length + ' B, creds ' + credBlob.length + ' B)');
