// src/oauth.mjs - OAuth device-flow MiniMax Code (pure Node, zero-dep).
import crypto from 'node:crypto';

export const BASE = 'https://account.minimax.io';
export const CLOUD = 'https://agent.minimax.io';
export const APP_ID = '3001';
export const VERSION_CODE = '22201';
export const SALT = 'I*7Cf%WZ#S&%1RlZJ&C2';
export const CLIENT_ID = 'mcode-public';
export const SCOPE = 'agent.default';
export const AUDIENCE = 'agent-backend';
export const REDIRECT = ('/oauth2/authorize?client_id=agent-minimax'
  + '&redirect_uri=https%3A%2F%2Fagent.minimax.io%2Fauth%2Fcallback'
  + '&response_type=code&source=agent_web');
const PUBKEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDF5ndG2/UB4L5tbvQaNLHSoBTW
DKbrNBuOmUIP23eCmC2ELMx3kppEikxTp5cV8NxUZl6ii+KLwKugioAXApzypHXb
gXbq13kTKA7OCA1xtAoMdH9cltjBiFAUJlgmVjr0MuJCknhVAjWLjCVRHege+Atl
gkUBUeGa9O+cWcPEwQIDAQAB
-----END PUBLIC KEY-----`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

export const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
const b64u = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const rsaEncrypt = (pw) => crypto.publicEncrypt(
  { key: PUBKEY, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(pw, 'utf8')).toString('base64');

export function deviceParams(dev, uid) {
  return {
    device_platform: 'web', biz_id: '3', app_id: APP_ID, version_code: VERSION_CODE,
    unix: String(Date.now()), timezone_offset: '28800', lang: 'en', sys_language: 'en',
    uuid: uid, device_id: dev, os_name: 'Windows', browser_name: 'chrome', device_memory: '4',
    cpu_core_num: '8', browser_language: 'en-US', browser_platform: 'Win32',
    screen_width: '1280', screen_height: '720', client: 'web',
  };
}
export const qs = (o) => new URLSearchParams(o).toString();

export class MiniMaxSession {
  constructor(ua = UA) { this.jar = new Map(); this.ua = ua; }
  cookies() { return [...this.jar.entries()].map(([k, v]) => k + '=' + v).join('; '); }
  async req(url, opts = {}) {
    const headers = { 'User-Agent': this.ua, Accept: 'application/json, text/plain, */*', ...(opts.headers || {}) };
    const ck = this.cookies(); if (ck) headers.Cookie = ck;
    const res = await fetch(url, { ...opts, headers, redirect: 'manual' });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, json, text };
  }
}

// Login email+password -> device token pair. Tidak throw; balas {ok, code, msg}.
export async function loginWithPassword(email, password, opts = {}) {
  const s = opts.session || new MiniMaxSession();
  const out = { email, ok: false, code: null, msg: '' };
  try {
    await s.req(BASE + '/unified-login?' + qs({ login_redirect: REDIRECT }));
    const verifier = b64u(crypto.randomBytes(64));
    const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    const dc = await s.req(BASE + '/oauth2/device/code', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPE, audience: AUDIENCE, code_challenge: challenge, code_challenge_method: 'S256' }).toString(),
    });
    if (!dc.json || !dc.json.device_code) { out.msg = 'device_code gagal: ' + dc.text.slice(0, 80); return out; }
    const uid = crypto.randomUUID();
    const reg = await s.req(BASE + '/v1/api/user/device/register?' + qs(deviceParams('0', uid)), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uuid: uid }),
    });
    const dev = (reg.json && reg.json.data && reg.json.data.deviceIDStr) || '0';
    const body = { loginType: '20', email, authToken: rsaEncrypt(password), countryCode: '+86', deviceID: dev, login_redirect: REDIRECT };
    const rawBody = JSON.stringify(body);
    const ts = Math.floor(Date.now() / 1000);
    const lg = await s.req(BASE + '/oauth2/login?' + qs(deviceParams(dev, crypto.randomUUID())), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE, Referer: BASE + '/unified-login?' + qs({ login_redirect: REDIRECT }),
        'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + rawBody) },
      body: rawBody,
    });
    const j = lg.json || {};
    const code = j.code ?? (j.statusInfo || {}).code ?? null;
    out.code = code;
    out.msg = String(j.msg || (j.statusInfo || {}).message || '').slice(0, 100);
    if (code !== 0 && code !== '0') return out;
    const az = await s.req(BASE + '/oauth2/device/authorize?' + qs({ user_code: dc.json.user_code, app_id: APP_ID }));
    const groups = (az.json && az.json.groups) || [];
    const g = groups.find((x) => x.is_default) || groups[0] || {};
    const gid = String(g.group_id || g.id || '');
    const ap = await s.req(BASE + '/oauth2/device/authorize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_code: dc.json.user_code, decision: 'approve', group_id: gid }),
    });
    out.approve = ap.json && ap.json.status;
    const tk = await s.req(BASE + '/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: dc.json.device_code, client_id: CLIENT_ID, code_verifier: verifier }).toString(),
    });
    if (!tk.json || !tk.json.access_token) { out.msg = 'token gagal: ' + tk.text.slice(0, 80); return out; }
    out.ok = true;
    out.accessToken = tk.json.access_token;
    out.refreshToken = tk.json.refresh_token || '';
    out.expiresIn = Number(tk.json.expires_in || 43200);
    out.expiresAtMs = Date.now() + out.expiresIn * 1000;
    out.userCode = dc.json.user_code;
  } catch (e) {
    out.msg = 'error: ' + String((e && e.message) || e).slice(0, 120);
  }
  return out;
}

// Refresh grant. Single-use refresh token: pemanggil WAJIB menyimpan hasil ke store.
export async function refreshAccessToken(refreshToken, opts = {}) {
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID, scope: SCOPE, audience: AUDIENCE });
  const res = await fetch(opts.tokenUrl || (BASE + '/oauth2/token'), {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'MiniMax Code/3.1.17' },
    body, signal: AbortSignal.timeout(opts.timeoutMs || 20000),
  });
  const txt = await res.text();
  let j = {}; try { j = JSON.parse(txt); } catch { /* non-json */ }
  if (!res.ok || !j.access_token) {
    const e = new Error('refresh gagal HTTP ' + res.status + ' ' + txt.slice(0, 120));
    e.kind = /invalid_grant/.test(txt) ? 'invalid_grant' : 'refresh_error';
    e.status = res.status;
    throw e;
  }
  return { accessToken: j.access_token, refreshToken: j.refresh_token || refreshToken, expiresAtMs: Date.now() + Number(j.expires_in || 43200) * 1000 };
}
