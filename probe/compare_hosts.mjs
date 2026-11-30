// Bandingkan: agent.minimax.io (kita pakai) vs agent-stream.minimax.io (host asli).
import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const acc = accs[6];
const lg = await loginWithPassword(acc.email, acc.password);
const ts = Math.floor(Date.now()/1000);
const H=(b='')=>({Authorization:'Bearer '+lg.accessToken,'x-timestamp':String(ts),'x-signature':md5(ts+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'});
const ag = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop',{headers:H()})).json();
const aid = (ag.agents||[]).find(a=>a.agent_role==='mavis')?.name||(ag.agents||[])[0].name;
const sc = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/'+aid+'/session?client=desktop',{method:'POST',headers:{...H(JSON.stringify({title:'cmp'})),'Content-Type':'application/json'},body:JSON.stringify({title:'cmp'})})).json();
const sid = sc.session_id;
console.log('sesi', sid);

async function measure(label, base) {
  const body = JSON.stringify({ content:'Sebutkan satu kata: BEDA', sender:{session_id:sid,device_name:'mm-relay',agent_name:'mavis',title:'cmp'} });
  const t0 = Date.now();
  const res = await fetch(base + '/minimax-cloud/api/v1/session/' + sid + '/message?client=desktop', {
    method:'POST', headers:{...H(body),'Content-Type':'application/json',Accept:'text/event-stream'}, body });
  const ctype = res.headers.get('content-type');
  const marks=[]; const dec=new TextDecoder(); let buf='', frames=0, first=null, text='';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk,{stream:true});
    let i;
    while ((i=buf.indexOf('\n'))>=0) {
      const line=buf.slice(0,i).trim(); buf=buf.slice(i+1);
      if (!line.startsWith('data:')) continue;
      frames++;
      let o; try{o=JSON.parse(line.slice(5).trim());}catch{continue;}
      const el=Date.now()-t0;
      const c=o.agent_message_chunk?(o.agent_message_chunk.msg_content||''):(o.agent_message?(o.agent_message.msg_content||''):'');
      if(c) text+=c;
      if(first===null) first=el;
      if(marks.length<8) marks.push(el+'ms t'+o.type+' "'+c.slice(0,18)+'"');
    }
  }
  console.log('\n=== ' + label + ' ===');
  console.log('  ctype=' + ctype + ' http=' + res.status + ' frame_pertama=' + first + 'ms total=' + (Date.now()-t0) + 'ms frames=' + frames);
  marks.forEach(m=>console.log('   '+m));
  console.log('  jawaban: ' + JSON.stringify(text.slice(0,90)));
}
await measure('A. agent.minimax.io (dipakai proxy sekarang)', 'https://agent.minimax.io');
await measure('B. agent-stream.minimax.io (host streaming asli)', 'https://agent-stream.minimax.io');
