// src/webproxy.mjs - Reverse proxy web ASLI agent.minimax.io dengan inject relay.
//
// MODEL PEMBAGIAN (sesuai permintaan pemilik):
//   - AKUN UTAMA  = identitas + pemilik sesi. Semua percakapan hidup di sini,
//                   jadi terlihat penuh di sidebar agent.minimax.io.
//   - AKUN POOL   = payer. Turn (inference) dieksekusi di sini, jadi kredit
//                   akun utama tak pernah tersentuh.
//   - Relay bridging: sesi utama <-> sesi scratch di pool. Histori dibaca dari
//                   sesi scratch (transkrip asli), konteks diteruskan ke turn
//                   berikutnya supaya percakapan tetap nyambung.
//
// Aturan vendor yang dipatuhi:
//   - Refresh token single-use -> hanya SATU refresher (cloud) yang memakainya.
//   - Sesi terikat akun pembuatnya (1406010061) -> jangan tukar token di tengah.
import { md5, SALT } from './oauth.mjs';

const APP = 'https://agent.minimax.io';
// Host STREAMING resmi MiniMax. agent.minimax.io membalas SSE sekaligus di
// akhir (frame pertama ~16 dtk), agent-stream.minimax.io mengalir (~0,6 dtk).
const STREAM = 'https://agent-stream.minimax.io';
const ACCOUNT = 'https://account.minimax.io';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const IDENTITY_PARAMS = ['token', 'user_id', 'op_ticket', 'device_id', 'uuid'];

function stripIdentity(params) {
  const out = new URLSearchParams();
  for (const [k, v] of params.entries()) {
    if (IDENTITY_PARAMS.includes(k)) continue;
    out.append(k, v);
  }
  return out;
}

function signYy(pathWithQuery, body, ms) {
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return md5(enc(pathWithQuery) + '_' + (body || '') + md5(String(ms)) + 'ooui');
}

function buf2Headers(h) {
  const out = {};
  h.forEach((v, k) => { out[k] = v; });
  return out;
}

export class WebProxy {
  constructor(opts) {
    this.cloud = opts.cloud;
    this.pool = opts.pool;
    this.vault = opts.vault;
    this.log = opts.log || (() => {});
    this.webLogin = opts.webLogin;
    this.injectScript = opts.injectScript || '';
    this.onStateChange = opts.onStateChange || null; // dipanggil saat vault berubah
    this.mainAccount = opts.mainAccount || null;   // {email, password} identitas
    this.mainEmail = opts.mainEmail || (this.mainAccount ? String(this.mainAccount.email || '').toLowerCase() : '');
    this.visitors = new Map();
    this._mainSession = null;
  }

  // ---------- identitas & akun ----------
  cookieValue(req, name) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return decodeURIComponent(v.join('='));
    }
    return '';
  }

  // Kunci pengunjung = identitas akun utama (konstan): riwayat & peminatan
  // konsisten di semua browser/device.
  visitorId(req, res) {
    if (this.mainEmail) return 'main:' + this.mainEmail;
    let id = this.cookieValue(req, 'mm_visitor');
    if (!id) {
      id = 'v' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      res.setHeader('Set-Cookie', 'mm_visitor=' + id + '; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly');
    }
    return id;
  }

  // Akun utama di pool: dipakai untuk membuat/membaca SESI (bukan payer).
  mainPoolAccount() {
    if (!this.mainEmail) return null;
    const acc = this.pool.accounts.find((a) => String(a.email || '').toLowerCase() === this.mainEmail);
    if (!acc) return null;
    if (acc.status === 'dead') return null;
    return acc;
  }

  // Akun payer dari pool (bukan akun utama). Rotasi kalau kredit menipis.
  async accountForVisitor(visitorId) {
    const minCredit = Number(process.env.MM_WEB_MIN_CREDIT || 1500);
    const mem = this.visitors.get(visitorId);
    const dur = this.vault.ownerOfVisitor ? this.vault.ownerOfVisitor(visitorId) : null;
    for (const id of [mem, dur]) {
      if (!id) continue;
      const acc = this.pool.byId(id);
      if (!acc || acc.status === 'dead') continue;
      if (this.pool.isExcluded(acc)) continue;          // akun utama tak jadi payer
      const c = acc.credit;
      if (c != null && Number(c) < minCredit && acc.creditAt) continue;
      this.visitors.set(visitorId, id);
      return acc;
    }
    let acc = await this.pool.pickAccount({ requireCredit: true, minCredit });
    if (!acc) acc = await this.pool.pickAccount({ requireCredit: true });
    if (!acc) return null;
    this.visitors.set(visitorId, acc.id);
    if (this.vault.pinVisitor) this.vault.pinVisitor(visitorId, acc.id);
    return acc;
  }

  // ---------- bridging sesi utama <-> sesi scratch pool ----------
  aliasOf(sessionId) {
    const rec = this.vault.sessions[sessionId];
    return rec && rec.poolSession ? rec : null;
  }

  async ensurePoolSession(mainSid, userText, acc) {
    const existing = this.aliasOf(mainSid);
    if (existing) {
      const a = this.pool.byId(existing.accountId);
      if (a && a.status !== 'dead') return existing;
    }
    const token = await this.pool.tokenFor(acc);
    const agentId = await this.pool.agentIdFor(acc);
    const poolSid = await this.cloud.createSession(agentId, '_relay ' + (userText || '').slice(0, 40), token);
    const rec = { accountId: acc.id, poolSession: poolSid, at: Date.now() };
    this.vault.data.sessions[mainSid] = rec;
    this.vault.save();
    this.log('bridging sesi: utama ' + mainSid + ' -> pool ' + poolSid + ' (payer ' + acc.id + ')');
    return rec;
  }

  async fetchUpstream(url, opts = {}) {
    const headers = { 'User-Agent': UA, Accept: '*/*', ...(opts.headers || {}) };
    return fetch(url, { ...opts, headers, redirect: 'manual' });
  }

  // Teruskan ke upstream: streaming SSE diteruskan mentah.
  async pipe(req, res, url, token, rawBody, params, upstreamPath, extraHeaders, onFrame, on404) {
    const clean = stripIdentity(params);
    if (!clean.get('client')) clean.set('client', 'desktop');
    const query = clean.toString();
    // PENTING: `url` adalah BASE (host), path disimpan terpisah di upstreamPath.
    const full = url + upstreamPath + (query ? '?' + query : '');
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      Authorization: 'Bearer ' + token,
      'x-timestamp': ts,
      'x-signature': md5(ts + SALT + (rawBody || '')),
      Accept: req.headers.accept || 'application/json',
      'User-Agent': UA,
    };
    if (rawBody) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    if (req.headers.yy) {
      const ms = clean.get('unix') || String(Date.now());
      headers.yy = signYy(upstreamPath + (query ? '?' + query : ''), rawBody, ms);
    }
    if (extraHeaders) Object.assign(headers, extraHeaders);

    const up = await this.fetchUpstream(full, { method: req.method, headers, body: rawBody || undefined });
    // 404 untuk sesi yang sudah tidak ada (mis. sesi lama yang sudah dimigrasi):
    // balas 200 dengan daftar kosong supaya app berhenti mencoba, bukan spam 404.
    if (up.status === 404 && on404) { return on404(); }
    const ctype = up.headers.get('content-type') || '';
    if (ctype.includes('text/event-stream')) {
      res.writeHead(up.status, {
        'Content-Type': ctype, 'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const reader = up.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
        if (onFrame) {
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            try { onFrame(JSON.parse(line.slice(5).trim())); } catch { /* bukan json */ }
          }
        }
      }
      return res.end();
    }
    const buf = Buffer.from(await up.arrayBuffer());
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    delete out['set-cookie'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // ---------- API cloud ----------
  async handleCloudApi({ req, res, path, params, bodyBuffer, visitorId }) {
    const method = req.method;
    const rawBody = bodyBuffer && bodyBuffer.length ? bodyBuffer.toString('utf8') : '';
    const mainAcc = this.mainPoolAccount();

    const createMatch = path.match(/^\/minimax-cloud\/api\/v1\/agent\/([^/]+)\/session$/);
    const msgMatch = path.match(/^\/minimax-cloud\/api\/v1\/session\/([^/]+)\/message$/);
    const isStream = method === 'POST' && /\/session\/[^/]+\/message$/.test(path);
    const targetBase = isStream ? STREAM : APP;

    // 1) CREATE SESSION -> akun utama (sesi & percakapan milik akun utama).
    if (createMatch && method === 'POST') {
      const acc = mainAcc || await this.accountForVisitor(visitorId);
      if (!acc) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ base_resp: { status_code: 50110, status_msg: 'no account' } })); }
      const token = await this.pool.tokenFor(acc);
      const agentId = decodeURIComponent(createMatch[1]);
      const upstreamPath = '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session';
      const out = await this.fetchUpstream(targetBase + upstreamPath + '?client=desktop', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token, 'x-timestamp': String(Math.floor(Date.now() / 1000)),
          'x-signature': md5(String(Math.floor(Date.now() / 1000)) + SALT + rawBody),
          'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA,
        },
        body: rawBody || undefined,
      });
      const buf = Buffer.from(await out.arrayBuffer());
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const sid = j && (j.session_id ?? j.sessionId ?? (j.data && j.data.session_id));
        if (sid) { this.vault.pinSession(String(sid), acc.id); this.vault.save(); }
      } catch { /* bukan json */ }
      const hdrs = buf2Headers(out.headers);
      delete hdrs['content-encoding'];
      delete hdrs['content-length'];
      delete hdrs['set-cookie'];
      hdrs['x-mm-account'] = acc.id;
      res.writeHead(out.status, hdrs);
      return res.end(buf);
    }

    // 2) TURN -> eksekusi di akun POOL (kredit), sesi utama tetap pemiliknya.
    if (msgMatch && method === 'POST') {
      const mainSid = decodeURIComponent(msgMatch[1]);
      const payer = await this.accountForVisitor(visitorId);
      if (!payer) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ base_resp: { status_code: 50110, status_msg: 'no payer account' } })); }
      let userText = '';
      try { userText = (JSON.parse(rawBody).content || ''); } catch { userText = ''; }
      const rec = await this.ensurePoolSession(mainSid, userText, payer);
      const poolSid = rec.poolSession;
      const upstreamPath = '/minimax-cloud/api/v1/session/' + encodeURIComponent(poolSid) + '/message';
      // Body: konten + konteks dari percakapan utama (supaya tetap nyambung).
      let body = rawBody;
      try {
        const j = JSON.parse(rawBody);
        const ctx = await this.mainContext(mainSid, mainAcc);
        const content = ctx ? ctx + '\n\n# PESAN LANJUTAN PENGGUNA\n' + (j.content || '') : (j.content || '');
        j.content = content;
        j.sender = Object.assign({}, j.sender, { session_id: poolSid });
        body = JSON.stringify(j);
      } catch { /* biarkan */ }
      const token = await this.pool.tokenFor(payer);
      // Stream sambil menangkap isi percakapan, lalu:
      //  - simpan transkrip di relay (vault terenkripsi)
      //  - HAPUS sesi scratch di akun pool -> akun lain tetap 0 percakapan
      const captured = [];
      const self = this;
      await this.pipe(req, res, targetBase, token, body, params, upstreamPath, { 'x-mm-account': payer.id }, (frame) => {
        try {
          if (frame.type === 6 && frame.agent_message_chunk) {
            const c = frame.agent_message_chunk;
            if (typeof c.msg_content === 'string' && c.msg_content) {
              captured.push({ role: 'assistant', msg_content: c.msg_content, msg_type: 1, timestamp: Date.now() });
            }
          } else if (frame.type === 2 && frame.agent_message && frame.agent_message.role === 'assistant') {
            const c = frame.agent_message.msg_content || '';
            if (c) {
              const last = captured[captured.length - 1];
              if (last && last.role === 'assistant') { last.msg_content = c; }
              else captured.push({ role: 'assistant', msg_content: c, msg_type: 1, timestamp: Date.now() });
            }
          }
        } catch { /* abaikan */ }
      });
      // Simpan transkrip (gabung dengan yang sudah ada).
      try {
        const prev = self.vault.getTranscript(mainSid) || [];
        const userMsg = { role: 'user', msg_content: userText, msg_type: 1, timestamp: Date.now() };
        const merged = prev.slice();
        if (!merged.length || merged[merged.length - 1].role !== 'user') merged.push(userMsg);
        for (const m of captured) {
          const last = merged[merged.length - 1];
          if (last && last.role === m.role) { last.msg_content = (last.msg_content || '') + m.msg_content; }
          else merged.push(m);
        }
        self.vault.setTranscript(mainSid, merged);
        if (self.onStateChange) { try { self.onStateChange(); } catch { /* abaikan */ } }
      } catch (e) {
        self.log('gagal simpan transkrip: ' + String((e && e.message) || e).slice(0, 120));
      }
      // Ambil daftar pesan LENGKAP dari sesi scratch SEBELUM dihapus: metadata
      // file/attachment ikut tersimpan, bukan cuma teks. Tanpa ini, tile gambar
      // hasil kerja agent tidak bisa dirender ulang setelah reload.
      try {
        const full = await this.cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(poolSid) + '/message', query: { limit: 100 }, token });
        const msgs = (full && (full.messages || (full.data && full.data.messages))) || [];
        if (msgs.length) {
          self.vault.setTranscript(mainSid, msgs);
          if (self.onStateChange) { try { self.onStateChange(); } catch { /* abaikan */ } }
          this.log('transkrip lengkap tersimpan (' + msgs.length + ' pesan)');
        }
      } catch (e) {
        self.log('gagal ambil pesan lengkap: ' + String((e && e.message) || e).slice(0, 120));
      }
      // Beri judul sesi utama dari pesan pengguna. Auto-title vendor tidak jalan
      // karena turn dieksekusi di sesi scratch (akun pool).
      try {
        // Judul hanya ditulis pada turn pertama, bukan tiap pesan.
        const trv = self.vault.getTranscript(mainSid) || [];
        const userTurns = trv.filter((m) => m && m.role === 'user').length;
        if (mainAcc && userTurns <= 1) {
          const t2 = String(userText || '').trim().replace(/\s+/g, ' ').slice(0, 60);
          if (t2) {
            await self.cloud.call({ method: 'PATCH', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(mainSid), body: { title: t2 }, token: await self.pool.tokenFor(mainAcc) });
          }
        }
      } catch (e) {
        self.log('gagal beri judul sesi utama: ' + String((e && e.message) || e).slice(0, 120));
      }
      // Hapus sesi scratch: percakapan TIDAK boleh tersisa di akun pool.
      try {
        await self.cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(poolSid), token });
        self.log('sesi scratch dihapus dari pool: ' + poolSid);
      } catch (e) {
        self.log('gagal hapus sesi scratch: ' + String((e && e.message) || e).slice(0, 120));
      }
      // Lepas alias sesi scratch (sudah dihapus) -> turn berikutnya memakai
      // sesi scratch BARU; konteks diambil dari transkrip vault.
      try {
        const owner = mainAcc ? mainAcc.id : (self.vault.data.sessions[mainSid] || {}).accountId;
        self.vault.data.sessions[mainSid] = { accountId: owner, at: Date.now() };
        self.vault.save();
      } catch (e) { /* abaikan */ }
      return;
    }

    // 3) BACA histori -> dari sesi scratch pool (transkrip asli percakapan).
    if (msgMatch && method === 'GET') {
      const mainSid = decodeURIComponent(msgMatch[1]);
      // Transkrip disimpan relay (sesi scratch di pool sudah dihapus).
      const tr = this.vault.getTranscript(mainSid);
      if (tr && tr.length) {
        // Bentuk respons sama dengan vendor (next_cursor/has_more) supaya
        // app bisa paginasi transkrip dengan benar.
        const payload = { messages: tr, next_cursor: '', last_msg_id: '', has_more: false, base_resp: { status_code: 0, status_msg: 'success' } };
        const out = { ...payload, messages: tr.map((m) => ({
          ...m,                                   // metadata file/attachment ikut
          msg_id: m.msg_id || ('m' + (m.timestamp || 0)),
          role: m.role,
          msg_type: m.msg_type || 1,
          msg_content: typeof m.msg_content === 'string' ? m.msg_content : (m.content || ''),
          timestamp: m.timestamp || Date.now(),
        })) };
        const s = JSON.stringify(out);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
        return res.end(s);
      }
      const acc = mainAcc || await this.accountForVisitor(visitorId);
      if (!acc) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no account' })); }
      const token = await this.pool.tokenFor(acc);
      return this.pipe(req, res, APP, token, '', params, path, { 'x-mm-account': acc.id }, null, () => {
        const empty = { messages: [], base_resp: { status_code: 0, status_msg: 'success' } };
        const s = JSON.stringify(empty);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
        res.end(s);
      });
    }

    // 5) /events (realtime long-poll) -> JAWAB LOKAL, jangan proxy ke upstream.
    //    Upstream tidak pernah menutup koneksi -> Cloudflare 524 di browser.
    if (/\/minimax-cloud\/api\/v1\/events$/.test(path)) {
      return this.localEventStream(res);
    }

    // 4) SIAP-SESI & endpoint umum -> akun utama (percakapan milik akun utama).
    //    Kecuali informasi kredit: yang ditampilkan harus kredit PAYER, kalau tidak
    //    app web menampilkan paywall "Fewer than 1,000 Credits remain".
    if (/\/minimax-cloud\/api\/v1\/(credit|signin)/.test(path)) {
      const payer = await this.accountForVisitor(visitorId);
      if (payer) {
        const tkn = await this.pool.tokenFor(payer);
        return this.pipe(req, res, targetBase, tkn, rawBody, params, path, { 'x-mm-account': payer.id });
      }
    }
    // Berkas/artifact hasil kerja agent milik akun POOL (turn jalan di sesi
    // scratch), jadi identitas utama tak bisa mengunduhnya. Coba dengan token
    // payer sebagai cadangan.
    if (/\/drive\//.test(path)) {
      const acc = mainAcc || await this.accountForVisitor(visitorId);
      if (!acc) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no account' })); }
      const dtoken = await this.pool.tokenFor(acc);
      const dpayer = await this.accountForVisitor(visitorId);
      return this.pipeDrive({
        req, res, targetBase, token: dtoken, rawBody, params, path,
        payer: (dpayer && dpayer.id !== acc.id) ? dpayer : null,
      });
    }
    // Operasi yang MENJALANKAN model (bukan sekadar baca) memakai kredit.
    // Semua operasi seperti itu dialihkan ke akun PAYER; kalau tidak,
    // kredit akun utama ikut turun.
    if (method !== 'GET' && (/\/cron$/.test(path) || /\/message\/?$/.test(path) || /\/message\//.test(path))) {
      const payer = await this.accountForVisitor(visitorId);
      if (payer) {
        const tkn2 = await this.pool.tokenFor(payer);
        this.log('operasi kredit dialihkan ke payer ' + payer.id + ': ' + method + ' ' + path);
        return this.pipe(req, res, targetBase, tkn2, rawBody, params, path, { 'x-mm-account': payer.id });
      }
    }
    const acc = mainAcc || await this.accountForVisitor(visitorId);
    if (!acc) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no account' })); }
    const token = await this.pool.tokenFor(acc);
    // Visibility: catat setiap operasi tulis yang memakai akun utama.
    if (method !== 'GET' && mainAcc && acc.id === mainAcc.id) {
      this.log('PERHATIAN: operasi tulis memakai akun utama: ' + method + ' ' + path);
    }
    return this.pipe(req, res, targetBase, token, rawBody, params, path, { 'x-mm-account': acc.id });
  }

  // Long-poll /events dijawab lokal: SSE singkat lalu ditutup supaya klien
  // reconnect dengan 200 (bukan 524 dari Cloudflare karena upstream menggantung).
  localEventStream(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let closed = false;
    const finish = () => { if (closed) return; closed = true; try { res.end(); } catch { /* ignore */ } };
    res.on('close', finish);
    try { res.write(': relay\n\n'); } catch { /* ignore */ }
    // Tutup sebelum batas 100 detik Cloudflare -> klien reconnect (200).
    const timer = setTimeout(finish, 45000);
    res.on('close', () => clearTimeout(timer));
    return Promise.resolve();
  }

  // Konteks percakapan utama (dipakai untuk menyambung turn berikutnya).
  async mainContext(mainSid, mainAcc) {
    // 1) Transkrip di vault = isi percakapan sebenarnya. Sesi utama di vendor
    //    tidak punya pesan (turnnya jalan di sesi scratch yang dihapus),
    //    jadi sumber konteks yang benar adalah vault.
    const tr = this.vault.getTranscript(mainSid) || [];
    const tlines = [];
    for (const m of tr) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const t = typeof m.msg_content === 'string' ? m.msg_content.trim() : '';
      if (t) tlines.push(m.role + ': ' + t);
    }
    if (tlines.length) return tlines.slice(-24).join('\n').slice(-6000);
    // 2) Fallback: baca dari sesi utama di vendor.
    if (!mainAcc) return '';
    try {
      const token = await this.pool.tokenFor(mainAcc);
      const res = await this.cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(mainSid) + '/message', query: { limit: 50 }, token });
      const msgs = res.messages || (res.data && res.data.messages) || [];
      const lines = [];
      for (const m of msgs) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
        const t = typeof m.msg_content === 'string' ? m.msg_content.trim() : '';
        if (t) lines.push(m.role + ': ' + t);
      }
      return lines.slice(-24).join('\n').slice(-6000);
    } catch { return ''; }
  }

  // ---------- API akun: identitas diteruskan apa adanya ----------
  async handleAccountApi({ req, res, path, params, bodyBuffer, visitorId }) {
    const clean = new URLSearchParams(params);
    if (!clean.get('client')) clean.set('client', 'desktop');
    const query = clean.toString();
    const rawBody = bodyBuffer && bodyBuffer.length ? bodyBuffer.toString('utf8') : '';
    const headers = { 'User-Agent': UA, Accept: req.headers.accept || 'application/json' };
    if (rawBody) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    if (req.headers.token) headers.token = req.headers.token;
    if (req.headers.yy) headers.yy = req.headers.yy;
    if (req.headers['x-timestamp']) headers['x-timestamp'] = req.headers['x-timestamp'];
    if (req.headers['x-signature']) headers['x-signature'] = req.headers['x-signature'];

    let up = await this.fetchUpstream(ACCOUNT + path + (query ? '?' + query : ''), { method: req.method, headers, body: rawBody || undefined });
    if (up.status === 404) {
      up = await this.fetchUpstream(APP + path + (query ? '?' + query : ''), { method: req.method, headers, body: rawBody || undefined });
    }
    let buf = Buffer.from(await up.arrayBuffer());
    // Informasi kredit harus menunjuk PAYER, bukan akun utama. Kalau tidak, app
    // menampilkan paywall "Fewer than 1,000 Credits remain" padahal tagihan
    // sebenarnya dibayar akun pool.
    if (/commerce|get_membership_info/.test(path) && up.status === 200) {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const payer = await this.accountForVisitor(visitorId);
        if (payer) {
          let credit = payer.credit != null ? Number(payer.credit) : 0;
          if (!credit || Date.now() - Number(payer.creditAt || 0) > 60000) {
            try { const c = await this.pool.creditFor(payer); credit = c.remaining; } catch { /* pakai cache */ }
          }
          if (credit > 0) {
            const s = credit.toFixed(3);
            j.total_remains_credit = credit;
            j.opcredit_balance = credit;
            j.op_credit_summary = Object.assign({}, j.op_credit_summary || {}, {
              total_remaining_amount: s, free_remaining_amount: s,
            });
            buf = Buffer.from(JSON.stringify(j), 'utf8');
          }
        }
      } catch (e) { /* biarkan */ }
    }
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    delete out['set-cookie'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // ---------- halaman & aset ----------
  async handleApp({ req, res, path }) {
    const up = await this.fetchUpstream(APP + path, { method: 'GET', headers: { 'User-Agent': UA, Accept: req.headers.accept || 'text/html,application/xhtml+xml,*/*' } });
    const ctype = up.headers.get('content-type') || '';
    const buf = Buffer.from(await up.arrayBuffer());
    if (ctype.includes('text/html')) {
      let html = buf.toString('utf8');
      const inject = '<script src="/__mm/inject.js" data-mm-relay="1"></script>'
        + '<meta name="mobile-web-app-capable" content="yes"/>';
      // Buang preload yang tidak pernah dipakai (pixel marketing, analytics, chunk
      // yang dimuat app sendiri) -> console browser bersih.
      html = html.replace(/<link[^>]*rel="preload"[^>]*>/g, (m) => {
        if (/facebook\.com|googletagmanager\.com/.test(m)) return '';
        return m.replace('rel="preload"', 'rel="prefetch"');
      });
      html = html.includes('</head>') ? html.replace('</head>', inject + '</head>') : inject + html;
      const out = buf2Headers(up.headers);
      delete out['content-length'];
      res.writeHead(up.status, out);
      return res.end(Buffer.from(html, 'utf8'));
    }
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // Baca berkas/artifact. File hasil kerja agent milik akun POOL, sehingga
  // akun utama tidak bisa mengunduhnya -> coba token payer sebagai cadangan.
  async pipeDrive({ req, res, targetBase, token, rawBody, params, path, payer }) {
    const clean = stripIdentity(params);
    if (!clean.get('client')) clean.set('client', 'desktop');
    const query = clean.toString();
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      Authorization: 'Bearer ' + token,
      'x-timestamp': ts,
      'x-signature': md5(ts + SALT + (rawBody || '')),
      Accept: req.headers.accept || 'application/json',
      'User-Agent': UA,
    };
    if (rawBody) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    if (req.headers.yy) {
      const ms = clean.get('unix') || String(Date.now());
      headers.yy = signYy(path + (query ? '?' + query : ''), rawBody, ms);
    }
    const full = targetBase + path + (query ? '?' + query : '');
    const readJson = (b) => { try { const j = JSON.parse(b.toString('utf8')); const c = j && j.base_resp && Number(j.base_resp.status_code); return c && c !== 0 ? { code: c, msg: (j.base_resp || {}).status_msg } : null; } catch { return null; } };
    let up = await this.fetchUpstream(full, { method: req.method, headers, body: rawBody || undefined });
    let buf = Buffer.from(await up.arrayBuffer());
    let bad = up.status !== 200 || !!readJson(buf);
    if (bad && payer) {
      try {
        const pToken = await this.pool.tokenFor(payer);
        const ph = Object.assign({}, headers, { Authorization: 'Bearer ' + pToken });
        const pUp = await this.fetchUpstream(full, { method: req.method, headers: ph, body: rawBody || undefined });
        const pBuf = Buffer.from(await pUp.arrayBuffer());
        if (pUp.status === 200 && !readJson(pBuf)) {
          buf = pBuf; up = pUp;
          this.log('drive/file diambil dengan token payer ' + payer.id + ': ' + path);
        }
      } catch (e) { /* abaikan */ }
    }
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    delete out['set-cookie'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // ---------- sesi injected (akun utama) ----------
  async mainSession() {
    const now = Date.now();
    if (this._mainSession && this._mainSession.exp > now + 3600000) return this._mainSession;
    const r = await this.webLogin(this.mainAccount.email, this.mainAccount.password);
    if (!r.ok) throw new Error(r.error);
    let exp = now + 12 * 3600 * 1000;
    try {
      const payload = JSON.parse(Buffer.from(String(r.token).split('.')[1], 'base64url').toString('utf8'));
      if (payload && payload.exp) exp = Number(payload.exp) * 1000;
    } catch { /* default */ }
    this._mainSession = { token: r.token, userDetail: r.userDetail, uuid: r.uuid, deviceId: r.deviceId, userInfo: r.userInfo, exp };
    this.log('sesi akun utama diperbarui (exp ' + new Date(exp).toISOString() + ')');
    return this._mainSession;
  }

  async handleSession({ req, res }) {
    if (!this.mainAccount) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'auto-login tidak dikonfigurasi' }));
    }
    let r;
    try { r = await this.mainSession(); }
    catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String((e && e.message) || e).slice(0, 160) }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ token: r.token, userDetail: r.userDetail, uuid: r.uuid, deviceId: r.deviceId, userInfo: r.userInfo }));
  }
}
