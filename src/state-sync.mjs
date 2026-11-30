// src/state-sync.mjs - Sinkronisasi state relay lewat git+SSH ke repo privat.
//
// POLA: repo privat = sumber state terenkripsi.
//   - BOOT   : tarik vault.enc + creds.enc (scrypt+aes-256-gcm) -> dipakai runtime.
//   - ROTASI : setelah refresh token, dorong vault baru kembali ke repo.
//
// Akses pakai DEPLOY KEY SSH (hanya 1 repo, bukan token GitHub谱-wide),
// jadi kredensial di cloud sempit sekali.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { encryptJson, decryptJson, vaultUpdatedAt } from './vault.mjs';

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, opts));
}

export class StateSync {
  constructor(opts) {
    this.repo = opts.repo || process.env.MM_STATE_REPO || 'syafaatashan/mm-relay-state';
    this.branch = opts.branch || 'master';
    this.dataDir = opts.dataDir || process.env.MM_DATA_DIR || '/data';
    this.stateDir = opts.stateDir || path.join(this.dataDir, 'state');
    this.vaultFile = opts.vaultFile || path.join(this.dataDir, 'vault.enc');
    this.credsFile = opts.credsFile || path.join(this.dataDir, 'creds.txt');
    this.keyFile = opts.keyFile || path.join(this.dataDir, 'state_key');
    this.passphrase = opts.passphrase || '';
    this.log = opts.log || (() => {});
    this.enabled = !!this.repo && fs.existsSync(this.keyFile);
  }

  gitEnv() {
    return Object.assign({}, process.env, {
      GIT_SSH_COMMAND: 'ssh -i ' + this.keyFile + ' -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=' + path.join(this.dataDir, 'known_hosts'),
      GIT_TERMINAL_PROMPT: '0',
    });
  }

  ensureKey() {
    const raw = process.env.MM_STATE_SSH_KEY || '';
    if (!raw.trim()) return false;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.keyFile, raw.trim() + '\n', { mode: 0o600 });
    return true;
  }

  async pull() {
    if (!this.enabled) { this.log('state-sync: nonaktif (key/repo belum ada)'); return false; }
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const url = 'git@github.com:' + this.repo + '.git';
      if (!fs.existsSync(path.join(this.stateDir, '.git'))) {
        fs.mkdirSync(this.stateDir, { recursive: true });
        sh('git', ['clone', '--depth', '1', '--branch', this.branch, url, this.stateDir], { env: this.gitEnv(), cwd: this.dataDir });
      } else {
        sh('git', ['pull', '--depth', '1', 'origin', this.branch], { env: this.gitEnv(), cwd: this.stateDir });
      }
      const vaultSrc = path.join(this.stateDir, 'vault.enc');
      const credSrc = path.join(this.stateDir, 'creds.enc');
      if (fs.existsSync(vaultSrc)) {
        // Vault lokal yang lebih baru (mis. transkrip percakapan baru) tidak
        // boleh ditimpa vault lama dari repo.
        const repoBlob = fs.readFileSync(vaultSrc, 'utf8');
        let keepLocal = false;
        try {
          const localBlob = fs.existsSync(this.vaultFile) ? fs.readFileSync(this.vaultFile, 'utf8') : '';
          const localAt = vaultUpdatedAt(localBlob, this.passphrase);
          const repoAt = vaultUpdatedAt(repoBlob, this.passphrase);
          keepLocal = localAt > 0 && localAt >= repoAt;
          if (keepLocal) this.log('state-sync: vault lokal lebih baru, tidak ditimpa');
        } catch { keepLocal = false; }
        if (!keepLocal) fs.writeFileSync(this.vaultFile, repoBlob);
      }
      if (fs.existsSync(credSrc)) {
        const dec = decryptJson(fs.readFileSync(credSrc, 'utf8'), this.passphrase);
        fs.writeFileSync(this.credsFile, String(dec.creds || ''), 'utf8');
      }
      this.log('state-sync: state ditarik dari ' + this.repo);
      return true;
    } catch (e) {
      this.log('state-sync pull gagal: ' + String((e.message || e.stderr || e)).slice(0, 200));
      return false;
    }
  }

  async push(vaultBlob) {
    if (!this.enabled) return false;
    try {
      const blob = vaultBlob || (fs.existsSync(this.vaultFile) ? fs.readFileSync(this.vaultFile, 'utf8') : '');
      if (!blob) return false;
      fs.mkdirSync(this.stateDir, { recursive: true });
      if (!fs.existsSync(path.join(this.stateDir, '.git'))) {
        // repo belum ada di container: clone dulu
        if (!fs.existsSync(this.vaultFile)) { this.log('state-sync: tidak ada vault lokal'); return false; }
        sh('git', ['clone', '--depth', '1', '--branch', this.branch, 'git@github.com:' + this.repo + '.git', this.stateDir], { env: this.gitEnv(), cwd: this.dataDir });
      }
      fs.writeFileSync(path.join(this.stateDir, 'vault.enc'), blob, 'utf8');
      if (fs.existsSync(this.credsFile)) {
        const enc = encryptJson({ v: 1, creds: fs.readFileSync(this.credsFile, 'utf8') }, this.passphrase);
        fs.writeFileSync(path.join(this.stateDir, 'creds.enc'), enc, 'utf8');
      }
      const env = this.gitEnv();
      sh('git', ['config', 'user.email', 'relay@ashan.my.id'], { env, cwd: this.stateDir });
      sh('git', ['config', 'user.name', 'mm-relay'], { env, cwd: this.stateDir });
      sh('git', ['add', '-A'], { env, cwd: this.stateDir });
      sh('git', ['commit', '-q', '-m', 'state ' + new Date().toISOString()], { env, cwd: this.stateDir });
      sh('git', ['push', 'origin', this.branch], { env, cwd: this.stateDir });
      this.log('state-sync: state didorong ke ' + this.repo);
      return true;
    } catch (e) {
      this.log('state-sync push gagal: ' + String((e.message || e.stderr || e)).slice(0, 200));
      return false;
    }
  }
}
