// src/ui/app.js - Web UI relay MiniMax Code Cloud.
//
// Semua panggilan lewat API relay sendiri (same-origin):
//   GET  /minimax-cloud/api/v1/agent                  -> daftar agent
//   POST /minimax-cloud/api/v1/agent/{agentId}/session -> sesi baru (rotasi akun)
//   POST /minimax-cloud/api/v1/session/{sid}/message  -> SSE agent (streaming asli)
// Relay yang abstracted: pemanggil tak pernah melihat token akun.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const KEY_STORE = 'mm-relay-key';
  const SESSION_STORE = 'mm-relay-sessions';

  const state = {
    key: '',
    agentId: '',
    sessions: [],          // {id, title, createdAt, accountId}
    activeId: null,
    controller: null,
    streaming: false,
  };

  // ---------------- util ----------------
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function mdLite(src) {
    // Render aman: escape dulu, lalu blok kode & markdown dasar.
    let s = esc(src);
    const blocks = [];
    s = s.replace(/\`\`\`([\s\S]*?)\`\`\`/g, (m, code) => {
      blocks.push('<pre><code>' + code.replace(/^\n|\n$/g, '') + '</code></pre>');
      return '\u0000B' + (blocks.length - 1) + '\u0000';
    });
    s = s.replace(/\`([^\`\n]+)\`/g, (m, code) => '<span class="inline-code">' + code + '</span>');
    s = s.replace(/^### (.*)$/gm, '<strong>$1</strong>');
    s = s.replace(/^## (.*)$/gm, '<strong>$1</strong>');
    s = s.replace(/^# (.*)$/gm, '<strong>$1</strong>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/^- (.*)$/gm, '• $1');
    s = s.replace(/\n/g, '<br>');
    s = s.replace(/\u0000B(\d+)\u0000/g, (m, i) => blocks[Number(i)]);
    return s;
  }

  function timeAgo(ts) {
    const d = Math.floor((Date.now() - ts) / 1000);
    if (d < 60) return 'baru saja';
    if (d < 3600) return Math.floor(d / 60) + ' mnt lalu';
    if (d < 86400) return Math.floor(d / 3600) + ' jam lalu';
    return Math.floor(d / 86400) + ' hari lalu';
  }

  // ---------------- auth ----------------
  function setConn(cls, text) {
    const el = $('connState');
    el.className = 'conn ' + cls;
    el.querySelector('span').textContent = text;
  }

  async function api(path, opts) {
    const o = Object.assign({}, opts || {});
    o.headers = Object.assign({ 'Authorization': 'Bearer ' + state.key }, o.headers || {});
    const res = await fetch(path, o);
    if (res.status === 401) {
      showOverlay('Kunci relay salah atau kedaluwarsa.');
      throw new Error('unauthorized');
    }
    return res;
  }

  function showOverlay(errMsg) {
    $('overlayErr').hidden = !errMsg;
    if (errMsg) $('overlayErr').textContent = errMsg;
    $('overlay').hidden = false;
    setTimeout(() => $('keyInput').focus(), 30);
  }
  function hideOverlay() { $('overlay').hidden = true; }

  $('loginBtn').addEventListener('click', async () => {
    const k = $('keyInput').value.trim();
    if (!k) return;
    state.key = k;
    try {
      const res = await fetch('/health');
      if (!res.ok) throw new Error('health');
      localStorage.setItem(KEY_STORE, k);
      hideOverlay();
      await boot();
    } catch (e) {
      showOverlay('Relay tidak terjangkau.');
    }
  });
  $('keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('loginBtn').click(); });

  $('logoutBtn').addEventListener('click', () => {
    localStorage.removeItem(KEY_STORE);
    state.key = '';
    $('keyInput').value = '';
    showOverlay('');
  });

  // ---------------- sessions (lokal browser) ----------------
  function loadSessions() {
    try { state.sessions = JSON.parse(localStorage.getItem(SESSION_STORE) || '[]'); }
    catch { state.sessions = []; }
  }
  function saveSessions() {
    localStorage.setItem(SESSION_STORE, JSON.stringify(state.sessions.slice(0, 60)));
  }

  function renderSessions() {
    const ul = $('sessionList');
    ul.innerHTML = '';
    $('sessionEmpty').hidden = state.sessions.length > 0;
    for (const s of state.sessions) {
      const li = document.createElement('li');
      li.className = 'session-item' + (s.id === state.activeId ? ' active' : '');
      li.innerHTML = '<span class="t"></span>' + (s.accountId ? '<span class="acct"></span>' : '');
      li.querySelector('.t').textContent = s.title || 'Percakapan baru';
      const acctEl = li.querySelector('.acct');
      if (acctEl) acctEl.textContent = s.accountId ? s.accountId.replace(/^acc_/, '') : '';
      li.addEventListener('click', () => openSession(s.id));
      ul.appendChild(li);
    }
  }

  // ---------------- messages ----------------
  function addMessage(role, text) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    const av = document.createElement('div');
    av.className = 'msg-avatar';
    av.textContent = role === 'user' ? 'U' : 'M';
    const body = document.createElement('div');
    body.className = 'msg-body';
    const head = document.createElement('div');
    head.className = 'msg-role';
    head.textContent = role === 'user' ? 'Kamu' : 'MiniMax Code';
    body.appendChild(head);
    const content = document.createElement('div');
    content.className = 'msg-text';
    body.appendChild(content);
    wrap.appendChild(av);
    wrap.appendChild(body);
    $('messages').appendChild(wrap);
    $('welcome').hidden = true;
    scrollDown();
    return { wrap, content, head };
  }

  function scrollDown() {
    const t = $('thread');
    t.scrollTop = t.scrollHeight;
  }

  // ---------------- agent + streaming ----------------
  async function loadAgent() {
    try {
      const res = await api('/minimax-cloud/api/v1/agent?client=desktop');
      const j = await res.json();
      const list = j.agents || (j.data && j.data.agents) || [];
      const pick = list.find((a) => a.agent_role === 'mavis') || list[0];
      state.agentId = pick ? String(pick.name) : '';
      $('statusBadge').textContent = state.agentId ? 'agent siap' : 'agent?';
    } catch (e) {
      $('statusBadge').textContent = 'agent gagal';
    }
  }

  async function ensureSession() {
    const cur = state.sessions.find((s) => s.id === state.activeId);
    if (cur && cur.sid) return cur;
    // agentId mungkin belum termuat (balapan dengan boot) -> muat sekarang.
    if (!state.agentId) {
      $('statusBadge').textContent = 'menyiapkan...';
      await loadAgent();
      if (!state.agentId) throw new Error('agent tidak tersedia');
    }
    const res = await api('/minimax-cloud/api/v1/agent/' + encodeURIComponent(state.agentId) + '/session?client=desktop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'relay-web' }),
    });
    const j = await res.json();
    const sid = j.session_id || j.sessionId || (j.data && j.data.session_id);
    if (!sid) throw new Error('gagal membuat sesi');
    const s = { id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), sid: String(sid), title: 'Percakapan baru', createdAt: Date.now(), accountId: '' };
    state.sessions.unshift(s);
    state.activeId = s.id;
    saveSessions();
    renderSessions();
    return s;
  }

  function openSession(id) {
    const s = state.sessions.find((x) => x.id === id);
    if (!s) return;
    state.activeId = id;
    $('messages').innerHTML = '';
    $('welcome').hidden = false;
    if (s.messages) {
      $('welcome').hidden = true;
      for (const m of s.messages) {
        const r = addMessage(m.role, '');
        r.content.innerHTML = mdLite(m.content);
      }
    }
    renderSessions();
  }

  async function send(text) {
    if (state.streaming) return;
    let s;
    try {
      s = await ensureSession();
    } catch (e) {
      const b = addMessage('assistant', '');
      b.content.innerHTML = '**Gagal menyiapkan sesi:** ' + esc(String((e && e.message) || e));
      return;
    }
    s.messages = s.messages || [];
    s.messages.push({ role: 'user', content: text });
    if (!s.title || s.title === 'Percakapan baru') {
      s.title = text.slice(0, 42) + (text.length > 42 ? '…' : '');
      renderSessions();
    }
    saveSessions();

    const u = addMessage('user', '');
    u.content.innerHTML = mdLite(text);
    const a = addMessage('assistant', '');
    a.content.innerHTML = '<span class="cursor-blink"></span>';

    state.streaming = true;
    $('sendBtn').hidden = true;
    $('stopBtn').hidden = false;
    $('input').disabled = true;
    setConn('ok', 'mengalir');
    state.controller = new AbortController();

    let answer = '';
    let thinking = '';
    let accId = '';
    try {
      const body = {
        content: text,
        sender: { session_id: s.sid, device_name: 'mm-relay-web', agent_name: 'mavis', title: 'relay-web' },
      };
      const res = await api('/minimax-cloud/api/v1/session/' + encodeURIComponent(s.sid) + '/message?client=desktop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
        body: JSON.stringify(body),
        signal: state.controller.signal,
      });
      accId = res.headers.get('x-mm-account') || '';
      if (accId) { s.accountId = accId; $('acctBadge').hidden = false; $('acctBadge').textContent = accId.replace(/^acc_/, ''); }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          let o;
          try { o = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (o.base_resp && Number(o.base_resp.status_code || 0) !== 0) {
            throw new Error('MM ' + o.base_resp.status_code + ' ' + (o.base_resp.status_msg || ''));
          }
          if (o.type === 6 && o.agent_message_chunk) {
            const ch = o.agent_message_chunk;
            if (ch.thinking_content) thinking += ch.thinking_content;
            if (ch.msg_content) answer += ch.msg_content;
          }
          if (o.type === 2 && o.agent_message && o.agent_message.role === 'assistant') {
            answer = o.agent_message.msg_content || answer;
          }
          if (thinking) {
            let d = a.wrap.querySelector('.thinking');
            if (!d) {
              d = document.createElement('details');
              d.className = 'thinking';
              d.innerHTML = '<summary>Proses berpikir</summary><div class="thinking-body"></div>';
              a.content.parentNode.insertBefore(d, a.content);
            }
            d.querySelector('.thinking-body').textContent = thinking;
          }
          a.content.innerHTML = mdLite(answer) + '<span class="cursor-blink"></span>';
          scrollDown();
        }
      }
      a.content.innerHTML = mdLite(answer);
      s.messages.push({ role: 'assistant', content: answer });
      saveSessions();
    } catch (e) {
      if (e && e.name === 'AbortError') {
        a.content.innerHTML = mdLite(answer) + '\n\n_(dihentikan)_';
      } else {
        a.content.innerHTML = mdLite(answer) + '\n\n**Gagal:** ' + esc(String((e && e.message) || e));
      }
    } finally {
      state.streaming = false;
      state.controller = null;
      $('sendBtn').hidden = false;
      $('stopBtn').hidden = true;
      $('input').disabled = false;
      setConn('ok', 'tersambung');
      $('input').focus();
      scrollDown();
    }
  }

  $('stopBtn').addEventListener('click', () => {
    if (state.controller) state.controller.abort();
  });

  // ---------------- composer ----------------
  const input = $('input');
  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 240) + 'px';
  };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      autosize();
      send(v);
    }
  });
  $('sendBtn').addEventListener('click', () => {
    const v = input.value.trim();
    if (!v) return;
    input.value = '';
    autosize();
    send(v);
  });
  document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    input.value = c.textContent;
    autosize();
    input.focus();
  }));

  $('newChatBtn').addEventListener('click', () => {
    state.activeId = null;
    $('messages').innerHTML = '';
    $('welcome').hidden = false;
    renderSessions();
    input.focus();
  });

  // ---------------- sidebar toggle ----------------
  $('collapseBtn').addEventListener('click', () => $('app').classList.add('collapsed'));
  $('expandBtn').addEventListener('click', () => $('app').classList.remove('collapsed'));

  // ---------------- pool status ----------------
  async function loadPool() {
    try {
      const res = await api('/health');
      const j = await res.json();
      const p = j.pool || {};
      $('poolAccounts').textContent = p.total != null ? p.total : '-';
      $('poolActive').textContent = p.active != null ? p.active : '-';
      $('poolDead').textContent = p.dead != null ? p.dead : '-';
      $('poolCredit').textContent = p.creditSum != null ? Math.round(p.creditSum).toLocaleString('id-ID') : '-';
      setConn('ok', 'tersambung');
    } catch (e) {
      setConn('err', 'terputus');
    }
  }

  // ---------------- boot ----------------
  async function boot() {
    loadSessions();
    renderSessions();
    await loadAgent();
    await loadPool();
    setInterval(loadPool, 30000);
    input.focus();
  }

  const saved = localStorage.getItem(KEY_STORE);
  if (saved) {
    state.key = saved;
    fetch('/health').then(() => { hideOverlay(); boot(); }).catch(() => showOverlay(''));
  } else {
    showOverlay('');
  }
})();
