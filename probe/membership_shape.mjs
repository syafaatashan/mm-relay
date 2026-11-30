import fs from 'node:fs';
import { webLogin } from '../src/weblogin.mjs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const main=accs[1], pool=accs[2];
const wl=await webLogin(main.email,main.password);
console.log('main login ok='+wl.ok);
const ts=Math.floor(Date.now()/1000);
const devQ='device_platform=web&biz_id=3&app_id=3001&version_code=22201&unix='+(ts*1000)+'&timezone_offset=28800&lang=en&sys_language=en&client=web';
// membership info dgn token akun utama
const mi=await fetch('https://account.minimax.io/matrix/api/v1/commerce/get_membership_info?'+devQ+'&token='+encodeURIComponent(wl.token),{
  method:'POST', headers:{'Content-Type':'application/json','x-timestamp':String(ts),'x-signature':md5(ts+SALT+''),'User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'}, body:'{}'});
const mj=await mi.json();
console.log('membership http='+mi.status+' body='+JSON.stringify(mj).slice(0,700));
// credit details dgn token pool (mmoat)
const pl=await loginWithPassword(pool.email,pool.password);
const cr=await fetch('https://agent.minimax.io/minimax-cloud/api/v1/credit/details?client=desktop',{headers:{Authorization:'Bearer '+pl.accessToken,'x-timestamp':String(ts),'x-signature':md5(ts+SALT+''),Accept:'application/json'}});
const cj=await cr.json();
console.log('credit pool http='+cr.status+' body='+JSON.stringify(cj).slice(0,500));
