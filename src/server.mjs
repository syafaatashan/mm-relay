// src/server.mjs - Relay MiniMax Code Cloud.
//
// Satu base URL untuk semua caller (MCode CLI, bot Telegram, tool sendiri).
// Di belakang relay: pool akun OAuth hasil login email+password (embedded
// credentials). Setiap sesi cloud DIPIN ke satu akun; kredit dibayar oleh
// akun mana pun yang punya saldo, lewat failover migrasi histori.
//
// Rute:
//   GET  /health                      status relay + pool
//   GET  /v1/models                  daftar model
//   POST /v1/chat/completions        chat (OpenAI-like) -> agent cloud, SSE
//   GET  /v1/sessions                daftar sesi yang dipin
//   DELETE /v1/sessions/:id          lepas pin sesi
//   POST /ops/login                  login akun dari email|password
//   POST /ops/checkin                klaim check-in harian pool
//   POST /ops/refresh                refresh proaktif (hanya pemilik lock)
//   GET  /ops/pool                   detail pool (tanpa token)
import http from 'node:http';
import crypto from 'node:crypto';
import { Vault, resolvePassphrase } from './vault.mjs';
import { MiniMaxCloud, readSse, ERR } from './cloud.mjs';
import { Pool, DEAD, NO_CREDIT } from './pool.mjs';
import { createTurnRunner } from './turn.mjs';
import { isNativePath, handleNative } from './proxy.mjs';
import { WebProxy } from './webproxy.mjs';
import { webLogin } from './weblogin.mjs';
import { StateSync } from './state-sync.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const VAULT_FILE = process.env.MM_VAULT_FILE || './data/vault.enc';
const LOCK_FILE = process.env.MM_REFRESH_LOCK || './data/refresh.lock';
const RELAY_KEY = process.env.MM_RELAY_KEY || '';
const TZ = process.env.MINIMAX_TIMEZONE || 'Asia/Makassar';
const CRED_FILE = process.env.MM_CRED_FILE || '';
const IDLE_MS = Number(process.env.MM_IDLE_MS || 900000);
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const WEB_MODE = process.env.MM_WEB_MODE !== '0';          // 1 = pakai web asli agent.minimax.io
// Akun utama = identitas. Kalau env tidak diisi, ambil baris pertama
// non-komentar dari file kredensial (akun utama), sisanya = pool payer.
function resolveMainAccount() {
  const email = (process.env.MM_MAIN_EMAIL || '').trim();
  const password = (process.env.MM_MAIN_PASSWORD || '').trim();
  if (email && password) return { email, password };
  const file = process.env.MM_CRED_FILE || '';
  if (!file) return null;
  try {
    const lines = fs.readFileSync(file, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const EMAIL_RE = /^[^\s|@]+@[^\s|@]+\.[^\s|@]+$/;
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      const i = line.indexOf('|');
      if (i <= 0) continue;
      const email = line.slice(0, i).trim();
      const password = line.slice(i + 1).trim();
      if (!EMAIL_RE.test(email) || !password) continue;
      return { email, password };
    }
  } catch { /* tidak ada file */ }
  return null;
}
const MAIN = resolveMainAccount();
const MAIN_EMAIL = MAIN ? MAIN.email : '';
const MAIN_PASSWORD = MAIN ? MAIN.password : '';
const INJECT_JS = (() => { try { return fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui', 'inject.js'), 'utf8'); } catch { return ''; } })();
const UI_FILES = {
  '/ui-app': ['index.html', 'text/html; charset=utf-8'],
  '/ui-app/': ['index.html', 'text/html; charset=utf-8'],
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/ui/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/ui/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

// Halaman UI publik: kunci relay ditanyakan di browser, bukan di URL.
function serveUi(p, res) {
  const hit = UI_FILES[p];
  if (!hit) return false;
  try {
    const buf = fs.readFileSync(path.join(UI_DIR, hit[0]));
    res.writeHead(200, { 'Content-Type': hit[1], 'Cache-Control': 'no-cache', 'Content-Length': buf.length });
    res.end(buf);
    return true;
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'UI gagal dimuat' }));
    return true;
  }
}

function log(m) {
  process.stdout.write('[' + new Date().toISOString() + '] ' + m + '\n');
}

const vault = new Vault({ file: VAULT_FILE });
vault.load();
log('vault dimuat: ' + vault.accounts.length + ' akun, ' + Object.keys(vault.sessions).length + ' sesi dipin');

const cloud = new MiniMaxCloud({ base: process.env.MM_CLOUD_BASE || 'https://agent.minimax.io', log });
// Akun utama = identitas. Kreditnya beku: dikeluarkan dari pool payer
// (tidak diklaim check-in, tidak di-refresh, tidak dipakai menanggung biaya).
const pool = new Pool({
  vault, cloud, log, timezone: TZ, lockFile: LOCK_FILE, credFile: CRED_FILE,
  excludeEmails: MAIN ? [MAIN.email] : [],
});
const turn = createTurnRunner({ pool, cloud, vault, log });
const stateSync = new StateSync({
  dataDir: process.env.MM_DATA_DIR || path.dirname(VAULT_FILE),
  vaultFile: VAULT_FILE,
  credsFile: process.env.MM_CRED_FILE || '',
  passphrase: (() => { try { return resolvePassphrase(); } catch { return ''; } })(),
  log,
});
const webProxy = new WebProxy({
  cloud, pool, vault, log,
  webLogin,
  injectScript: INJECT_JS,
  mainAccount: MAIN,
});
log('mode web asli agent.minimax.io: ' + (WEB_MODE ? 'AKTIF' : 'nonaktif') + (MAIN_EMAIL ? ' | auto-login: ' + MAIN_EMAIL.replace(/^(.{2}).*(@.*)$/, '$1***$2') : ' | auto-login: belum diatur'));

// --- Auth relay: caller pakai kunci relay, bukan kredensial MiniMax ---
// Kunci utama dari MM_RELAY_KEY; kunci tambahan (rotasi / multi-caller) boleh
// ditulis satu per baris di file MM_RELAY_KEYS_FILE.
const KEYS_FILE = process.env.MM_RELAY_KEYS_FILE || '';
let EXTRA_KEYS = [];
function loadKeys() {
  EXTRA_KEYS = [];
  if (!KEYS_FILE) return;
  try {
    EXTRA_KEYS = fs.readFileSync(KEYS_FILE, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  } catch { EXTRA_KEYS = []; }
}
loadKeys();
setInterval(loadKeys, 60000).unref();

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authorized(req) {
  if (!RELAY_KEY && !EXTRA_KEYS.length) return true;
  const h = req.headers['authorization'] || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const key = req.headers['x-relay-key'] || '';
  const ok = bearer || key;
  if (!ok) return false;
  if (RELAY_KEY && safeEqual(ok, RELAY_KEY)) return true;
  for (const k of EXTRA_KEYS) { if (safeEqual(ok, k)) return true; }
  return false;
}

function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
}

// Body mentah (Buffer) - perlu untuk menghitung signature upstream.
async function readBodyBuffer(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

function listPinnedSessions() {
  const out = [];
  for (const [sid, info] of Object.entries(vault.sessions)) {
    const acc = pool.byId(info.accountId);
    out.push({
      sessionId: sid,
      accountId: info.accountId,
      email: acc ? String(acc.email || '').replace(/^(.{2}).*(@.*)$/, '$1***$2') : '',
      credit: acc ? acc.credit : null,
      pinnedAt: info.at,
    });
  }
  return out;
}

const MODELS = ['MiniMax-M3.1-Flash', 'MiniMax-M2.5', 'MiniMax-M2.1', 'MiniMax-M2'];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const t0 = Date.now();

  try {
    if (p === '/health') {
      return json(res, 200, { ok: true, uptimeSec: Math.round(process.uptime()), pool: pool.status(), sessions: Object.keys(vault.sessions).length, time: new Date().toISOString() });
    }
    // --- WEB ASLI agent.minimax.io (mode utama) ---
    if (WEB_MODE && !p.startsWith('/ui/') && !p.startsWith('/ui-app') && p !== '/v1/chat/completions' && p !== '/v1/models' && !p.startsWith('/v1/sessions') && !p.startsWith('/ops/')) {
      const visitorId = webProxy.visitorId(req, res);
      if (p === '/__mm/inject.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(webProxy.injectScript);
      }
      if (p === '/__mm/session') {
        await webProxy.handleSession({ req, res, visitorId });
        return;
      }
      const bodyBuffer = await readBodyBuffer(req);
      const params = new URLSearchParams(url.searchParams);
      if (p.startsWith('/minimax-cloud/api/v1/') || p.startsWith('/minimax-desktop/api/v1/')) {
        // API runtime cloud -> dibayar akun POOL.
        // App web memakai service 'minimax-desktop' (Thrift/SSE) untuk kirim pesan;
        // path-nya dipetakan ke API cloud yang sama.
        if (process.env.MM_DEBUG === '1') log('API ' + req.method + ' ' + p + ' [pool]');
        let cloudPath = p;
        if (p.startsWith('/minimax-desktop/api/v1/')) {
          cloudPath = '/minimax-cloud/api/v1/' + p.slice('/minimax-desktop/api/v1/'.length);
        }
        await webProxy.handleCloudApi({ req, res, path: cloudPath, params, bodyBuffer, visitorId });
        return;
      }
      if (p.startsWith('/v1/api/') || p.startsWith('/matrix/api/')) {
        // API akun (login/info/renewal/files) -> identitas, terus apa adanya
        if (process.env.MM_DEBUG === '1') log('API ' + req.method + ' ' + p + ' [akun]');
        await webProxy.handleAccountApi({ req, res, path: p, params, bodyBuffer, visitorId });
        return;
      }
      await webProxy.handleApp({ req, res, path: p + (url.search || ''), visitorId });
      return;
    }

    // UI web (publik, kunci ditanyakan di browser)
    if ((p === '/ui-app' || p === '/ui-app/' || p === '/index.html' || p === '/ui/style.css' || p === '/ui/app.js') && (req.method === 'GET' || req.method === 'HEAD')) {
      if (serveUi(p, res)) return;
    }

    if (!authorized(req)) return json(res, 401, { error: 'unauthorized: kirim header Authorization: Bearer <MM_RELAY_KEY>' });

    // Mode proxy native: MCode CLI (MCODE_API_BASE_URL) & tool lain yang
    // memakai path API MiniMax Cloud apa adanya.
    if (isNativePath(p)) {
      const bodyBuffer = await readBodyBuffer(req);
      await handleNative({ req, res, path: p, query: Object.fromEntries(url.searchParams.entries()), bodyBuffer, pool, cloud, vault, log });
      return;
    }

    if (p === '/v1/models' && req.method === 'GET') {
      return json(res, 200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', owned_by: 'mm-relay' })) });
    }

    if (p === '/v1/chat/completions' && req.method === 'POST') {
      const body = await readBody(req);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const last = [...messages].reverse().find((m) => m && m.role === 'user');
      const content = String((last && last.content) || body.prompt || '').trim();
      if (!content) return json(res, 400, { error: 'messages kosong' });
      const sessionId = String(body.session_id || body.sessionId || url.searchParams.get('session_id') || '');
      if (body.stream) {
        // Alirkan SEBENARNYA: chunk OpenAI dikirim saat teks tiba, bukan setelah turn selesai.
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        const id = 'chatcmpl-' + crypto.randomUUID();
        const created = Math.floor(Date.now() / 1000);
        const chunk = (delta, finish) => {
          const payload = { id, object: 'chat.completion.chunk', created, model: body.model || MODELS[0], choices: [{ index: 0, delta: delta, finish_reason: finish || null }] };
          res.write('data: ' + JSON.stringify(payload) + '\n\n');
        };
        let opened = false;
        try {
          const out = await turn.runTurn(sessionId, content, {
            title: body.title,
            onDelta: (piece, final, reasoning) => {
              if (final) return;                  // pesan final = teks lengkap, bukan delta
              if (!opened) { chunk({ role: 'assistant', content: '' }); opened = true; }
              // 'thinking' agent dikirim lebih dulu -> streamed sebagai reasoning
              // supaya klien tidak menunggu sampai jawaban selesai.
              if (reasoning) chunk({ reasoning_content: piece });
              else chunk({ content: piece });
            },
          });
          res.setHeader('x-mm-session-id', out.sessionId);
          res.setHeader('x-mm-account', out.accountId);
          if (!opened) chunk({ role: 'assistant', content: out.text });
          chunk({}, 'stop');
          res.write('data: [DONE]\n\n');
        } catch (e) {
          chunk({ content: '\n\n[relay] ' + String((e && e.message) || e).slice(0, 200) }, 'stop');
          res.write('data: [DONE]\n\n');
        }
        return res.end();
      }
      const out = await turn.runTurn(sessionId, content, { title: body.title });
      return json(res, 200, {
        id: 'chatcmpl-' + crypto.randomUUID(), object: 'chat.completion', created: Math.floor(Date.now() / 1000),
        model: body.model || MODELS[0], session_id: out.sessionId, account_id: out.accountId, migrated: out.migrated,
        choices: [{ index: 0, message: { role: 'assistant', content: out.text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
    }

    if (p === '/v1/sessions' && req.method === 'GET') return json(res, 200, { sessions: listPinnedSessions() });

    if (p.startsWith('/v1/sessions/') && req.method === 'DELETE') {
      const sid = decodeURIComponent(p.slice('/v1/sessions/'.length));
      delete vault.sessions[sid];
      vault.save();
      return json(res, 200, { ok: true, released: sid });
    }

    if (p === '/ops/pool' && req.method === 'GET') {
      const accounts = pool.accounts.slice(0, 200).map((a) => ({
        id: a.id, email: String(a.email || '').replace(/^(.{2}).*(@.*)$/, '$1***$2'),
        status: a.status || 'active', credit: a.credit, agentId: a.agentId || '',
        expiresAtMs: a.expiresAtMs || 0, hasRefresh: !!a.refreshToken, lastError: a.lastError || '',
      }));
      return json(res, 200, { summary: pool.status(), sessions: listPinnedSessions(), accounts });
    }

    if (p === '/ops/login' && req.method === 'POST') {
      const body = await readBody(req);
      const file = body.cred_file || CRED_FILE;
      if (!file) return json(res, 400, { error: 'cred_file wajib (env MM_CRED_FILE atau body)' });
      const stats = await pool.loginFromFile(file, {
        limit: Number(body.limit || 0), workers: Number(body.workers || 4),
        skipExisting: body.skip_existing !== false,
      });
      return json(res, 200, stats);
    }

    if (p === '/ops/checkin' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 200, await pool.claimAll({ limit: Number(body.limit || 0), workers: Number(body.workers || 4) }));
    }

    if (p === '/ops/refresh' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 200, await pool.refreshAll({ thresholdHours: Number(body.threshold_hours || 2), workers: Number(body.workers || 4) }));
    }

    return json(res, 404, { error: 'not found: ' + p });
  } catch (e) {
    const msg = String((e && e.message) || e);
    const kind = (e && e.kind) || 'error';
    log('ERROR ' + p + ' -> ' + kind + ': ' + msg.slice(0, 200));
    return json(res, kind === ERR.CREDIT ? 402 : 500, { error: msg.slice(0, 300), kind });
  } finally {
    const ms = Date.now() - t0;
    if (ms > 1500) log('slow ' + p + ' ' + ms + 'ms');
  }
});

// --- Scheduler: refresh token + check-in harian (single refresher) ---
const REFRESH_EVERY_MS = Number(process.env.MM_REFRESH_EVERY_MS || 3 * 60 * 60 * 1000);
// MM_REFRESH=0 -> instance ini TIDAK me-refresh (dipakai laptop saat serah terima ke cloud).
const REFRESH_ENABLED = process.env.MM_REFRESH !== '0';
// MM_STATE_PUSH=0 -> instance ini tidak mendorong state ke repo.
const STATE_PUSH_ENABLED = process.env.MM_STATE_PUSH !== '0';
const CHECKIN_EVERY_MS = Number(process.env.MM_CHECKIN_EVERY_MS || 30 * 60 * 1000);
const AUTO_SEED_LIMIT = Number(process.env.MM_AUTO_SEED_LIMIT || 0);

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

// Auto-seed: kalau pool kosong (container baru / vault hilang), login ulang
// dari file email|password. Ini yang membuat relay pulih sendiri.
async function autoSeed() {
  if (pool.accounts.length > 0) return;
  if (!CRED_FILE) { log('auto-seed dilewati: MM_CRED_FILE kosong'); return; }
  if (!fs.existsSync(CRED_FILE)) { log('auto-seed dilewati: file kredensial tidak ada'); return; }
  log('auto-seed: pool kosong, login dari ' + CRED_FILE);
  const stats = await pool.loginFromFile(CRED_FILE, { limit: AUTO_SEED_LIMIT || undefined, workers: 5, skipExisting: true });
  log('auto-seed selesai: ' + JSON.stringify(stats));
}

async function refreshTick() {
  if (!REFRESH_ENABLED) { log('refresh: dimatikan (MM_REFRESH=0)'); return; }
  try {
    const st = await pool.refreshAll({ thresholdHours: 2, workers: 4 });
    if (st && st.skipped) log('refresh dilewati: ' + st.reason);
    else log('refresh: ' + JSON.stringify(st));
    // Refresh token baru HARUS disimpan durabel, kalau tidak token lama jadi
    //Hangus (single-use) dan akun mati permanen.
    if (STATE_PUSH_ENABLED && st && !st.skipped && (st.ok || st.dead)) await stateSync.push();
  } catch (e) {
    log('refresh error: ' + String(e.message || e).slice(0, 160));
  }
}

async function checkinTick() {
  try {
    const today = todayKey();
    const pending = pool.accounts.filter((a) => (a.refreshToken || a.accessToken) && a.status !== 'dead' && a.lastCheckinDay !== today);
    if (!pending.length) { log('check-in: semua akun sudah diklaim hari ini'); return; }
    let claimed = 0, already = 0, fail = 0;
    for (const acc of pending) {
      try {
        const r = await pool.claimDaily(acc);
        if (r.action === 'claimed') claimed++; else already++;
      } catch (e) {
        fail++;
        if (/invalid_grant|401/i.test(String(e.message || e))) { acc.status = 'dead'; acc.lastError = String(e.message).slice(0, 120); pool.vault.upsertAccount(acc); }
      }
    }
    pool.vault.save();
    log('check-in: claimed=' + claimed + ' already=' + already + ' fail=' + fail);
  } catch (e) {
    log('check-in error: ' + String(e.message || e).slice(0, 160));
  }
}

await autoSeed();
await refreshTick();

const refreshTimer = setInterval(refreshTick, REFRESH_EVERY_MS);
const checkinTimer = setInterval(checkinTick, CHECKIN_EVERY_MS);
if (refreshTimer.unref) refreshTimer.unref();
if (checkinTimer.unref) checkinTimer.unref();

server.listen(PORT, HOST, () => log('mm-relay listen di http://' + HOST + ':' + PORT + ' (pool ' + pool.accounts.length + ' akun)'));

// Riwayat identitas utama: cari akun pool yang memegang percakapan lama,
// lalu daftarkan supaya sidebar menampilkan SEMUA riwayat (digabung).
setTimeout(() => {
  webProxy.ensureIdentityHistory(MAIN ? 'main:' + String(MAIN.email).toLowerCase() : '').catch((e) => {
    log('bootstrap riwayat gagal: ' + String((e && e.message) || e).slice(0, 140));
  });
}, 4000);

process.on('SIGTERM', () => { clearInterval(refreshTimer); clearInterval(checkinTimer); pool.releaseRefreshLock(); server.close(() => process.exit(0)); });
process.on('SIGINT', () => { clearInterval(refreshTimer); clearInterval(checkinTimer); pool.releaseRefreshLock(); server.close(() => process.exit(0)); });