// Cek endpoint SSE panjang (/events) di dua host.
import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const lg = await loginWithPassword(accs[7].email, accs[7].password);
const ts = Math.floor(Date.now()/1000);
const H=(b='')=>({Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(ts),'x-signature':md5(ts+SALT+b),Accept:'text/event-stream','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'});
for (const [label, base] of [['agent.minimax.io','https://agent.minimax.io'],['agent-stream.minimax.io','https://agent-stream.minimax.io']]) {
  const t0 = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(base + '/minimax-cloud/api/v1/events?client=desktop', { headers: H(), signal: ctrl.signal });
    console.log(label + ' -> http=' + res.status + ' ctype=' + res.headers.get('content-type') + ' hdr_ms=' + (Date.now()-t0));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let n = 0, marks = [];
    const deadline = Date.now() + 11000;
    while (Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      n++;
      if (value && value.length) marks.push((Date.now()-t0) + 'ms len=' + value.length + ' ' + dec.decode(value, {stream:true}).slice(0,50).replace(/\n/g,' '));
      if (marks.length >= 4) break;
    }
    clearTimeout(timer);
    console.log('   chunks=' + n + ' ' + marks.join(' | '));
  } catch (e) { console.log(label + ' -> ' + String(e.message||e).slice(0,90)); }
}
