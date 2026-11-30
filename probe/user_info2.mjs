import fs from 'node:fs';
import { rsaEncrypt, md5, SALT, qs } from '../src/oauth.mjs';
const BASE='https://account.minimax.io';
const raw=fs.readFileSync(process.env.MM_ENV_FILE,'utf8');
const accs=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const a=accs[1];
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const jar=new Map();
const saveC=(res)=>{const sc=res.headers.getSetCookie?res.headers.getSetCookie():[];for(const c of sc){const[kv]=c.split(';');const i=kv.indexOf('=');if(i>0)jar.set(kv.slice(0,i).trim(),kv.slice(i+1).trim());}};
const ck=()=>[...jar.entries()].map(([k,v])=>k+'='+v).join('; ');
async function req(url,opts={}){const headers={'User-Agent':UA,Accept:'application/json, text/plain, */*',...(opts.headers||{})};const c=ck();if(c)headers.Cookie=c;const res=await fetch(url,{...opts,headers,redirect:'manual'});saveC(res);const text=await res.text();let json=null;try{json=JSON.parse(text);}catch{}return{status:res.status,json,text};}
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
const jwt=jar.get('_token');
console.log('jwt len='+jwt.length);
const ts2=Math.floor(Date.now()/1000);
const devQ=qs(devParams('0',uid));
// C1: header token
const c1=await req(BASE+'/v1/api/user/info?'+devQ,{headers:{token:jwt,'x-timestamp':String(ts2),'x-signature':md5(ts2+SALT+'')}});
console.log('C1 header token status='+c1.status+' body='+String(c1.text).slice(0,300));
// C2: query param token
const c2=await req(BASE+'/v1/api/user/info?'+devQ+'&token='+encodeURIComponent(jwt));
console.log('C2 query token status='+c2.status+' body='+String(c2.text).slice(0,300));
// C3: authorization bearer
const c3=await req(BASE+'/v1/api/user/info?'+devQ,{headers:{Authorization:'Bearer '+jwt,'x-timestamp':String(ts2),'x-signature':md5(ts2+SALT+'')}});
console.log('C3 bearer status='+c3.status+' body='+String(c3.text).slice(0,300));
