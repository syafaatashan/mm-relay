// src/cloud.mjs - Klien API MiniMax Code Cloud (https://agent.minimax.io).
// Signing: x-timestamp (unix detik) + x-signature = md5(ts + salt + rawBody).
// Header: Authorization Bearer <accessToken>. Query wajib: client=desktop.
// Semua error MiniMax datang sebagai HTTP 200 + base_resp.status_code != 0.
import { md5, SALT, CLOUD } from './oauth.mjs';

export const ERR = {
  CREDIT: 'credit_exhausted',
  AUTH: 'auth_invalid',
  OWNERSHIP: 'session_ownership_denied',
  SESSION_BUSY: 'session_not_idle',
  RATE: 'rate_limited',
  HTTP: 'http_error',
};

export function baseStatus(json) {
  const b = json && json.base_resp;
  if (!b) return 0;
  const n = Number(b.status_code || 0);
  return Number.isFinite(n) ? n : 0;
}

export function baseMessage(json) {
  const b = json && json.base_resp;
  return b ? String(b.status_msg || '') : '';
}

export function classifyError(status, body) {
  const txt = typeof body === 'string' ? body : JSON.stringify(body || {});
  if (status === 401 || /invalid access token|token expired|unauthorized/i.test(txt)) return ERR.AUTH;
  if (/1406010061/i.test(txt) || /session ownership denied/i.test(txt)) return ERR.OWNERSHIP;
  if (/1406010091/i.test(txt) || /session[_ ]not[_ ]idle/i.test(txt)) return ERR.SESSION_BUSY;
  if (/50110|insufficient balance|1008/i.test(txt)) return ERR.CREDIT;
  if (status === 429) return ERR.RATE;
  return ERR.HTTP;
}

export class CloudError extends Error {
  constructor(message, kind, extra) {
    super(message);
    this.kind = kind;
    Object.assign(this, extra || {});
  }
}

// Query param check-in yang WAJIB lengkap; tanpa timezone_id -> 1406010011.
export function signinParams(overrides) {
  return Object.assign({
    device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201',
    unix: String(Date.now()), timezone_offset: '28800', timezone_id: 'Asia/Makassar',
    lang: 'en', sys_language: 'en', uuid: 'mm-relay', device_id: 'mm-relay',
    os_name: 'Windows', browser_name: 'chrome', device_memory: '4', cpu_core_num: '8',
    browser_language: 'en-US', browser_platform: 'Win32',
    screen_width: '1280', screen_height: '720', client: 'web',
  }, overrides || {});
}

// Host streaming resmi MiniMax. agent.minimax.io membalas SSE sekaligus di akhir
// (frame pertama ~16 dtk); agent-stream.minimax.io mengalir (frame pertama ~0,6 dtk).
export const STREAM_BASE = 'https://agent-stream.minimax.io';

export class MiniMaxCloud {
  constructor(opts) {
    this.base = (opts && opts.base || CLOUD).replace(/\/+$/, '');
    this.salt = (opts && opts.salt) || SALT;
    this.log = (opts && opts.log) || (() => {});
    this.timeoutMs = (opts && opts.timeoutMs) || 90000;
  }

  headers(token, raw) {
    const ts = String(Math.floor(Date.now() / 1000));
    return {
      Authorization: 'Bearer ' + token,
      'x-timestamp': ts,
      'x-signature': md5(ts + this.salt + (raw || '')),
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
    };
  }

  url(path, query) {
    const u = new URL(this.base + path);
    const all = Object.assign({}, query || {}, { client: 'desktop' });
    for (const [k, v] of Object.entries(all)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async call({ method = 'GET', path, query, body, token, timeoutMs, raw }) {
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const headers = this.headers(token, rawBody);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(this.url(path, query), {
      method, headers, body: body === undefined ? undefined : rawBody,
      signal: AbortSignal.timeout(timeoutMs || this.timeoutMs),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    if (!res.ok) {
      throw new CloudError('MM ' + method + ' ' + path + ' HTTP ' + res.status, classifyError(res.status, text), { status: res.status, body: json || text, path });
    }
    if (json !== undefined && baseStatus(json) !== 0) {
      throw new CloudError('MM ' + method + ' ' + path + ' base_resp ' + baseStatus(json) + ' ' + baseMessage(json),
        classifyError(200, text), { status: res.status, baseCode: baseStatus(json), baseMsg: baseMessage(json), body: json, path });
    }
    return raw ? text : json;
  }

  async credit(token) {
    const j = await this.call({ method: 'GET', path: '/minimax-cloud/api/v1/credit/details', token });
    const details = (j && j.details) || [];
    const n = (x) => Number(x || 0);
    return {
      remaining: details.reduce((s, d) => s + n(d.remaining_amount), 0),
      granted: details.reduce((s, d) => s + n(d.granted_amount), 0),
      consumed: details.reduce((s, d) => s + n(d.consumed_amount), 0),
      expireAtMs: details.map((d) => Number(d.expire_at_ms || 0)).filter(Boolean).sort((a, b) => b - a)[0] || 0,
      entries: details.length,
    };
  }

  async signinStatus(token, timezone) {
    const j = await this.call({ method: 'GET', path: '/minimax-cloud/api/v1/signin/status', query: signinParams({ timezone_id: timezone || 'Asia/Makassar' }), token });
    const days = (j && j.data && j.data.days) || [];
    const today = days.find((d) => d.is_today) || null;
    return { claimedToday: !!(today && today.status === 3), today, points: today ? Number(today.points || 0) : 0 };
  }

  async claimSignin(token, timezone) {
    const j = await this.call({ method: 'POST', path: '/minimax-cloud/api/v1/signin/claim', query: signinParams({ timezone_id: timezone || 'Asia/Makassar' }), body: {}, token });
    const d = (j && j.data) || {};
    return { claimResult: Number(d.claim_result || 0), points: Number(d.points || 0), dayNo: d.day_no };
  }

  async listAgents(token) {
    const j = await this.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', token });
    const agents = (j && (j.agents || (j.data && j.data.agents))) || [];
    return Array.isArray(agents) ? agents : [];
  }

  async resolveAgentId(token) {
    const agents = await this.listAgents(token);
    const pick = agents.find((a) => a.agent_role === 'mavis')
      || agents.find((a) => a.agent_role === 'chat')
      || agents.find((a) => a.name && String(a.name).length > 3)
      || agents[0];
    if (!pick) return null;
    return { agentId: String(pick.name ?? pick.agent_id ?? pick.id ?? ''), role: pick.agent_role || '', displayName: pick.display_name || '' };
  }

  async createSession(agentId, title, token) {
    const j = await this.call({ method: 'POST', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session', body: { title: title || 'mm-relay' }, token });
    const sid = j && (j.session_id ?? j.sessionId ?? (j.data && j.data.session_id));
    if (!sid) throw new CloudError('createSession tanpa session_id', ERR.HTTP, { body: j });
    return String(sid);
  }

  async getSession(sid, token) {
    return this.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token });
  }

  async listMessages(sid, token, limit) {
    return this.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/message', query: { limit: limit || 50, include_attachment_read_urls: 'false' }, token });
  }

  async archiveSession(sid, token) {
    try {
      await this.call({ method: 'POST', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/archive', token });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e).slice(0, 140) };
    }
  }

  // SSE message. Return objek ReadableStream response agar relay bisa meneruskan mentah.
  async streamMessage(sid, content, token, opts) {
    const o = opts || {};
    const body = {
      content,
      sender: { session_id: sid, device_name: o.deviceName || 'mm-relay', agent_name: o.agentName || 'mm-relay', title: o.title || 'relay' },
    };
    const rawBody = JSON.stringify(body);
    const headers = this.headers(token, rawBody);
    headers['Content-Type'] = 'application/json';
    headers['Accept'] = 'text/event-stream';
    // SSE -> HOST STREAMING. Host biasa (agent.minimax.io) membalas SSE
    // sekaligus di akhir turn (frame pertama ~16 dtk) -> teks baru muncul
    // setelah selesai. Host streaming mengalir frame demi frame.
    const url = this.url('/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/message');
    const target = url.replace(/^https?:\/\/[^/]+/, STREAM_BASE);
    const res = await fetch(target, {
      method: 'POST', headers, body: rawBody, signal: AbortSignal.timeout(o.timeoutMs || 900000),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new CloudError('MM POST message HTTP ' + res.status, classifyError(res.status, text), { status: res.status, body: text.slice(0, 300) });
    }
    return res;
  }
}

// Parse SSE jadi teks + deteksi error base_resp (error MiniMax arrive di dalam stream).
export async function readSse(res, onFrame) {
  const dec = new TextDecoder();
  let buf = '', text = '', err = null, frames = 0;
  for await (const chunk of res.body) {
    const piece = dec.decode(chunk, { stream: true });
    buf += piece;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      let o;
      try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
      frames++;
      if (onFrame) onFrame(o);
      if (o && o.base_resp && Number(o.base_resp.status_code || 0) !== 0) {
        err = new CloudError('SSE base_resp ' + Number(o.base_resp.status_code) + ' ' + String(o.base_resp.status_msg || ''),
          classifyError(200, JSON.stringify(o)), { baseCode: Number(o.base_resp.status_code), body: o });
      }
      if (o && o.type === 6 && o.agent_message_chunk && typeof o.agent_message_chunk.msg_content === 'string') text += o.agent_message_chunk.msg_content;
      if (o && o.type === 2 && o.agent_message && o.agent_message.role === 'assistant') text = o.agent_message.msg_content || text;
    }
  }
  return { text: text.trim(), err, frames };
}
