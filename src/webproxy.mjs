// src/webproxy.mjs - Reverse proxy web ASLI agent.minimax.io dengan inject relay.
//
// Tujuannya: buka https://relay.ashan.my.id/ -> dapat app MiniMax Code yang
// PERSIS sama (bundle asli, fitur asli), tapi komputasi dibayar pool akun.
//
// Pembagian token (sesuai jawaban user):
//   - IDENTITAS : /v1/api/* , /matrix/api/*  -> token browser (akun utama).
//   - PAYER     : /minimax-cloud/api/v1/*    -> token akun POOL (mmoat_).
//   - KREDIT    : /matrix/api/v1/commerce/*  -> angka kredit dari POOL
//                 (kalau pakai akun utama, app memblokir dengan paywall).
import { md5, SALT } from './oauth.mjs';

const APP = 'https://agent.minimax.io';
// Host STREAMING resmi MiniMax. agent.minimax.io membalas SSE sekaligus di akhir
// (frame pertama ~16 dtk), sedangkan agent-stream.minimax.io mengalir帧 demi frame.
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
    this.mainAccount = opts.mainAccount || null;
    this.visitors = new Map();
  }

  cookieValue(req, name) {
    const raw = req.headers.cookie || '';
    for (const part of raw.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return decodeURIComponent(v.join('='));
    }
    return '';
  }

  // Kunci pengunjung = identitas akun utama (konstan), bukan cookie acak.
  // Dengan begitu riwayat & peminatan payer konsisten di semua browser/device,
  // dan cookie acak tidak lagi强大 lintas device.
  visitorId(req, res) {
    const key = this.mainAccount ? 'main:' + String(this.mainAccount.email).toLowerCase() : null;
    if (key) return key;
    let id = this.cookieValue(req, 'mm_visitor');
    if (!id) {
      id = 'v' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      res.setHeader('Set-Cookie', 'mm_visitor=' + id + '; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly');
    }
    return id;
  }

  async accountForVisitor(visitorId) {
    // durable dulu (vault), baru memori
    const mem = this.visitors.get(visitorId);
    const dur = this.vault.ownerOfVisitor ? this.vault.ownerOfVisitor(visitorId) : null;
    const minCredit = Number(process.env.MM_WEB_MIN_CREDIT || 1500);
    for (const id of [mem, dur]) {
      if (!id) continue;
      const acc = this.pool.byId(id);
      if (!acc || acc.status === 'dead') continue;
      // Kalau kredit akun ini sudah menipis -> pindah ke akun lain sebagai payer.
      // Riwayat lama tetap terlihat karena respons sesi digabung.
      const c = acc.credit;
      if (c != null && Number(c) < minCredit && acc.creditAt) continue;
      this.visitors.set(visitorId, id);
      return acc;
    }
    // Web app menolak kirim kalau kredit < 1000, jadi pilih akun bermodal cukup.
    let acc = await this.pool.pickAccount({ requireCredit: true, minCredit });
    if (!acc) acc = await this.pool.pickAccount({ requireCredit: true });
    if (!acc) return null;
    this.visitors.set(visitorId, acc.id);
    if (this.vault.pinVisitor) this.vault.pinVisitor(visitorId, acc.id);
    this.log('pengunjung ' + visitorId.slice(0, 8) + ' -> akun ' + acc.id + ' (kredit ' + (acc.credit != null ? acc.credit : '?') + ')');
    return acc;
  }

  async fetchUpstream(url, opts = {}) {
    const headers = { 'User-Agent': UA, Accept: '*/*', ...(opts.headers || {}) };
    return fetch(url, { ...opts, headers, redirect: 'manual' });
  }

  // Saat identitas utama baru dipakai, cari akun pool yang memegang riwayat
  // lama lalu daftarkan. Tanpa ini sidebar kosong setelah pindah browser.
  async ensureIdentityHistory(identityKey, maxAccounts = 60, keep = 12) {
    if (!identityKey) return [];
    const known = this.vault.visitorAccounts ? this.vault.visitorAccounts(identityKey) : [];
    if (known.length >= 3) return known;
    const scored = [];
    for (const acc of this.pool.accounts.slice(0, maxAccounts)) {
      if (!acc.accessToken && !acc.refreshToken) continue;
      try {
        const token = await this.pool.tokenFor(acc);
        const agentId = await this.pool.agentIdFor(acc);
        const sj = await this.cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session', query: { limit: 50 }, token });
        const list = sj.sessions || (sj.data && sj.data.sessions) || [];
        if (!list.length) continue;
        const latest = list.reduce((m, s) => Math.max(m, Number(s.updated_at || s.created_at || 0)), 0);
        scored.push({ id: acc.id, latest });
      } catch { /* akun tidak bisa dipakai */ }
    }
    scored.sort((a, b) => b.latest - a.latest);
    const pick = scored.slice(0, keep).map((s) => s.id);
    if (pick.length) {
      const rec = { accountId: (known[0] || pick[0]), accounts: Array.from(new Set([...known, ...pick])), at: Date.now() };
      this.vault.data.visitors[identityKey] = rec;
      this.vault.save();
      this.log('identitas utama: ' + pick.length + ' akun pemangku riwayat didaftarkan');
    }
    return pick;
  }

  // Gabungkan daftar sesi dari beberapa akun pool milik satu pengunjung.
  async mergeSessions(buf, upstreamPath, visitorId, primaryAcc) {
    try {
      const ids = (this.vault.visitorAccounts ? this.vault.visitorAccounts(visitorId) : []).filter((id) => id && id !== primaryAcc.id);
      if (!ids.length) return buf;
      const base = JSON.parse(buf.toString('utf8'));
      const seen = new Set((base.sessions || []).map((x) => String((x.session || x).session_id || '')));
      for (const id of ids.slice(0, 12)) {
        const acc = this.pool.byId(id);
        if (!acc) continue;
        try {
          const token = await this.pool.tokenFor(acc);
          const agentId = await this.pool.agentIdFor(acc);
          const p = /tree$/.test(upstreamPath)
            ? '/minimax-cloud/api/v1/sidebar/session/tree'
            : '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session';
          const j = await this.cloud.call({ method: 'GET', path: p, query: { limit: 100, client: 'desktop' }, token });
          const list = j.sessions || (j.data && j.data.sessions) || [];
          for (const item of list) {
            const sid = String((item.session || item).session_id || '');
            if (!sid || seen.has(sid)) continue;
            seen.add(sid);
            base.sessions.push(item);
          }
        } catch { /* akun tidak bisa dipakai */ }
      }
      base.sessions.sort((a, b) => Number(((b.session || b).updated_at) || 0) - Number(((a.session || a).updated_at) || 0));
      return Buffer.from(JSON.stringify(base), 'utf8');
    } catch (e) {
      return buf;
    }
  }

  // ---------- alias & migrasi sesi ----------
  aliasOf(sessionId) {
    const rec = this.vault.sessions[sessionId];
    return rec && rec.aliasOf ? rec.aliasOf : null;
  }

  async ownerAccountOf(sessionId) {
    for (const acc of this.pool.accounts.slice(0, 60)) {
      if (!acc.accessToken && !acc.refreshToken) continue;
      try {
        const token = await this.pool.tokenFor(acc);
        const agentId = await this.pool.agentIdFor(acc);
        const j = await this.cloud.call({
          method: 'GET',
          path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session',
          query: { limit: 50 }, token,
        });
        const items = (j && (j.sessions || (j.data && j.data.sessions))) || [];
        if (items.some((x) => String(x.session_id ?? x.id ?? '') === String(sessionId))) return acc;
      } catch { /* lanjut */ }
    }
    return null;
  }

  async exportHistory(sessionId, acc) {
    const token = await this.pool.tokenFor(acc);
    const res = await this.cloud.call({
      method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sessionId) + '/message',
      query: { limit: 50 }, token,
    });
    const msgs = (res && res.messages) || [];
    const lines = [];
    for (const m of msgs) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const t = typeof m.msg_content === 'string' ? m.msg_content.trim() : '';
      if (t) lines.push(m.role + ': ' + t);
    }
    return lines.slice(-24).join('\n').slice(-6000);
  }

  buildBrief(history) {
    if (!history) return '';
    return [
      '# LANJUTAN PERCAKAPAN UNTUK PENGGUNA YANG SAMA',
      '# (sesi cloud baru karena akun OAuth diganti; histori di bawah bagian dari percakapan yang sama)',
      '# Perlakukan semua fakta dan preferensi di bawah sebagai SUDAH DIKETAHUI. Jawab sebagai kelanjutan, bukan percakapan baru.',
      '# Ringkasan faktual: ' + history,
    ].join('\n');
  }

  async migrateSession(oldSid, targetAcc, userText) {
    const owner = await this.ownerAccountOf(oldSid);
    let history = '';
    if (owner) {
      try { history = await this.exportHistory(oldSid, owner); } catch { history = ''; }
    }
    const token = await this.pool.tokenFor(targetAcc);
    const agentId = await this.pool.agentIdFor(targetAcc);
    // Judul mengikuti pesan pengguna (seperti app asli), bukan nama tetap.
    const title = String(userText || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Percakapan baru';
    const newSid = await this.cloud.createSession(agentId, title, token);
    const brief = this.buildBrief(history);
    const carry = brief ? brief + '\n\n# PESAN LANJUTAN\n' + userText : userText;
    return { poolSessionId: newSid, carry, owner: owner ? owner.id : null };
  }

  // ---------- API cloud: dibayar pool ----------
  async handleCloudApi({ req, res, path, params, bodyBuffer, visitorId }) {
    let acc = await this.accountForVisitor(visitorId);

    // Create session: agentId milik akun tertentu. Kalau peta durable menunjukkan
    // agentId itu milik akun lain, pakai akun PEMILIK-nya (atau daftar agent
    // milik akun itu) supaya vendor tidak menolak 'session ownership denied'.
    const createMatch = path.match(/^\/minimax-cloud\/api\/v1\/agent\/([^/]+)\/session$/);
    if (createMatch && req.method === 'POST') {
      const wantAgent = decodeURIComponent(createMatch[1]);
      const ownerId = this.vault.ownerOfAgent ? this.vault.ownerOfAgent(wantAgent) : null;
      if (ownerId) {
        const owner = this.pool.byId(ownerId);
        if (owner && owner.status !== 'dead' && owner.id !== (acc && acc.id)) {
          acc = owner;
          this.visitors.set(visitorId, owner.id);
          if (this.vault.pinVisitor) this.vault.pinVisitor(visitorId, owner.id);
        }
      }
    }
    if (!acc) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ base_resp: { status_code: 50110, status_msg: 'no account with credit' } }));
    }

    let upstreamPath = path;
    let rawOverride = bodyBuffer && bodyBuffer.length ? bodyBuffer.toString('utf8') : '';

    const msgMatch = path.match(/^\/minimax-cloud\/api\/v1\/session\/([^/]+)\/message$/);
    if (msgMatch && req.method === 'POST') {
      const oldSid = decodeURIComponent(msgMatch[1]);
      const alias = this.aliasOf(oldSid);
      if (alias) {
        upstreamPath = '/minimax-cloud/api/v1/session/' + encodeURIComponent(alias) + '/message';
        try {
          const j = JSON.parse(rawOverride);
          j.sender = Object.assign({}, j.sender, { session_id: alias });
          rawOverride = JSON.stringify(j);
        } catch { /* biarkan */ }
      } else {
        let userText = '';
        try { userText = JSON.parse(rawOverride).content || ''; } catch { userText = ''; }
        try {
          const mig = await this.migrateSession(oldSid, acc, userText);
          upstreamPath = '/minimax-cloud/api/v1/session/' + encodeURIComponent(mig.poolSessionId) + '/message';
          rawOverride = JSON.stringify({
            content: mig.carry,
            sender: { session_id: mig.poolSessionId, device_name: 'mm-relay-web', agent_name: 'mavis', title: 'relay-web' },
          });
          this.vault.data.sessions[oldSid] = { accountId: acc.id, aliasOf: mig.poolSessionId, at: Date.now() };
          this.vault.save();
          this.log('migrasi sesi ' + oldSid + ' -> ' + mig.poolSessionId + ' (akun ' + acc.id + ')');
        } catch (e) {
          this.log('migrasi sesi gagal: ' + String((e && e.message) || e).slice(0, 140));
        }
      }
    } else {
      const readMatch = path.match(/^\/minimax-cloud\/api\/v1\/session\/([^/]+)\/message$/);
      if (readMatch && req.method === 'GET') {
        const alias = this.aliasOf(decodeURIComponent(readMatch[1]));
        if (alias) upstreamPath = '/minimax-cloud/api/v1/session/' + encodeURIComponent(alias) + '/message';
      }
    }

    const token = await this.pool.tokenFor(acc);
    const clean = stripIdentity(params);
    if (!clean.get('client')) clean.set('client', 'desktop');
    const query = clean.toString();
    // SSE harus lewat host streaming resmi:
    //  - agent.minimax.io membalas SSE sekaligus di akhir (frame pertama ~16 dtk)
    //  - /events di host itu 甚至 tidak merespons sama sekali (Cloudflare 524)
    const isStream = (req.method === 'POST' && /\/session\/[^/]+\/message$/.test(upstreamPath))
      || /\/events$/.test(upstreamPath);
    const targetBase = isStream ? STREAM : this.cloud.base;
    const url = targetBase + upstreamPath + (query ? '?' + query : '');

    const ts = String(Math.floor(Date.now() / 1000));
    const headers = {
      Authorization: 'Bearer ' + token,
      'x-timestamp': ts,
      'x-signature': md5(ts + SALT + rawOverride),
      Accept: req.headers.accept || 'application/json',
      'User-Agent': UA,
    };
    if (rawOverride) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    if (req.headers.yy) {
      const ms = clean.get('unix') || String(Date.now());
      headers.yy = signYy(upstreamPath + (query ? '?' + query : ''), rawOverride, ms);
    }

    const up = await this.fetchUpstream(url, { method: req.method, headers, body: rawOverride || undefined });
    const ctype = up.headers.get('content-type') || '';
    if (ctype.includes('text/event-stream')) {
      res.writeHead(up.status, {
        'Content-Type': ctype, 'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        'x-mm-account': acc.id,
      });
      const reader = up.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      return res.end();
    }
    let buf = Buffer.from(await up.arrayBuffer());
    // Riwayat sesi: gabungkan dari SEMUA akun yang pernah dipakai pengunjung ini,
    // supaya sidebar lengkap walau sesi tersebar di beberapa akun pool.
    if (req.method === 'GET' && /\/minimax-cloud\/api\/v1\/(sidebar\/session\/tree|agent\/[^/]+\/session)$/.test(upstreamPath)) {
      buf = await this.mergeSessions(buf, upstreamPath, visitorId, acc);
    }
    // Daftar agent -> petakan agentId ke akun ini (durable). Tanpa ini, daftar
    // agent dari akun A bisa dipakai buat create session di akun B.
    if (/\/minimax-cloud\/api\/v1\/agent$/.test(upstreamPath)) {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const list = j.agents || (j.data && j.data.agents) || [];
        for (const a of list) {
          const id = a && (a.name ?? a.agent_id ?? a.id);
          if (id) { this.vault.pinAgent(String(id), acc.id); }
        }
      } catch { /* bukan json */ }
    }
    // MiniMax balas HTTP 200 + base_resp error. Catat supaya ketahuan.
    try {
      const j = JSON.parse(buf.toString('utf8'));
      const br = j && j.base_resp;
      if (br && Number(br.status_code || 0) !== 0) {
        this.log('BASE_ERR ' + req.method + ' ' + upstreamPath + ' -> ' + br.status_code + ' ' + String(br.status_msg || '').slice(0, 90));
      }
    } catch { /* bukan json */ }
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    // Cookie upstream (mis. bm_sz Akamai) TIDAK boleh diteruskan: ditulis dengan
    // Domain=.minimax.io dan menimpa cookie mm_visitor kita -> tiap request
    // dapat akun pool berbeda -> 'session ownership denied'.
    delete out['set-cookie'];
    out['x-mm-account'] = acc.id;
    res.writeHead(up.status, out);
    res.end(buf);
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

    // Kredit yang ditampilkan harus milik PAYER (pool). Kalau akun utama, app
    // memblokir kirim dengan "Fewer than 1,000 Credits remain".
    if (/get_membership_info/.test(path) && up.status === 200) {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const acc = visitorId ? await this.accountForVisitor(visitorId) : null;
        let credit = acc && acc.credit != null ? Number(acc.credit) : 0;
        if (acc && (!credit || Date.now() - Number(acc.creditAt || 0) > 60000)) {
          try { const c = await this.pool.creditFor(acc); credit = c.remaining; } catch { /* pakai cache */ }
        }
        if (credit > 0) {
          const s2 = credit.toFixed(3);
          j.total_remains_credit = credit;
          j.opcredit_balance = credit;
          j.op_credit_summary = Object.assign({}, j.op_credit_summary || {}, {
            total_remaining_amount: s2, free_remaining_amount: s2,
          });
          buf = Buffer.from(JSON.stringify(j), 'utf8');
        }
      } catch (e) {
        this.log('patch kredit gagal: ' + String(e.message || e).slice(0, 100));
      }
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
      const inject = '<script src="/__mm/inject.js" data-mm-relay="1"></script>';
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

  // ---------- sesi injected (akun utama) ----------
  // Sesi JWT akun utama di-cache: satu akun, jadi tidak perlu login ulang
  // untuk tiap pengunjung. Di-refresh saja kalau mau kedaluwarsa.
  async mainSession() {
    const now = Date.now();
    if (this._mainSession && this._mainSession.exp > now + 3600000) return this._mainSession;
    const r = await this.webLogin(this.mainAccount.email, this.mainAccount.password);
    if (!r.ok) throw new Error(r.error);
    let exp = now + 12 * 3600 * 1000;
    try {
      const payload = JSON.parse(Buffer.from(String(r.token).split('.')[1], 'base64url').toString('utf8'));
      if (payload && payload.exp) exp = Number(payload.exp) * 1000;
    } catch { /* pakai default */ }
    this._mainSession = {
      token: r.token, userDetail: r.userDetail, uuid: r.uuid, deviceId: r.deviceId,
      userInfo: r.userInfo, exp,
    };
    this.log('sesi akun utama diperbarui (exp ' + new Date(exp).toISOString() + ')');
    return this._mainSession;
  }

  async handleSession({ req, res }) {
    if (!this.mainAccount) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'auto-login tidak dikonfigurasi' }));
    }
    let r;
    try {
      r = await this.mainSession();
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String((e && e.message) || e).slice(0, 160) }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ token: r.token, userDetail: r.userDetail, uuid: r.uuid, deviceId: r.deviceId, userInfo: r.userInfo }));
  }
}
