// src/vault.mjs - Penyimpanan kredensial terenkripsi (scrypt + aes-256-gcm).
// Refresh token MiniMax = single-use. Karena itu isi vault WAJIB hanya boleh
// disentuh satu refresher (relay ini). Tidak ada proses lain yang menulis vault.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAGIC = 'MMRV1';

export function deriveKey(passphrase, salt) {
  return crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptJson(obj, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [MAGIC, salt.toString('base64'), iv.toString('base64'), tag.toString('base64'), data.toString('base64')].join('.');
}

// Waktu vault terakhir ditulis (untuk membandingkan lokal vs repo).
export function vaultUpdatedAt(blob, passphrase) {
  try {
    const parsed = decryptJson(String(blob || ''), passphrase);
    return Number((parsed && parsed.updatedAt) || 0);
  } catch { return 0; }
}

export function decryptJson(blob, passphrase) {
  const parts = String(blob).split('.');
  if (parts.length !== 5 || parts[0] !== MAGIC) throw new Error('format vault salah');
  const salt = Buffer.from(parts[1], 'base64');
  const iv = Buffer.from(parts[2], 'base64');
  const tag = Buffer.from(parts[3], 'base64');
  const data = Buffer.from(parts[4], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  const out = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(out.toString('utf8'));
}

// Passphrase: env MM_VAULT_PASSPHRASE, atau file seed_pass.txt lokal.
export function resolvePassphrase() {
  const env = process.env.MM_VAULT_PASSPHRASE;
  if (env && env.trim()) return env.trim();
  const home = process.env.USERPROFILE || '';
  const candidates = [
    process.env.MM_VAULT_PASSPHRASE_FILE,
    path.join(home, 'Deeseek-Harness', 'keys', 'seed_pass.txt'),
    'E:\\Deeseek-Harness\\keys\\seed_pass.txt',
    path.join('/data', 'seed_pass.txt'),
    path.join(home, '.minimax', 'seed_pass.txt'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const t = fs.readFileSync(file, 'utf8');
      if (t.trim()) return t.trim();
    } catch { /* coba下一个 */ }
  }
  throw new Error('passphrase vault tidak ditemukan (MM_VAULT_PASSPHRASE / seed_pass.txt)');
}

export class Vault {
  constructor({ file, passphrase }) {
    this.file = file;
    this.passphrase = passphrase || resolvePassphrase();
    this.data = { v: 1, accounts: [], sessions: {}, agents: {}, visitors: {}, transcripts: {}, updatedAt: 0 };
    this._dirty = false;
    this._timer = null;
  }

  load() {
    if (!fs.existsSync(this.file)) return this.data;
    const blob = fs.readFileSync(this.file, 'utf8');
    if (!blob.trim()) return this.data;
    try {
      const parsed = decryptJson(blob, this.passphrase);
      if (parsed && Array.isArray(parsed.accounts)) {
        this.data = { v: 1, accounts: parsed.accounts, sessions: parsed.sessions || {}, agents: parsed.agents || {}, visitors: parsed.visitors || {}, transcripts: parsed.transcripts || {}, updatedAt: parsed.updatedAt || 0 };
      }
    } catch (e) {
      throw new Error('vault tidak bisa dibuka: ' + String(e.message || e).slice(0, 140));
    }
    return this.data;
  }

  // Tulis atomik: tmp + rename. Vault tidak boleh pernah setengah tertulis.
  //
  // PENTING: vault boleh ditulis lebih dari satu proses (mis. relay yang jalan
  // + skrip admin sekali jalan). Menimpa mentah akan menghapus akun yang baru
  // ditambahkan proses lain. Jadi sebelum menulis, file di disk dibaca ulang
  // dan RECORD digabung: versi dengan refreshToken tidak kosong / expiresAt
  // lebih baru menang. Sesi digabung union.
  save() {
    this.mergeFromDisk();
    this.data.updatedAt = Date.now();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, encryptJson(this.data, this.passphrase), 'utf8');
    fs.renameSync(tmp, this.file);
    this._dirty = false;
  }

  mergeFromDisk() {
    if (!fs.existsSync(this.file)) return;
    let disk = null;
    try {
      const blob = fs.readFileSync(this.file, 'utf8');
      if (!blob.trim()) return;
      disk = decryptJson(blob, this.passphrase);
    } catch { return; }
    if (!disk || !Array.isArray(disk.accounts)) return;

    const mine = new Map(this.data.accounts.map((a) => [a.id, a]));
    for (const d of disk.accounts) {
      if (!d || !d.id) continue;
      const cur = mine.get(d.id);
      if (!cur) { this.data.accounts.push(d); mine.set(d.id, d); continue; }
      // Pilih versi paling "hidup": refresh token ada, lalu expiresAt paling baru.
      const curHas = !!cur.refreshToken;
      const diskHas = !!d.refreshToken;
      let winner = cur;
      if (diskHas && !curHas) winner = d;
      else if (diskHas && curHas) {
        winner = Number(d.expiresAtMs || 0) > Number(cur.expiresAtMs || 0) ? d : cur;
      }
      // Status 'dead'/'no_credit' dari proses lain tetap dihormati kalau lebih baru.
      if (cur && cur.status && cur.status !== 'active' && cur.updatedAt && Number(cur.updatedAt || 0) > Number(d.updatedAt || 0)) {
        winner = Object.assign({}, d, { status: cur.status, lastError: cur.lastError || d.lastError });
      }
      mine.set(d.id, Object.assign({}, d, winner));
    }
    this.data.accounts = Array.from(mine.values());
    // Sesi: union, entri paling baru menang.
    const diskSessions = disk.sessions || {};
    for (const [sid, info] of Object.entries(diskSessions)) {
      const cur = this.data.sessions[sid];
      if (!cur || Number(info.at || 0) >= Number(cur.at || 0)) this.data.sessions[sid] = info;
    }
    const diskAgents = disk.agents || {};
    for (const [aid, info] of Object.entries(diskAgents)) {
      const cur = this.data.agents[aid];
      if (!cur || Number(info.at || 0) >= Number(cur.at || 0)) this.data.agents[aid] = info;
    }
    const diskTranscripts = disk.transcripts || {};
    for (const [sid, msgs] of Object.entries(diskTranscripts)) {
      if (!this.data.transcripts[sid]) this.data.transcripts[sid] = msgs;
    }
    const diskVisitors = disk.visitors || {};
    for (const [vid, info] of Object.entries(diskVisitors)) {
      const cur = this.data.visitors[vid];
      if (!cur || Number(info.at || 0) >= Number(cur.at || 0)) this.data.visitors[vid] = info;
    }
  }

  saveSoon() {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      if (this._dirty) { try { this.save(); } catch { /* coba lagi nanti */ } }
    }, 2000);
    if (this._timer.unref) this._timer.unref();
  }

  get accounts() { return this.data.accounts; }
  get sessions() { return this.data.sessions; }

  upsertAccount(rec) {
    const stamped = Object.assign({}, rec, { updatedAt: Date.now() });
    const i = this.data.accounts.findIndex((a) => a.id === rec.id);
    if (i >= 0) this.data.accounts[i] = Object.assign({}, this.data.accounts[i], stamped);
    else this.data.accounts.push(stamped);
    this.saveSoon();
  }

  pinSession(sessionId, accountId) {
    if (!sessionId) return;
    this.data.sessions[sessionId] = { accountId, at: Date.now() };
    this.saveSoon();
  }

  ownerOf(sessionId) {
    const s = this.data.sessions[sessionId];
    return s ? s.accountId : null;
  }

  pinAgent(agentId, accountId) {
    if (!agentId) return;
    this.data.agents[agentId] = { accountId, at: Date.now() };
    this.saveSoon();
  }

  // Pin pengunjung -> akun. WAJIB durable: kalau hilang saat restart, browser
  // bisa dapat daftar agent dari akun A lalu create session di akun B ->
  // 'session ownership denied' dari vendor.
  pinVisitor(visitorId, accountId) {
    if (!visitorId || !accountId) return;
    const rec = this.data.visitors[visitorId] || { accountId, accounts: [], at: Date.now() };
    rec.accountId = accountId;
    rec.at = Date.now();
    const list = Array.isArray(rec.accounts) ? rec.accounts : [];
    if (!list.includes(accountId)) {
      list.push(accountId);
      // Riwayat dibatasi: hanya akun yang pernah dipakai pengunjung ini.
      while (list.length > 12) list.shift();
    }
    rec.accounts = list;
    this.data.visitors[visitorId] = rec;
    this.saveSoon();
  }

  visitorAccounts(visitorId) {
    const rec = this.data.visitors[visitorId];
    if (!rec) return [];
    const list = Array.isArray(rec.accounts) ? rec.accounts.slice() : [];
    if (rec.accountId && !list.includes(rec.accountId)) list.unshift(rec.accountId);
    return list;
  }

  ownerOfVisitor(visitorId) {
    const rec = this.data.visitors[visitorId];
    return rec ? rec.accountId : null;
  }

  // Transkrip percakapan (disimpan relay, supaya sesi di akun pool bisa dihapus).
  setTranscript(sessionId, messages) {
    if (!sessionId) return;
    this.data.transcripts[sessionId] = messages;
    this.saveSoon();
  }

  getTranscript(sessionId) {
    return this.data.transcripts[sessionId] || null;
  }

  dropTranscript(sessionId) {
    if (this.data.transcripts[sessionId]) { delete this.data.transcripts[sessionId]; this.saveSoon(); }
  }

  ownerOfAgent(agentId) {
    const a = this.data.agents[agentId];
    return a ? a.accountId : null;
  }
}
