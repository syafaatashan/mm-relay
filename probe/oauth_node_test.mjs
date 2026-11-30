import fs from 'node:fs';
import crypto from 'node:crypto';

const ENV_FILE = process.env.MM_ENV_FILE;
const BASE = 'https://account.minimax.io';
const APP_ID = '3001';
const VERSION_CODE = '22201';
const SALT = 'I*7Cf%WZ#S&%1RlZJ&C2';
const CLIENT_ID = 'mcode-public';
const REDIRECT = ('/oauth2/authorize?client_id=agent-minimax'
  + '&redirect_uri=https%3A%2F%2Fagent.minimax.io%2Fauth%2Fcallback'
  + '&response_type=code&source=agent_web');
const PUBKEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDF5ndG2/UB4L5tbvQaNLHSoBTW
DKbrNBuOmUIP23eCmC2ELMx3kppEikxTp5cV8NxUZl6ii+KLwKugioAXApzypHXb
gXbq13kTKA7OCA1xtAoMdH9cltjBiFAUJlgmVjr0MuJCknhVAjWLjCVRHege+Atl
gkUBUeGa9O+cWcPEwQIDAQAB
-----END PUBLIC KEY-----`;

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
const b64u = (b) => b.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function rsaEncrypt(pw) {
  return crypto.publicEncrypt({ key: PUBKEY, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(pw,'utf8')).toString('base64');
}
function deviceParams(dev, uid) {
  return {
    device_platform:'web', biz_id:'3', app_id:APP_ID, version_code:VERSION_CODE,
    unix:String(Date.now()), timezone_offset:'28800', lang:'en', sys_language:'en',
    uuid:uid, device_id:dev, os_name:'Windows', browser_name:'chrome', device_memory:'4',
    cpu_core_num:'8', browser_language:'en-US', browser_platform:'Win32',
    screen_width:'1280', screen_height:'720', client:'web',
  };
}
const qs = (o) => new URLSearchParams(o).toString();

const raw = fs.readFileSync(ENV_FILE,'utf8');
const accounts = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('|'); return i>0 ? { email:s.slice(0,i).trim(), password:s.slice(i+1).trim() } : null; })
  .filter(Boolean);
console.log('accounts_parsed=', accounts.length);

const acc = accounts[0];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const cookieJar = new Map();
function saveCookies(res) {
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of sc) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i>0) cookieJar.set(kv.slice(0,i).trim(), kv.slice(i+1).trim()); }
}
function cookieHeader() { return [...cookieJar.entries()].map(([k,v])=>k+'='+v).join('; '); }

async function req(url, opts={}) {
  const headers = { 'User-Agent': UA, 'Accept':'application/json, text/plain, */*', ...(opts.headers||{}) };
  const ck = cookieHeader(); if (ck) headers.Cookie = ck;
  const res = await fetch(url, { ...opts, headers, redirect:'manual' });
  saveCookies(res);
  const text = await res.text();
  let j=null; try { j = JSON.parse(text); } catch {}
  return { status: res.status, json: j, text: text.slice(0,200) };
}

await req(BASE + '/unified-login?' + qs({ login_redirect: REDIRECT }));

const verifier = b64u(crypto.randomBytes(64));
const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
const dc = await req(BASE + '/oauth2/device/code', {
  method:'POST',
  headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id:CLIENT_ID, scope:'agent.default', audience:'agent-backend', code_challenge:challenge, code_challenge_method:'S256' }).toString(),
});
console.log('device_code_status=', dc.status, 'has_device_code=', !!(dc.json&&dc.json.device_code));

const uid = crypto.randomUUID();
const reg = await req(BASE + '/v1/api/user/device/register?' + qs(deviceParams('0', uid)), {
  method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ uuid: uid }),
});
const dev = (reg.json && reg.json.data && reg.json.data.deviceIDStr) || '0';
console.log('register_status=', reg.status, 'device=', dev);

const body = { loginType:'20', email: acc.email, authToken: rsaEncrypt(acc.password), countryCode:'+86', deviceID: dev, login_redirect: REDIRECT };
const rawBody = JSON.stringify(body);
const ts = Math.floor(Date.now()/1000);
const login = await req(BASE + '/oauth2/login?' + qs(deviceParams(dev, crypto.randomUUID())), {
  method:'POST',
  headers:{ 'Content-Type':'application/json', 'Origin': BASE, 'Referer': BASE + '/unified-login?' + qs({ login_redirect: REDIRECT }),
    'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + rawBody) },
  body: rawBody,
});
const code = login.json ? (login.json.code ?? (login.json.statusInfo||{}).code) : null;
console.log('login_status=', login.status, 'code=', code, 'msg=', login.json ? ((login.json.msg||(login.json.statusInfo||{}).message)||'').slice(0,80) : login.text);
if (code !== 0 && code !== '0') { console.log('STOP: login gagal'); process.exit(0); }

const az = await req(BASE + '/oauth2/device/authorize?' + qs({ user_code: dc.json.user_code, app_id: APP_ID }));
const groups = (az.json && az.json.groups) || [];
console.log('authorize_get_status=', az.status, 'groups=', groups.length);
const g = groups.find(x=>x.is_default) || groups[0];
const gid = String((g && (g.group_id||g.id)) || '');

const ap = await req(BASE + '/oauth2/device/authorize', {
  method:'POST', headers:{ 'Content-Type':'application/json' },
  body: JSON.stringify({ user_code: dc.json.user_code, decision:'approve', group_id: gid }),
});
console.log('approve_status=', ap.status, 'status=', ap.json && ap.json.status);

const tk = await req(BASE + '/oauth2/token', {
  method:'POST', headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type:'urn:ietf:params:oauth:grant-type:device_code', device_code: dc.json.device_code, client_id: CLIENT_ID, code_verifier: verifier }).toString(),
});
console.log('token_status=', tk.status, 'has_access=', !!(tk.json&&tk.json.access_token), 'has_refresh=', !!(tk.json&&tk.json.refresh_token), 'expires_in=', tk.json&&tk.json.expires_in);
if (tk.json && tk.json.access_token) {
  const at = tk.json.access_token;
  const ts2 = Math.floor(Date.now()/1000);
  const cr = await req('https://agent.minimax.io/minimax-cloud/api/v1/credit/details?client=desktop', {
    headers:{ Authorization:'Bearer '+at, 'x-timestamp':String(ts2), 'x-signature':md5(ts2+SALT), Accept:'application/json' },
  });
  const det = (cr.json && cr.json.details) || [];
  console.log('credit_status=', cr.status, 'remaining=', det.reduce((s,d)=>s+Number(d.remaining_amount||0),0));
  const ag = await req('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop', {
    headers:{ Authorization:'Bearer '+at, 'x-timestamp':String(ts2), 'x-signature':md5(ts2+SALT), Accept:'application/json' },
  });
  const agents = (ag.json && (ag.json.agents || (ag.json.data||{}).agents)) || [];
  console.log('agent_status=', ag.status, 'agent_name=', agents[0] && agents[0].name, 'role=', agents[0] && agents[0].agent_role);
}
