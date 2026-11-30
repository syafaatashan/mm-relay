// src/weblogin.mjs - Login web MiniMax (OAuth "code" flow, client agent-minimax).
//
// Menghasilkan sesi yang PERSIS seperti yang diterima browser di agent.minimax.io:
//   cookie _token (JWT) + data user (realUserID, op_ticket, token).
// Dipakai relay untuk: (1) menyuntik sesi ke browser, (2) jaga sesi tetap hidup.
//
// Alur (semua HTTP, tanpa browser):
//   1. GET  /unified-login?login_redirect=/oauth2/authorize?client_id=agent-minimax...
//   2. POST /oauth2/login              {loginType:'20', email, authToken:RSA(pw), ...}
//   3. GET  /oauth2/authorize           -> 302 Location: .../auth/callback?code=ory_ac_...
//   4. GET  <callback>                  -> 302 + Set-Cookie: _token=<JWT>, _oauth_state, _abck
//   5. GET  /v1/api/user/info           -> {realUserID, op_ticket, token, ...}
import crypto from 'node:crypto';
import { rsaEncrypt, md5, SALT, qs } from './oauth.mjs';

const BASE = 'https://account.minimax.io';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

export const devParams = (dev, uid) => ({
  device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201',
  unix: String(Date.now()), timezone_offset: '28800', lang: 'en', sys_language: 'en',
  uuid: uid, device_id: dev, os_name: 'Windows', browser_name: 'chrome',
  device_memory: '4', cpu_core_num: '8', browser_language: 'en-US',
  browser_platform: 'Win32', screen_width: '1280', screen_height: '720', client: 'web',
});

export class WebSession {
  constructor() { this.jar = new Map(); }
  cookieHeader() { return [...this.jar.entries()].map(([k, v]) => k + '=' + v).join('; '); }
  async req(url, opts = {}) {
    const headers = { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...(opts.headers || {}) };
    const ck = this.cookieHeader();
    if (ck) headers.Cookie = ck;
    const res = await fetch(url, { ...opts, headers, redirect: 'manual' });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* bukan json */ }
    return { status: res.status, json, text, location: res.headers.get('location') };
  }
}

// Login penuh. Return {ok, token, userDetail, uuid, deviceId, error}.
export async function webLogin(email, password, opts = {}) {
  const s = new WebSession();
  const uuid = 'relay' + Math.floor(Math.random() * 1e9);
  const deviceId = '0';
  const redirect = '/oauth2/authorize?client_id=agent-minimax'
    + '&redirect_uri=' + encodeURIComponent('https://agent.minimax.io/auth/callback')
    + '&response_type=code&source=agent_web';
  const state = Buffer.from(JSON.stringify({
    redirect_uri: 'https://agent.minimax.io/',
    csrf: opts.csrf || ('relay' + crypto.randomUUID()),
  })).toString('base64');

  try {
    await s.req(BASE + '/unified-login?' + qs({ login_redirect: redirect + '&state=' + encodeURIComponent(state) }));

    const body = {
      loginType: '20', email, authToken: rsaEncrypt(password), countryCode: '+86',
      deviceID: deviceId, login_redirect: redirect + '&state=' + encodeURIComponent(state),
    };
    const rawBody = JSON.stringify(body);
    const ts = Math.floor(Date.now() / 1000);
    const lg = await s.req(BASE + '/oauth2/login?' + qs(devParams(deviceId, uuid)), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: BASE,
        Referer: BASE + '/unified-login?' + qs({ login_redirect: redirect }),
        'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + rawBody),
      },
      body: rawBody,
    });
    const code = lg.json ? (lg.json.code ?? (lg.json.statusInfo || {}).code) : null;
    if (code !== 0 && code !== '0') {
      return { ok: false, error: 'login code=' + code + ' ' + String((lg.json && (lg.json.msg || (lg.json.statusInfo || {}).message)) || '').slice(0, 100) };
    }

    const az = await s.req(BASE + '/oauth2/authorize?' + qs({
      client_id: 'agent-minimax', redirect_uri: 'https://agent.minimax.io/auth/callback',
      response_type: 'code', source: 'agent_web', state,
    }));
    if (!az.location) return { ok: false, error: 'authorize tanpa Location (status ' + az.status + ')' };

    const cb = await s.req(az.location, { headers: { Referer: 'https://agent.minimax.io/' } });
    const jwt = s.jar.get('_token');
    if (!jwt) return { ok: false, error: 'callback tidak menyetel _token (status ' + cb.status + ')' };

    const info = await fetchUserInfo(s, jwt, uuid, deviceId);
    return {
      ok: true, token: jwt, userDetail: info.userDetail, userInfo: info.userInfo,
      uuid, deviceId, infoStatus: info.status, infoAuth: info.via,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 160) };
  }
}

// /v1/api/user/info menerima token dengan beberapa bentuk; coba satu per satu.
async function fetchUserInfo(s, jwt, uuid, deviceId) {
  const devQ = qs(devParams(deviceId, uuid));
  const ts = Math.floor(Date.now() / 1000);
  const attempts = [
    ['query', BASE + '/v1/api/user/info?' + devQ + '&token=' + encodeURIComponent(jwt), { 'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + '') }],
    ['header', BASE + '/v1/api/user/info?' + devQ, { token: jwt, 'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + '') }],
    ['bearer', BASE + '/v1/api/user/info?' + devQ, { Authorization: 'Bearer ' + jwt, 'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + '') }],
  ];
  for (const [via, url, headers] of attempts) {
    try {
      const r = await s.req(url, { headers });
      if (r.status === 200 && r.json && r.json.data) {
        const d = r.json.data;
        return {
          status: 200, via,
          userDetail: { realUserID: d.realUserID ?? d.real_user_id ?? 0, op_ticket: d.op_ticket || '', token: d.token || jwt },
          userInfo: d,
        };
      }
    } catch { /* coba bentuk berikutnya */ }
  }
  // tetap lanjut: token sah (callback menyetelnya), user info opsional.
  return { status: 0, via: 'none', userDetail: { realUserID: 0, op_ticket: '', token: jwt }, userInfo: null };
}
