// src/ui/inject.js - Disuntikkan ke halaman app agent.minimax.io yang di-proxy.
//
// Tugas:
//  1. Arahkan semua permintaan account.minimax.io / agent.minimax.io ke relay
//     (origin sama) supaya API ikut ter-proxy dan dibayar pool.
//  2. Pastikan browser punya sesi login: minta relay sesi siap pakai,
//     tulis ke localStorage persis seperti app aslinya, lalu muat ulang.
//  3. Jangan pernah menabrak state app: semua ditulis guarded.
(() => {
  'use strict';
  if (window.__mmRelayLoaded) return;
  window.__mmRelayLoaded = true;

  const ORIGIN = location.origin;
  // Host yang wajib lewat relay: app web, API akun, dan host STREAMING
  // (agent-stream.minimax.io) - kalau bocor ke luar, sesiTerpisah &
  // 'session ownership denied' muncul karena token ≠ akun pembuat sesi.
  const REROUTE = [
    'https://account.minimax.io',
    'https://agent.minimax.io',
    'https://agent-stream.minimax.io',
    'https://api.minimax.io',
    'http://account.minimax.io',
    'http://agent.minimax.io',
    'http://agent-stream.minimax.io',
  ];

  function reroute(url) {
    if (typeof url !== 'string') return url;
    for (const base of REROUTE) {
      if (url.startsWith(base)) return url.replace(base, '');
    }
    return url;
  }

  // --- 1) patch fetch ---
  // Catatan penting: apps memanggil fetch(new Request(url, {...})). Kalau kita
  // construct ulang dengan 'new Request(url, inputRequest)', body stream-nya
  // butuh duplex:'half' - tanpa itu construct melempar dan request bocor ke
  // host asli (session ownership denied).
  function cloneRequest(req, url) {
    const init = {
      method: req.method,
      headers: req.headers,
      mode: req.mode,
      credentials: req.credentials,
      cache: req.cache,
      referrer: req.referrer,
      referrerPolicy: req.referrerPolicy,
      integrity: req.integrity,
      keepalive: req.keepalive,
      redirect: req.redirect,
      signal: req.signal,
    };
    if (req.body) { init.body = req.body; init.duplex = 'half'; }
    return new Request(url, init);
  }

  const _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          input = reroute(input);
        } else if (input instanceof URL) {
          input = reroute(input.toString());
        } else if (typeof Request !== 'undefined' && input instanceof Request) {
          const u = reroute(input.url);
          if (u !== input.url) input = cloneRequest(input, u);
        } else if (input && input.url) {
          const u = reroute(input.url);
          if (u !== input.url) {
            const clone = Object.create(Object.getPrototypeOf(input));
            Object.assign(clone, input);
            try { clone.url = u; } catch (e) { /* frozen */ }
            input = clone;
          }
        }
      } catch (e) {
        console.warn('[mm-relay] gagal rewrite url', e && e.message);
      }
      return _fetch.call(this, input, init);
    };
  }

  // --- 2) patch XMLHttpRequest (axios memakai XHR di browser) ---
  const _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try { url = reroute(url); } catch { /* biakon */ }
    return _open.call(this, method, url, ...rest);
  };

  // --- 3) sesi login ---
  const K = {
    token: '_token',
    uuid: 'UNIQUE_USER_ID',
    detail: 'user_detail_agent',
    hw: 'USER_HARD_WARE_INFO',
    tabDev: 'tab_device_id',
    hdr: 'NATIVE_NETWORK_PUBLIC_HEADER',
  };

  // Validasi sesi tiap muat halaman: token dari relay adalah acuan.
  // Kalau akun utama diganti, token browser jadi basi -> ambil yang baru.
  async function validateIdentity() {
    try {
      const res = await fetch('/__mm/session', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      if (!res.ok) return;
      const s = await res.json();
      if (!s || !s.token) return;
      const cur = localStorage.getItem(K.token) || '';
      if (cur !== s.token && applySession(s)) {
        setTimeout(() => location.reload(), 150);
      }
    } catch { /* abaikan */ }
  }

  function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || '') || fallback; }
    catch { return fallback; }
  }

  function applySession(s) {
    if (!s || !s.token) return false;
    localStorage.setItem(K.token, s.token);
    localStorage.setItem(K.uuid, s.uuid || ('relay' + Date.now()));
    const detail = Object.assign({}, readJson(K.detail, {}), s.userDetail || {});
    if (!detail.token) detail.token = s.token;
    localStorage.setItem(K.detail, JSON.stringify(detail));
    if (!localStorage.getItem(K.hw)) {
      localStorage.setItem(K.hw, JSON.stringify({
        device_id: s.deviceId || '0', platform: 'web', browser: 'Chrome',
      }));
    }
    if (!localStorage.getItem(K.hdr)) localStorage.setItem(K.hdr, JSON.stringify({}));
    try {
      if (!sessionStorage.getItem(K.tabDev)) {
        sessionStorage.setItem(K.tabDev, String(1e7 + Math.floor(9e7 * Math.random())));
      }
    } catch { /* abaikan */ }
    // cookie _token supaya LooksLikeLogin di server juga true
    document.cookie = K.token + '=' + encodeURIComponent(s.token) + '; Path=/; Max-Age=86400; SameSite=Lax';
    localStorage.setItem('mm_relay_session_at', String(Date.now()));
    return true;
  }

  async function ensureSession(attempt = 0) {
    // Sudah ada token? Pastikan masih dipakai, jangan menimpa.
    const existing = localStorage.getItem(K.token);
    if (existing && existing.length > 40) return;
    let res;
    try {
      res = await fetch('/__mm/session', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    } catch { res = null; }
    if (res && res.ok) {
      let s;
      try { s = await res.json(); } catch { s = null; }
      if (s && applySession(s)) {
        setTimeout(() => location.reload(), 120);
        return;
      }
    }
    // Relay mungkin sedang restart (502/timeout). Coba lagi, jangan biarkan
    // aplikasi tertahan logout.
    if (attempt < 6) {
      setTimeout(() => ensureSession(attempt + 1), 2500);
    } else {
      console.warn('[mm-relay] gagal mengambil sesi dari relay');
    }
  }

  // Sesi login (JWT akun utama) punya masa berlaku. Kalau sudah tua, ambil
  // sesi baru dari relay lalu muat ulang, supaya app tidak logout sendiri.
  const injectedAt = Number(localStorage.getItem('mm_relay_session_at') || 0);
  const MAX_AGE = 6 * 60 * 60 * 1000;
  if (!localStorage.getItem(K.token) || (Date.now() - injectedAt) > MAX_AGE) {
    ensureSession();
  } else {
    // Token ada -> pastikan masih milik akun utama yang aktif.
    validateIdentity();
  }
  // Penjaga: kalau app logout sendiri (mis. relay sempat restart), pulihkan
  // sesi tanpa perlu reload manual oleh pengguna.
  setInterval(() => {
    if (!localStorage.getItem(K.token)) ensureSession();
  }, 15000);

  // --- Hilangkan issue Chrome: field form tanpa id/name ---
  // App asli merender <input type="file"> tanpa id/name, jadi Chrome menulis
  // issue "A form field element should have an id or name attribute".
  // Kita beri id/name otomatis begitu elemen muncul (React render dinamis).
  // Penghitung id: beberapa elemen boleh punya data-testid sama, jadi id
  // harus unik (Chrome: "Duplicate form field id in the same form").
  const idCounters = {};
  function uniqueFieldId(base) {
    idCounters[base] = (idCounters[base] || 0) + 1;
    let id = 'mm-relay-' + base + '-' + idCounters[base];
    while (document.getElementById(id)) {
      idCounters[base]++;
      id = 'mm-relay-' + base + '-' + idCounters[base];
    }
    return id;
  }
  function patchFormFields(root) {
    if (!root || root.nodeType !== 1) return;
    const list = [];
    if (root.matches && root.matches('input,textarea,select')) list.push(root);
    if (root.querySelectorAll) list.push(...root.querySelectorAll('input,textarea,select'));
    for (const el of list) {
      const base = String(el.getAttribute('data-testid') || el.getAttribute('type') || 'field')
        .replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'field';
      // id harus unik; name dicek terpisah (app asli kadang menghapus 'name').
      if (!el.id || document.getElementById(el.id) !== el) {
        el.setAttribute('id', uniqueFieldId(base));
      }
      if (!el.getAttribute('name')) el.setAttribute('name', 'mm_relay_' + base);
    }
  }
  function startFormFieldPatch() {
    const run = () => { if (document.body) patchFormFields(document.body); };
    if (document.body) run();
    else document.addEventListener('DOMContentLoaded', run, { once: true });
    if (window.__mmRelayFormObserver) return;
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) if (n.nodeType === 1) patchFormFields(n);
      }
    });
    const obs = () => {
      if (document.body && !window.__mmRelayFormObserver) {
        window.__mmRelayFormObserver = mo;
        mo.observe(document.body, { childList: true, subtree: true });
      }
    };
    if (document.body) obs();
    else document.addEventListener('DOMContentLoaded', obs, { once: true });
  }
  startFormFieldPatch();

  // Info relay sengaja TIDAK dicetak ke console agar console browser bersih.
  // (Aktifkan bila perlu: localStorage.setItem('mm_relay_debug', '1'))
})();
