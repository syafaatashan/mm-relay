// src/proxy.mjs - Modus proxy native: relay meneruskan path API MiniMax Cloud
// apa adanya, jadi MCode CLI bisa memakai MCODE_API_BASE_URL=relay.
//
// Aturan:
//  - Authorization milik caller DIABAIKAN; relay memakai token akun pool.
//  - agentId -> accountId dipetakan supaya create session & message memakai
//    akun yang sama (session ownership).
//  - SSE diteruskan mentah (streaming), bukan dibungkus.
import { readSse } from './cloud.mjs';
import { detectCreditError } from './turn.mjs';

// Host streaming resmi: agent.minimax.io membalas SSE sekaligus di akhir.
const STREAM_HOST = 'https://agent-stream.minimax.io';
const isStreamPath = (p, m) => (m === 'POST' && /\/session\/[^/]+\/message$/.test(p)) || /\/events$/.test(p);

const PREFIX = '/minimax-cloud/api/v1';

function agentIdFromPath(p) {
  const m = p.match(/^\/minimax-cloud\/api\/v1\/agent\/([^/]+)\/session$/);
  return m ? decodeURIComponent(m[1]) : null;
}
function sessionIdFromPath(p) {
  const m = p.match(/^\/minimax-cloud\/api\/v1\/session\/([^/]+)(\/message)?$/);
  return m ? { sid: decodeURIComponent(m[1]), messages: !!m[2] } : null;
}

export function isNativePath(p) {
  return p.startsWith(PREFIX);
}

// Teruskan satu request ke agent.minimax.io memakai akun pool yang tepat.
export async function handleNative({ req, res, path, query, bodyBuffer, pool, cloud, vault, log }) {
  const method = req.method;
  const rawBody = bodyBuffer && bodyBuffer.length ? bodyBuffer.toString('utf8') : '';

  // 1) Tentukan akun.
  let acc = null;
  let agentId = agentIdFromPath(path);
  const sess = sessionIdFromPath(path);

  if (sess) {
    const accId = vault.ownerOf(sess.sid);
    acc = accId ? pool.byId(accId) : null;
    if (!acc) {
      // Sesi milik caller tapi belum dipin (mis. caller pakai CLI sendiri):
      // cari akun yang punya sesi itu via listSessions.
      acc = await findOwnerBySession(pool, cloud, sess.sid);
      if (acc) { vault.pinSession(sess.sid, acc.id); vault.save(); }
    }
    if (!acc) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ base_resp: { status_code: 1406010061, status_msg: 'session not owned by relay' } }));
      return;
    }
  } else if (agentId) {
    const isCreate = /\/session$/.test(path) && method === 'POST';
    if (isCreate) {
      // Kalau peta agent->akun sudah ada (durable), pakai akun itu supaya
      // daftar agent dan create session konsisten.
      const mappedId = vault.ownerOfAgent ? vault.ownerOfAgent(agentId) : null;
      if (mappedId) {
        const mapped = pool.byId(mappedId);
        if (mapped && mapped.status !== 'dead') acc = mapped;
      }
      // Create session: SELALU rotasi ke akun lain yang punya kredit, supaya
      // kredit harian tersebar di banyak akun. agentId milik akun lain
      // DITOLAK vendor (1406010061), jadi path di-rewrite ke agentId akun
      // yang dipilih.
      if (!acc) acc = await pool.pickAccount({ requireCredit: true });
      if (acc) {
        const own = await pool.agentIdFor(acc);
        if (own) agentId = own;
      }
    }
    if (!acc) {
      const accId = vault.ownerOfAgent ? vault.ownerOfAgent(agentId) : null;
      acc = accId ? pool.byId(accId) : null;
    }
    if (!acc) {
      for (const a of pool.accounts.slice(0, 60)) {
        if (!a.accessToken && !a.refreshToken) continue;
        try {
          const id = await pool.agentIdFor(a);
          if (id === agentId) { acc = a; break; }
        } catch { /* akun tidak bisa dipakai */ }
      }
      if (acc) vault.pinAgent(agentId, acc.id);
    }
    if (!acc) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ base_resp: { status_code: 1406000000, status_msg: 'agent not available' } }));
      return;
    }
    if (isCreate && agentId) vault.pinAgent(agentId, acc.id);
  } else {
    // Endpoint umum (agent, credit, signin): pakai akun utama pool.
    acc = pool.primary() || await pool.pickAccount({ requireCredit: false });
    if (!acc) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'no account available' }));
      return;
    }
  }

  const token = await pool.tokenFor(acc);
  let upPath = path;
  if (agentId && upPath.startsWith('/minimax-cloud/api/v1/agent/')) {
    upPath = '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + upPath.slice(('/minimax-cloud/api/v1/agent/' + encodeURIComponent(String(agentIdFromPath(path) || ''))).length);
  }
  const url = new URL((isStreamPath(upPath, method) ? STREAM_HOST : cloud.base) + upPath);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  if (!url.searchParams.get('client')) url.searchParams.set('client', 'desktop');

  const headers = cloud.headers(token, rawBody);
  if (rawBody) headers['Content-Type'] = req.headers['content-type'] || 'application/json';

  const upstream = await fetch(url.toString(), {
    method, headers, body: rawBody || undefined,
    signal: AbortSignal.timeout(Number(process.env.MM_IDLE_MS || 900000)),
  });

  const ctype = upstream.headers.get('content-type') || '';
  if (ctype.includes('text/event-stream')) {
    res.writeHead(upstream.status, { 'Content-Type': ctype, 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'x-mm-account': acc.id });
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
    return;
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  // Sesi yang baru dibuat harus DIPIN ke akun ini; kalau tidak, pesan berikutnya
  // tidak tahu akun mana yang berhak menjawab (ownership).
  if (method === 'POST' && /\/agent\/[^/]+\/session$/.test(path)) {
    try {
      const j = JSON.parse(buf.toString('utf8'));
      const sid = j && (j.session_id ?? j.sessionId ?? (j.data && j.data.session_id));
      if (sid) { vault.pinSession(String(sid), acc.id); vault.save(); }
    } catch { /* body bukan JSON */ }
  }
  const out = { ...upstream.headers };
  delete out['content-encoding'];
  delete out['content-length'];
  // Cookie upstream (bm_sz) menimpa cookie visitor relay -> jangan diteruskan.
  delete out['set-cookie'];
  res.writeHead(upstream.status, out);
  res.end(buf);
}

// Cari akun pemilik sesi lewat listSessions (hanya akun owner bisa).
async function findOwnerBySession(pool, cloud, sessionId) {
  for (const a of pool.accounts.slice(0, 40)) {
    if (!a.accessToken && !a.refreshToken) continue;
    try {
      const token = await pool.tokenFor(a);
      const agentId = await pool.agentIdFor(a);
      const j = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session', query: { limit: 50 }, token });
      const list = (j && (j.sessions || (j.data && j.data.sessions))) || [];
      if (list.some((s) => String(s.session_id ?? s.id ?? '') === String(sessionId))) return a;
    } catch { /* lanjut */ }
  }
  return null;
}
