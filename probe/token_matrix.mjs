import fs from 'node:fs';
import { rsaEncrypt, md5, SALT, qs, loginWithPassword } from '../src/oauth.mjs';
const BASE='https://account.minimax.io', CLOUD='https://agent.minimax.io';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a=accs[1];
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const jar=new Map();
const saveC=(res)=>{const sc=res.headers.getSetCookie?res.headers.getSetCookie():[];for(const c of sc){const[kv]=c.split(';');const i=kv.indexOf('=');if(i>0)jar.set(kv.slice(0,i).trim(),kv.slice(i+1).trim());}};
const ck=()=>[...jar.entries()].map(([k,v])=>k+'='+v).join('; ');
async function req(url,opts={}){const headers={'User-Agent':UA,Accept:'application/json, text/plain, */*',...(opts.headers||{})};const c=ck();if(c)headers.Cookie=c;const res=await fetch(url,{...opts,headers,redirect:'manual'});saveC(res);const text=await res.text();let json=null;try{json=JSON.parse(text);}catch{}return{status:res.status,json,text,location:res.headers.get('location')};}
const devParams=(dev,uid)=>({device_platform:'web',biz_id:'3',app_id:'3001',version_code:'22201',unix:String(Date.now()),timezone_offset:'28800',lang:'en',sys_language:'en',uuid:uid,device_id:dev,os_name:'Windows',browser_name:'chrome',device_memory:'4',cpu_core_num:'8',browser_language:'en-US',browser_platform:'Win32',screen_width:'1280',screen_height:'720',client:'web'});
const redirect='/oauth2/authorize?client_id=agent-minimax&redirect_uri='+encodeURIComponent('https://agent.minimax.io/auth/callback')+'&response_type=code&source=agent_web';
const state=Buffer.from(JSON.stringify({redirect_uri:'https://agent.minimax.io/',csrf:'relaycsrf1'})).toString('base64');
await req(BASE+'/unified-login?'+qs({login_redirect:redirect+'&state='+encodeURIComponent(state)}));
const uid='relay'+Math.floor(Math.random()*1e9);
const body={loginType:'20',email:a.email,authToken:rsaEncrypt(a.password),countryCode:'+86',deviceID:'0',login_redirect:redirect+'&state='+encodeURIComponent(state)};
const rawBody=JSON.stringify(body);const ts=Math.floor(Date.now()/1000);
await req(BASE+'/oauth2/login?'+qs(devParams('0',uid)),{method:'POST',headers:{'Content-Type':'application/json',Origin:BASE,Referer:BASE+'/unified-login?'+qs({login_redirect:redirect}),'x-timestamp':String(ts),'x-signature':md5(ts+SALT+rawBody)},body:rawBody});
const az=await req(BASE+'/oauth2/authorize?'+qs({client_id:'agent-minimax',redirect_uri:'https://agent.minimax.io/auth/callback',response_type:'code',source:'agent_web',state}));
await req(az.location,{headers:{Referer:'https://agent.minimax.io/'}});
const acctToken=jar.get('_token');
console.log('account _token len='+(acctToken?acctToken.length:0)+' prefix='+(acctToken?acctToken.slice(0,6):''));

// A) user info dengan cookie
const i1=await req(BASE+'/v1/api/user/info');
console.log('A user/info(cookie) status='+i1.status+' keys='+Object.keys(i1.json&&i1.json.data||{}).join(','));
const d1=(i1.json&&i1.json.data)||{};
console.log('A realUserID='+d1.realUserID+' op_ticket_len='+String(d1.op_ticket||'').length+' token_len='+String(d1.token||'').length+' email='+(d1.email||d1.mail||''));

// B) pool account: device-flow token -> cloud API
const pool=accs[2];
const lg=await loginWithPassword(pool.email,pool.password);
console.log('pool login ok='+lg.ok);
const ts2=Math.floor(Date.now()/1000);
const sig=(b)=>md5(ts2+SALT+(b||''));
// B1: header Bearer
const r1=await fetch(CLOUD+'/minimax-cloud/api/v1/agent?client=desktop',{headers:{Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(ts2),'x-signature':sig(''),Accept:'application/json'}});
const j1=await r1.json();
console.log('B1 cloud agent(Bearer mmoat) status='+r1.status+' agents='+((j1.agents||[]).length));
// B2: query param token=mmoat
const r2=await fetch(CLOUD+'/minimax-cloud/api/v1/agent?client=desktop&token='+encodeURIComponent(lg.accessToken),{headers:{'x-timestamp':String(ts2),'x-signature':sig(''),Accept:'application/json'}});
const j2=await r2.json();
console.log('B2 cloud agent(query token=mmoat) status='+r2.status+' agents='+((j2.agents||[]).length)+' msg='+String((j2.base_resp||{}).status_msg||'').slice(0,60));
// B3: query param token=account token
const r3=await fetch(CLOUD+'/minimax-cloud/api/v1/agent?client=desktop&token='+encodeURIComponent(acctToken||''),{headers:{'x-timestamp':String(ts2),'x-signature':sig(''),Accept:'application/json'}});
const j3=await r3.json();
console.log('B3 cloud agent(query token=account) status='+r3.status+' agents='+((j3.agents||[]).length)+' msg='+String((j3.base_resp||{}).status_msg||'').slice(0,60));
