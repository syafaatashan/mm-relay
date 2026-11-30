// src/pool.mjs - Pool akun OAuth MiniMax dengan embedded credentials.
//
// Aturan vendor yang WAJIB dijaga:
//  1. Refresh token = SINGLE USE. Hanya SATU proses boleh memakainya.
//     Proses ini memegang lock file; kalau lock dipegang proses lain, instance
//     ini TIDAK melakukan refresh proaktif (hanya pakai access token valid).
//  2. Sesi cloud terikat akun pembuatnya (error 1406010061). Jadi setiap
//     sessionId dipin ke satu akun dan HANYA akun itu yang boleh menambah
//     pesan ke sesi tersebut.
//  3. Refresh proaktif ambang 2 jam (bukan rotasi paksa token expired).
import fs from 'node:fs';
import path from 'node:path';
import { loginWithPassword, refreshAccessToken } from './oauth.mjs';

export const REFRESH_MARGIN_MS = 2 * 60 * 60 * 1000;
export const DEAD = 'dead';
export const ACTIVE = 'active';
export const NO_CREDIT = 'no_credit';

export function accountId(email) {
  let h = 5381;
  const s = String(email || '');
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return 'acc_' + s.slice(0, 2).replace(/[^a-z0-9]/gi, '') + '_' + h.toString(36);
}

export class Pool {
  constructor(opts) {
    this.vault = opts.vault;
    this.cloud = opts.cloud;
    this.log = opts.log || (() => {});
    this.timezone = opts.timezone || 'Asia/Makassar';
    this.credFile = opts.credFile || '';
    this.lockFile = opts.lockFile || '';
    this.refreshLock = null;
    this.inflight = new Map();
    this.agentCache = new Map();
    this.rrIndex = 0;
    // Akun terkecualikan: identitas saja (akun utama). Kreditnya beku -
    // tidak diklaim check-in, tidak di-refresh, tidak dipakai sebagai payer.
    this.excluded = new Set((opts.excludeEmails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean));
  }

  isExcluded(acc) {
    return !!acc && this.excluded.has(String(acc.email || '').trim().toLowerCase());
  }

  get accounts() { return this.vault.accounts; }

  byId(id) {
    return this.accounts.find((a) => a.id === id) || null;
  }

  byEmail(email) {
    const e = String(email || '').toLowerCase();
    return this.accounts.find((a) => String(a.email || '').toLowerCase() === e) || null;
  }

  // --- Lock refresher: hanya satu proses yang boleh memakai refresh token ---
  acquireRefreshLock() {
    if (!this.lockFile) return true;
    try {
      fs.mkdirSync(path.dirname(this.lockFile), { recursive: true });
      const pid = process.pid;
      if (fs.existsSync(this.lockFile)) {
        const cur = fs.readFileSync(this.lockFile, 'utf8').trim();
        const n = Number(cur);
        if (Number.isFinite(n) && n > 0 && n !== pid) {
          try { process.kill(n, 0); return false; } catch { /* proses lama sudah mati */ }
        }
      }
      fs.writeFileSync(this.lockFile, String(pid), 'utf8');
      this.refreshLock = pid;
      return true;
    } catch (e) {
      this.log('gagal ambil refresh lock: ' + String(e.message || e).slice(0, 100));
      return false;
    }
  }

  releaseRefreshLock() {
    if (!this.lockFile || !this.refreshLock) return;
    try {
      if (fs.readFileSync(this.lockFile, 'utf8').trim() === String(this.refreshLock)) fs.unlinkSync(this.lockFile);
    } catch { /* abaikan */ }
    this.refreshLock = null;
  }

  // --- Login dari email+password (embedded credentials) ---
  async loginAccount(email, password) {
    const res = await loginWithPassword(email, password);
    const id = accountId(email);
    if (!res.ok) {
      const prev = this.byId(email);
      if (prev) { prev.status = DEAD; prev.lastError = 'login:' + res.code + ' ' + res.msg; this.vault.upsertAccount(prev); }
      return { ok: false, id, code: res.code, msg: res.msg };
    }
    const rec = {
      id, email,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      expiresAtMs: res.expiresAtMs,
      agentId: '',
      credit: null,
      status: ACTIVE,
      lastError: '',
      loggedInAt: Date.now(),
    };
    const prev = this.byId(email);
    if (prev) { rec.credit = prev.credit; rec.lastCheckinDay = prev.lastCheckinDay; }
    this.vault.upsertAccount(rec);
    this.log('login akun ' + id + ' ok (email ' + String(email).slice(0, 2) + '***)');
    return { ok: true, id, expiresAtMs: res.expiresAtMs };
  }

  // Login banyak akun dari file "email|password". Paralel terbatas (anti rate-limit).
  async loginFromFile(credFile, { limit = 0, workers = 4, skipExisting = true } = {}) {
    const raw = fs.readFileSync(credFile, 'utf8');
    const list = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      .map((s) => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0, i).trim(), password: s.slice(i + 1).trim() } : null; })
      .filter(Boolean);
    const targets = list.filter((c) => !skipExisting || !this.byEmail(c.email)).slice(0, limit || list.length);
    const stats = { total: targets.length, ok: 0, fail: 0, codes: {} };
    let idx = 0;
    const worker = async () => {
      for (;;) {
        const i = idx++;
        if (i >= targets.length) return;
        const c = targets[i];
        const r = await this.loginAccount(c.email, c.password);
        if (r.ok) stats.ok++;
        else { stats.fail++; stats.codes[r.code] = (stats.codes[r.code] || 0) + 1; }
        if ((stats.ok + stats.fail) % 10 === 0) this.log('login progress ' + (stats.ok + stats.fail) + '/' + stats.total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, targets.length)) }, worker));
    this.vault.save();
    return stats;
  }

  // --- Token: pakai access token valid; refresh hanya bila benar-benar perlu ---
  async tokenFor(account, { allowRefresh = true } = {}) {
    const acc = typeof account === 'string' ? this.byId(account) : account;
    if (!acc) throw new Error('akun tidak ditemukan');
    const exp = Number(acc.expiresAtMs || 0);
    const valid = acc.accessToken && exp - Date.now() > REFRESH_MARGIN_MS;
    if (valid) return acc.accessToken;
    if (!allowRefresh) throw new Error('token akun ' + acc.id + ' kedaluwarsa dan refresh tidak diizinkan');
    if (!acc.refreshToken) throw new Error('akun ' + acc.id + ' tidak punya refresh token');
    if (this.inflight.has(acc.id)) return this.inflight.get(acc.id);
    const p = (async () => {
      const cred = await refreshAccessToken(acc.refreshToken);
      acc.accessToken = cred.accessToken;
      acc.refreshToken = cred.refreshToken;
      acc.expiresAtMs = cred.expiresAtMs;
      acc.refreshedAt = Date.now();
      // WAJIB persist saat itu juga: refresh token lama langsung mati.
      this.vault.upsertAccount(acc);
      this.log('refresh akun ' + acc.id + ' ok');
      return acc.accessToken;
    })().finally(() => { this.inflight.delete(acc.id); });
    this.inflight.set(acc.id, p);
    return p;
  }

  async agentIdFor(account) {
    const acc = typeof account === 'string' ? this.byId(account) : account;
    if (!acc) throw new Error('akun tidak ditemukan');
    if (acc.agentId && this.agentCache.get(acc.id) === acc.agentId) return acc.agentId;
    const token = await this.tokenFor(acc);
    const info = await this.cloud.resolveAgentId(token);
    if (!info || !info.agentId) throw new Error('agent id tidak ditemukan untuk ' + acc.id);
    acc.agentId = info.agentId;
    this.agentCache.set(acc.id, info.agentId);
    this.vault.upsertAccount(acc);
    return info.agentId;
  }

  async creditFor(account) {
    const acc = typeof account === 'string' ? this.byId(account) : account;
    const token = await this.tokenFor(acc);
    const c = await this.cloud.credit(token);
    acc.credit = c.remaining;
    acc.creditAt = Date.now();
    return c;
  }

  // Klaim check-in harian. Aman berulang: claim_result 2 = sudah diklaim.
  async claimDaily(account) {
    const acc = typeof account === 'string' ? this.byId(account) : account;
    // Akun utama: kreditnya beku - jangan diklaim.
    if (acc && this.isExcluded(acc)) return { action: 'skipped-main', points: 0 };
    const token = await this.tokenFor(acc);
    const st = await this.cloud.signinStatus(token, this.timezone);
    if (st.claimedToday) return { action: 'already', points: 0 };
    const cl = await this.cloud.claimSignin(token, this.timezone);
    acc.lastCheckinDay = new Date().toISOString().slice(0, 10);
    acc.credit = (acc.credit == null ? 0 : acc.credit) + (cl.points || 0);
    this.vault.upsertAccount(acc);
    return { action: 'claimed', points: cl.points, claimResult: cl.claimResult };
  }

  async claimAll({ limit = 0, workers = 4 } = {}) {
    const list = this.accounts.filter((a) => (a.refreshToken || a.accessToken) && !this.isExcluded(a)).slice(0, limit || undefined);
    const stats = { total: list.length, claimed: 0, already: 0, fail: 0 };
    let idx = 0;
    const worker = async () => {
      for (;;) {
        const i = idx++;
        if (i >= list.length) return;
        try {
          const r = await this.claimDaily(list[i]);
          if (r.action === 'claimed') stats.claimed++;
          else stats.already++;
        } catch (e) {
          stats.fail++;
          const acc = list[i];
          if (/invalid_grant|401/i.test(String(e.message || e))) { acc.status = DEAD; acc.lastError = String(e.message).slice(0, 120); this.vault.upsertAccount(acc); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, list.length)) }, worker));
    this.vault.save();
    return stats;
  }

  // --- Pemilihan akun: round-robin, utamakan yang punya kredit ---
  async pickAccount({ requireCredit = true, exclude = [], minCredit = 0 } = {}) {
    const n = this.accounts.length;
    if (!n) return null;
    const ex = new Set(exclude.map(String));
    for (let i = 0; i < n; i++) {
      const idx = (this.rrIndex + i) % n;
      const acc = this.accounts[idx];
      if (!acc || ex.has(acc.id)) continue;
      if (this.isExcluded(acc)) continue;
      if (acc.status === DEAD) continue;
      if (!acc.accessToken && !acc.refreshToken) continue;
      if (requireCredit) {
        let credit = acc.credit;
        if (credit == null || Date.now() - Number(acc.creditAt || 0) > 10 * 60 * 1000) {
          try { await this.creditFor(acc); credit = acc.credit; }
          catch (e) {
            if (/invalid_grant/i.test(String(e.message || e))) { acc.status = DEAD; acc.lastError = 'invalid_grant'; this.vault.upsertAccount(acc); }
            continue;
          }
        }
        if (Number(credit || 0) <= 0) { acc.status = NO_CREDIT; this.vault.upsertAccount(acc); continue; }
        if (minCredit && Number(credit || 0) < minCredit) continue;
      }
      this.rrIndex = (idx + 1) % n;
      return acc;
    }
    return null;
  }

  // Akun utama: dipakai untuk endpoint umum (agent, credit, signin).
  primary() {
    const a = this.accounts.find((x) => x && x.primary && !this.isExcluded(x))
      || this.accounts.find((x) => x && x.accessToken && x.status !== 'dead' && !this.isExcluded(x));
    return a || null;
  }

  // Refresh proaktif semua akun (hanya kalau lock dimiliki instance ini).
  async refreshAll({ thresholdHours = 2, workers = 4 } = {}) {
    if (!this.acquireRefreshLock()) {
      return { skipped: true, reason: 'refresh lock dimiliki proses lain' };
    }
    const margin = thresholdHours * 60 * 60 * 1000;
    // Akun utama ikut di-refresh: refresh hanya memperpanjang token, TIDAK memakai kredit.
    const targets = this.accounts.filter((a) => a.refreshToken && Number(a.expiresAtMs || 0) - Date.now() <= margin);
    const stats = { total: targets.length, ok: 0, fail: 0, dead: 0 };
    let idx = 0;
    const worker = async () => {
      for (;;) {
        const i = idx++;
        if (i >= targets.length) return;
        const acc = targets[i];
        try {
          await this.tokenFor(acc);
          stats.ok++;
        } catch (e) {
          stats.fail++;
          const msg = String((e && e.message) || e);
          if (/invalid_grant/i.test(msg)) { acc.status = DEAD; acc.lastError = 'invalid_grant'; acc.refreshToken = ''; stats.dead++; this.vault.upsertAccount(acc); }
          else { acc.lastError = msg.slice(0, 140); this.vault.upsertAccount(acc); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, targets.length)) }, worker));
    this.vault.save();
    return stats;
  }

  status() {
    const by = { total: this.accounts.length, active: 0, dead: 0, no_credit: 0, withCredit: 0, creditSum: 0 };
    for (const a of this.accounts) {
      if (a.status === DEAD) by.dead++;
      else if (a.status === NO_CREDIT) by.no_credit++;
      else by.active++;
      if (Number(a.credit || 0) > 0) { by.withCredit++; by.creditSum += Number(a.credit || 0); }
    }
    return by;
  }
}
