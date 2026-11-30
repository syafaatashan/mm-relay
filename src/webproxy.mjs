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

  visitorId(req, res) {
    let id = this.cookieValue(req, 'mm_visitor');
    if (!id) {
      id = 'v' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      res.setHeader('Set-Cookie', 'mm_visitor=' + id + '; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly');
    }
    return id;
  }

  async accountForVisitor(visitorId) {
    const pinned = this.visitors.get(visitorId);
    if (pinned) {
      const acc = this.pool.byId(pinned);
      if (acc && acc.status !== 'dead') return acc;
    }
    // Web app menolak kirim kalau kredit < 1000, jadi pilih akun bermodal cukup.
    const minCredit = Number(process.env.MM_WEB_MIN_CREDIT || 1500);
    let acc = await this.pool.pickAccount({ requireCredit: true, minCredit });
    if (!acc) acc = await this.pool.pickAccount({ requireCredit: true });
    if (!acc) return null;
    this.visitors.set(visitorId, acc.id);
    this.log('pengunjung ' + visitorId.slice(0, 8) + ' -> akun ' + acc.id + ' (kredit ' + (acc.credit != null ? acc.credit : '?') + ')');
    return acc;
  }

  async fetchUpstream(url, opts = {}) {
    const headers = { 'User-Agent': UA, Accept: '*/*', ...(opts.headers || {}) };
    return fetch(url, { ...opts, headers, redirect: 'manual' });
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
    const newSid = await this.cloud.createSession(agentId, 'mm-relay-web', token);
    const brief = this.buildBrief(history);
    const carry = brief ? brief + '\n\n# PESAN LANJUTAN\n' + userText : userText;
    return { poolSessionId: newSid, carry, owner: owner ? owner.id : null };
  }

  // ---------- API cloud: dibayar pool ----------
  async handleCloudApi({ req, res, path, params, bodyBuffer, visitorId }) {
    const acc = await this.accountForVisitor(visitorId);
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
    const url = this.cloud.base + upstreamPath + (query ? '?' + query : '');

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
    const buf = Buffer.from(await up.arrayBuffer());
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

  // ---------- sesi injected ----------
  async handleSession({ req, res }) {
    if (!this.mainAccount) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'auto-login tidak dikonfigurasi' }));
    }
    const r = await this.webLogin(this.mainAccount.email, this.mainAccount.password);
    if (!r.ok) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: r.error }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ token: r.token, userDetail: r.userDetail, uuid: r.uuid, deviceId: r.deviceId, userInfo: r.userInfo }));
  }
}
