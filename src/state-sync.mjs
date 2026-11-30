// src/state-sync.mjs - Sinkronisasi state relay dengan repo privat (GitHub).
//
// POLA: repo privat = sumber state terenkripsi.
//   - BOOT  : tarik vault.enc + creds.enc -> dipakai runtime di container.
//   - ROTASI: setelah refresh token, dorong vault baru kembali ke repo.
//
// Kenapa bukan persistent volume: state harus tetap ada walau container di-redeploy,
// dan hanya SATU refresher boleh punya refresh token (aturan vendor MiniMax).
// Pull di boot + push setelah rotasi = pola push/pull yang sama seperti vault
// token pool di skill ashan-minimax-api.
import fs from 'node:fs';
import path from 'node:path';
import { encryptJson, decryptJson } from './vault.mjs';

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';

function ghHeaders(token) {
  return {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'mm-relay',
  };
}

async function rawGet(repo, file, token) {
  const res = await fetch(RAW + '/' + repo + '/master/' + file, { headers: ghHeaders(token) });
  if (!res.ok) throw new Error('raw ' + file + ' HTTP ' + res.status);
  return res.text();
}

async function apiPut(repo, file, content, token, message) {
  const headers = { ...ghHeaders(token), 'Content-Type': 'application/json' };
  const cur = await fetch(API + '/repos/' + repo + '/contents/' + file, { headers });
  let sha = '';
  if (cur.ok) {
    const j = await cur.json();
    sha = (j && j.sha) || '';
  } else if (cur.status !== 404) {
    throw new Error('get sha ' + file + ' HTTP ' + cur.status);
  }
  const body = { message: message || ('update ' + file + ' ' + new Date().toISOString()), content: Buffer.from(content, 'utf8').toString('base64'), branch: 'master' };
  if (sha) body.sha = sha;
  const res = await fetch(API + '/repos/' + repo + '/contents/' + file, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!res.ok) {
    const t = await res.text();
    throw new Error('put ' + file + ' HTTP ' + res.status + ' ' + t.slice(0, 160));
  }
  return true;
}

export class StateSync {
  constructor(opts) {
    this.repo = opts.repo || process.env.MM_STATE_REPO || '';
    this.token = opts.token || process.env.GH_TOKEN || '';
    this.dataDir = opts.dataDir || process.env.MM_DATA_DIR || '/data';
    this.vaultFile = opts.vaultFile || path.join(this.dataDir, 'vault.enc');
    this.credsFile = opts.credsFile || path.join(this.dataDir, 'creds.txt');
    this.passphrase = opts.passphrase || '';
    this.log = opts.log || (() => {});
    this.enabled = !!(this.repo && this.token);
  }

  async pull() {
    if (!this.enabled) { this.log('state-sync: nonaktif (repo/token kosong)'); return false; }
    try {
      const vaultBlob = await rawGet(this.repo, 'vault.enc', this.token);
      let credsBlob = '';
      try { credsBlob = await rawGet(this.repo, 'creds.enc', this.token); } catch { /* opsional */ }
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.vaultFile, vaultBlob, 'utf8');
      if (credsBlob) {
        const dec = decryptJson(credsBlob, this.passphrase);
        fs.writeFileSync(this.credsFile, String(dec.creds || ''), 'utf8');
      }
      this.log('state-sync: state ditarik dari ' + this.repo);
      return true;
    } catch (e) {
      this.log('state-sync pull gagal: ' + String(e.message || e).slice(0, 160));
      return false;
    }
  }

  // Dorong vault terbaru (rotasi refresh token) + creds.
  async push(vaultBlob) {
    if (!this.enabled) return false;
    try {
      const blob = vaultBlob || (fs.existsSync(this.vaultFile) ? fs.readFileSync(this.vaultFile, 'utf8') : '');
      if (!blob) return false;
      await apiPut(this.repo, 'vault.enc', blob, this.token, 'vault ' + new Date().toISOString());
      if (fs.existsSync(this.credsFile)) {
        const creds = fs.readFileSync(this.credsFile, 'utf8');
        const enc = encryptJson({ v: 1, creds }, this.passphrase);
        await apiPut(this.repo, 'creds.enc', enc, this.token, 'creds ' + new Date().toISOString());
      }
      this.log('state-sync: state didorong ke ' + this.repo);
      return true;
    } catch (e) {
      this.log('state-sync push gagal: ' + String(e.message || e).slice(0, 160));
      return false;
    }
  }
}
