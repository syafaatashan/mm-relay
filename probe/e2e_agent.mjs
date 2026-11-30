import fs from 'node:fs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';

const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  .map(s => { const i = s.indexOf('|'); return i > 0 ? { email: s.slice(0, i).trim(), password: s.slice(i + 1).trim() } : null; })
  .filter(Boolean);
const a = accs[1];

const lg = await loginWithPassword(a.email, a.password);
console.log('login ok=', lg.ok, 'code=', lg.code);
if (!lg.ok) { console.log('msg=', lg.msg); process.exit(1); }

const tok = lg.accessToken;
const hdr = (raw2 = '') => {
  const ts = String(Math.floor(Date.now()/1000));
  return { Authorization: 'Bearer ' + tok, 'x-timestamp': ts, 'x-signature': md5(ts + SALT + raw2), Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 Chrome/156.0.0.0' };
};
const get = async (path) => {
  const res = await fetch(CLOUD + path + (path.includes('?') ? '&' : '?') + 'client=desktop', { headers: hdr() });
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, text: t.slice(0, 200) };
};
const post = async (path, body) => {
  const raw2 = JSON.stringify(body);
  const res = await fetch(CLOUD + path + '?client=desktop', { method: 'POST', headers: { ...hdr(raw2), 'Content-Type': 'application/json' }, body: raw2 });
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: res.status, json: j, text: t.slice(0, 300) };
};

// 1) credit sebelum claim
const c1 = await get('/minimax-cloud/api/v1/credit/details');
const d1 = (c1.json && c1.json.details) || [];
console.log('credit_before http=' + c1.status + ' remaining=' + d1.reduce((s, x) => s + Number(x.remaining_amount || 0), 0));

// 2) signin status
const ss = await get('/minimax-cloud/api/v1/signin/status?timezone_id=Asia%2FMakassar');
const days = (ss.json && ss.json.data && ss.json.data.days) || [];
const today = days.find((d) => d.is_today);
console.log('signin_status http=' + ss.status + ' today_status=' + (today && today.status) + ' claimed=' + !!(today && today.status === 3));

// 3) claim
const cl = await post('/minimax-cloud/api/v1/signin/claim', {});
const cd = (cl.json && cl.json.data) || {};
console.log('claim http=' + cl.status + ' claim_result=' + cd.claim_result + ' points=' + cd.points);

// 4) credit setelah claim
const c2 = await get('/minimax-cloud/api/v1/credit/details');
const d2 = (c2.json && c2.json.details) || [];
console.log('credit_after http=' + c2.status + ' remaining=' + d2.reduce((s, x) => s + Number(x.remaining_amount || 0), 0));

// 5) agent list -> agent id
const ag = await get('/minimax-cloud/api/v1/agent');
const agents = (ag.json && (ag.json.agents || (ag.json.data || {}).agents)) || [];
console.log('agent http=' + ag.status + ' count=' + agents.length + ' id=' + (agents[0] && agents[0].name) + ' role=' + (agents[0] && agents[0].agent_role));

// 6) create session
const sid = await post('/minimax-cloud/api/v1/agent/' + agents[0].name + '/session', { title: 'relay-e2e' });
const sessionId = sid.json && (sid.json.session_id ?? sid.json.sessionId ?? (sid.json.data || {}).session_id);
console.log('create_session http=' + sid.status + ' session=' + (sessionId ? 'OK' : 'FAIL') + ' ' + (sessionId || sid.text));

// 7) SSE message
if (sessionId) {
  const body = { content: 'Sebutkan satu kata: READY', sender: { session_id: sessionId, device_name: 'relay', agent_name: 'relay', title: 'relay' } };
  const raw2 = JSON.stringify(body);
  const res = await fetch(CLOUD + '/minimax-cloud/api/v1/session/' + sessionId + '/message?client=desktop', {
    method: 'POST', headers: { ...hdr(raw2), 'Content-Type': 'application/json' }, body: raw2,
  });
  console.log('sse_http=' + res.status + ' ctype=' + res.headers.get('content-type'));
  let text = '', streamed = '';
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    const piece = dec.decode(chunk, { stream: true }); text += piece;
    for (const line of piece.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { const o = JSON.parse(line.slice(5).trim());
        if (o.base_resp && Number(o.base_resp.status_code||0) !== 0) { console.log('SSE_BASE_ERR ' + o.base_resp.status_code + ' ' + o.base_resp.status_msg); }
        if (o.type === 6 && o.agent_message_chunk) streamed += (o.agent_message_chunk.msg_content || '');
        if (o.type === 2 && o.agent_message) streamed = o.agent_message.msg_content || streamed;
      } catch {}
    }
  }
  console.log('sse_answer=' + JSON.stringify((streamed||'').trim().slice(0,120)));
}
