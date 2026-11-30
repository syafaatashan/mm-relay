import fs from 'node:fs';
import { webLogin } from '../src/weblogin.mjs';
import { md5, SALT } from '../src/oauth.mjs';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const wl=await webLogin(accs[1].email,accs[1].password);
const ts=Math.floor(Date.now()/1000);
const devQ='device_platform=web&biz_id=3&app_id=3001&version_code=22201&unix='+(ts*1000)+'&timezone_offset=28800&lang=en&sys_language=en&client=web';
const res=await fetch('https://agent.minimax.io/matrix/api/v1/commerce/get_membership_info?'+devQ+'&token='+encodeURIComponent(wl.token),{
  method:'POST', headers:{'Content-Type':'application/json','x-timestamp':String(ts),'x-signature':md5(ts+SALT+''),'User-Agent':'Mozilla/5.0 Chrome/156.0.0.0','Referer':'https://agent.minimax.io/'}, body:'{}'});
const txt=await res.text();
console.log('http='+res.status+' ctype='+res.headers.get('content-type'));
console.log('body='+txt.slice(0,1200));
