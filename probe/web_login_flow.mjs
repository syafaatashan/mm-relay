import fs from 'node:fs';
import { rsaEncrypt, md5, SALT, qs } from '../src/oauth.mjs';

const BASE = 'https://account.minimax.io';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a = accs[1];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const jar = new Map();
const saveCookies = (res) => {
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of sc) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i>0) jar.set(kv.slice(0,i).trim(), kv.slice(i+1).trim()); }
};
const cookieHeader = () => [...jar.entries()].map(([k,v])=>k+'='+v).join('; ');
async function req(url, opts={}) {
  const headers = { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...(opts.headers||{}) };
  const ck = cookieHeader(); if (ck) headers.Cookie = ck;
  const res = await fetch(url, { ...opts, headers, redirect: 'manual' });
  saveCookies(res);
  const text = await res.text();
  let json=null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, location: res.headers.get('location') };
}
const devParams = (dev, uid) => ({
  device_platform:'web', biz_id:'3', app_id:'3001', version_code:'22201',
  unix:String(Date.now()), timezone_offset:'28800', lang:'en', sys_language:'en',
  uuid:uid, device_id:dev, os_name:'Windows', browser_name:'chrome', device_memory:'4',
  cpu_core_num:'8', browser_language:'en-US', browser_platform:'Win32',
  screen_width:'1280', screen_height:'720', client:'web',
});

// 1) unified-login dengan redirect ke oauth authorize client agent-minimax
const redirect = '/oauth2/authorize?client_id=agent-minimax&redirect_uri=' + encodeURIComponent('https://agent.minimax.io/auth/callback') + '&response_type=code&source=agent_web';
const state = Buffer.from(JSON.stringify({redirect_uri:'https://agent.minimax.io/', csrf:'relaycsrf1'})).toString('base64');
const lu = await req(BASE + '/unified-login?' + qs({ login_redirect: redirect + '&state=' + encodeURIComponent(state) }));
console.log('1 unified-login status=' + lu.status + ' cookies=' + jar.size);

// 2) device register
const uid = 'relay' + Math.floor(Math.random()*1e9);
const reg = await req(BASE + '/v1/api/user/device/register?' + qs(devParams('0', uid)), {
  method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({uuid: uid}) });
const dev = (reg.json && reg.json.data && reg.json.data.deviceIDStr) || '0';
console.log('2 device/register status=' + reg.status + ' dev=' + dev);

// 3) login email+password
const body = { loginType:'20', email:a.email, authToken:rsaEncrypt(a.password), countryCode:'+86', deviceID:dev, login_redirect: redirect + '&state=' + encodeURIComponent(state) };
const rawBody = JSON.stringify(body);
const ts = Math.floor(Date.now()/1000);
const lg = await req(BASE + '/oauth2/login?' + qs(devParams(dev, uid)), {
  method:'POST',
  headers: { 'Content-Type':'application/json', Origin: BASE, Referer: BASE + '/unified-login?' + qs({login_redirect: redirect}), 'x-timestamp': String(ts), 'x-signature': md5(ts + SALT + rawBody) },
  body: rawBody });
const code = lg.json ? (lg.json.code ?? (lg.json.statusInfo||{}).code) : null;
console.log('3 login status=' + lg.status + ' code=' + code + ' msg=' + String((lg.json&&(lg.json.msg||(lg.json.statusInfo||{}).message))||'').slice(0,80));
if (code !== 0 && code !== '0') process.exit(0);

// 4) authorize -> code
const az = await req(BASE + '/oauth2/authorize?' + qs({ client_id:'agent-minimax', redirect_uri:'https://agent.minimax.io/auth/callback', response_type:'code', source:'agent_web', state }));
console.log('4 authorize status=' + az.status + ' loc=' + String(az.location||'').slice(0,160));
console.log('   body=' + String(az.text||'').slice(0,220));
