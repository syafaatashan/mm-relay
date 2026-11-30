// Ukur streaming lewat relay (jalur cloud) - bandingkan Northflank direct vs tunnel Cloudflare.
import fs from 'node:fs';
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0,i).trim(), password: s.slice(i+1).trim() } : null; })
  .filter(Boolean);

const BASES = [
  ['B. Northflank direct (tanpa Cloudflare)', 'http://http--mm-relay--t2lhy99dxnfp.code.run'],
  ['C. relay.ashan.my.id (tunnel Cloudflare)', 'https://relay.ashan.my.id'],
];

async function run(base) {
  const jar = new Map();
  const ck = () => [...jar.entries()].map(([k,v]) => k+'='+v).join('; ');
  const call = async (path, opts = {}) => {
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    const c = ck(); if (c) headers.Cookie = c;
    const res = await fetch(base + path, Object.assign({}, opts, { headers }));
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const s of sc) { const [kv] = s.split(';'); const i = kv.indexOf('='); if (i>0) jar.set(kv.slice(0,i).trim(), kv.slice(i+1).trim()); }
    return res;
  };
  // agent list
  const ag = await (await call('/minimax-cloud/api/v1/agent?client=desktop')).json();
  const aid = (ag.agents || []).find(a => a.agent_role === 'mavis')?.name || (ag.agents||[])[0].name;
  // create session
  const scRes = await call('/minimax-cloud/api/v1/agent/' + aid + '/session?client=desktop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'timing2' }) });
  const scj = await scRes.json();
  const sid = scj.session_id || scj.sessionId || (scj.data && scj.data.session_id);
  if (!sid) return { err: 'gagal buat sesi: ' + JSON.stringify(scj).slice(0,200) };
  // message + ukur frame
  const body = JSON.stringify({ content: 'Sebutkan satu kata: TIMING', sender: { session_id: sid, device_name: 'mm-relay', agent_name: 'mavis', title: 'timing' } });
  const t0 = Date.now();
  const res = await call('/minimax-cloud/api/v1/session/' + sid + '/message?client=desktop', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body });
  const marks = []; const dec = new TextDecoder(); let buf = '', frames = 0, text = '', first = null;
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      frames++;
      let o; try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
      const el = Date.now() - t0;
      const c = o.agent_message_chunk ? (o.agent_message_chunk.msg_content || '') : (o.agent_message ? (o.agent_message.msg_content || '') : '');
      if (c) text += c;
      if (first === null) first = el;
      if (marks.length < 10) marks.push(el + 'ms ' + (o.type === 6 ? 'chunk' : 'type' + o.type) + ' "' + c.slice(0, 20) + '"');
    }
  }
  return { first, total: Date.now() - t0, frames, marks, text: text.slice(0, 100), sid, agent: aid };
}

for (const [label, base] of BASES) {
  console.log('\n=== ' + label + ' ===');
  try {
    const r = await run(base);
    if (r.err) { console.log('  ' + r.err); continue; }
    console.log('  frame pertama: ' + r.first + 'ms | total: ' + r.total + 'ms | frames: ' + r.frames);
    r.marks.forEach(m => console.log('   ' + m));
    console.log('  jawaban: ' + JSON.stringify(r.text));
  } catch (e) { console.log('  ERR ' + String(e.message || e).slice(0, 160)); }
}
