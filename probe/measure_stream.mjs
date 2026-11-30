// Ukur streaming: waktu tibanya tiap frame SSE di beberapa jalur.
import fs from 'node:fs';
import { loginWithPassword, md5, SALT } from '../src/oauth.mjs';

const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0,i).trim(), password: s.slice(i+1).trim() } : null; })
  .filter(Boolean);
const acc = accs[5];
const lg = await loginWithPassword(acc.email, acc.password);
if (!lg.ok) { console.log('login gagal', lg.code); process.exit(1); }
const ts = Math.floor(Date.now()/1000);
const H = (b='') => ({ Authorization: 'Bearer ' + lg.accessToken, 'x-timestamp': String(ts), 'x-signature': md5(ts+SALT+b), Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 Chrome/156.0.0.0' });

// buat sesi di akun pool ini
const ag = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent?client=desktop', { headers: H() })).json();
const aid = (ag.agents || []).find(a => a.agent_role === 'mavis')?.name || ag.agents[0].name;
const sc = await (await fetch('https://agent.minimax.io/minimax-cloud/api/v1/agent/' + aid + '/session?client=desktop', {
  method: 'POST', headers: { ...H(JSON.stringify({ title: 'timing' })), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'timing' }) })).json();
const sid = sc.session_id;
console.log('sesi', sid, 'agent', aid);

async function measure(label, url, headers, body) {
  const t0 = Date.now();
  const res = await fetch(url, { method: 'POST', headers, body });
  const first = { ms: null, type: null, text: '' };
  const marks = [];
  const dec = new TextDecoder();
  let buf = '', frames = 0, text = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      frames++;
      let o; try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
      const el = Date.now() - t0;
      const kind = o.type === 6 ? 'chunk' : (o.type === 2 ? 'final' : String(o.type));
      const c = o.agent_message_chunk ? (o.agent_message_chunk.msg_content || '') : (o.agent_message ? (o.agent_message.msg_content || '') : '');
      if (c) text += c;
      if (first.ms === null) { first.ms = el; first.type = kind; first.text = c.slice(0, 30); }
      if (marks.length < 12) marks.push(el + 'ms ' + kind + ' "' + c.slice(0, 24) + '"');
    }
  }
  console.log('\n=== ' + label + ' ===');
  console.log('  http=' + res.status + ' frames=' + frames + ' total=' + (Date.now() - t0) + 'ms');
  console.log('  frame pertama: ' + first.ms + 'ms (' + first.type + ') "' + first.text + '"');
  marks.forEach(m => console.log('   ' + m));
  console.log('  jawaban: ' + JSON.stringify(text.slice(0, 120)));
}

const body = JSON.stringify({ content: 'Sebutkan satu kata: TIMING', sender: { session_id: sid, device_name: 'mm-relay', agent_name: 'mavis', title: 'timing' } });

// A) vendor langsung, Bearer (cara proxy kita sekarang)
await measure('A. vendor agent-stream?langsung Bearer',
  'https://agent-stream.minimax.io/minimax-cloud/api/v1/session/' + sid + '/message?client=desktop',
  { ...H(body), 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body);
