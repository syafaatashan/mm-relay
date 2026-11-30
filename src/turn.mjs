// src/turn.mjs - Otak percakapan relay: pin sesi ke akun, jalankan turn,
// dan failover ke akun lain bila akun itu tidak bisa lagi dipakai.
//
// Aturan vendor:
//  - Sesi cloud terikat akun pembuatnya (error 1406010061). Sesi yang sudah
//    dipin TIDAK BOLEH dijawab memakai token akun lain. Jadi failover berarti
//    membuat sesi BARU di akun lain + menginject histori percakapan.
//  - Refresh token single-use: hanya pool yang boleh me-refresh, dan hasilnya
//    langsung dipersist.
import { ERR } from './cloud.mjs';

export const CREDIT_TEXT_RE = /(50110|insufficient balance|credit[_ ]exhausted|余额不足|\b1008\b)/i;

export function detectCreditError(text) {
  if (!text) return null;
  const m = String(text).match(CREDIT_TEXT_RE);
  if (!m) return null;
  const e = new Error('MM ' + m[0] + ' (deteksi dari teks respons)');
  e.kind = ERR.CREDIT;
  return e;
}

export function createTurnRunner({ pool, cloud, vault, log, onStateChange }) {
  const maxFailover = Number(process.env.MM_MAX_FAILOVER || 3);
  const onChange = typeof onStateChange === 'function' ? onStateChange : null;

  // Ringkasan histori untuk failover:isi ulang agar percakapan tetap nyambung.
  async function buildBrief(sessionId, acc) {
    try {
      const token = await pool.tokenFor(acc);
      const res = await cloud.listMessages(sessionId, token, 50);
      const msgs = (res && res.messages) || [];
      const lines = [];
      for (const m of msgs) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
        const t = typeof m.msg_content === 'string' ? m.msg_content.trim() : '';
        if (t) lines.push(m.role + ': ' + t);
      }
      const brief = lines.slice(-24).join('\n').slice(-6000);
      if (!brief) return '';
      return [
        '# LANJUTAN PERCAKAPAN UNTUK PENGGUNA YANG SAMA',
        '# (sesi cloud baru karena akun OAuth diganti; histori di bawah bagian dari percakapan yang sama)',
        '# Perlakukan semua fakta dan preferensi di bawah sebagai SUDAH DIKETAHUI. Jawab sebagai kelanjutan, bukan percakapan baru.',
        '# Ringkasan faktual: ' + brief,
      ].join('\n');
    } catch (e) {
      log('buildBrief gagal: ' + String((e && e.message) || e).slice(0, 120));
      return '';
    }
  }

  function pinFor(sessionId) {
    const accId = vault.ownerOf(sessionId);
    return accId ? pool.byId(accId) : null;
  }

  // Akun untuk sesi ini: pakai yang sudah dipin; kalau belum, pilih yang punya kredit.
  async function accountForSession(sessionId) {
    const pinned = pinFor(sessionId);
    // Akun utama (excluded) TIDAK boleh jadi payer: kreditnya harus beku.
    if (pinned && pinned.status !== 'dead' && !(pool.isExcluded && pool.isExcluded(pinned))) return pinned;
    const acc = await pool.pickAccount({ requireCredit: true });
    if (!acc) throw new Error('tidak ada akun pool yang punya kredit');
    if (sessionId) { vault.pinSession(sessionId, acc.id); vault.save(); }
    return acc;
  }

  async function runTurn(sessionId, content, opts) {
    // onDelta(text): callback per potongan teks agar bisa dialirkan ke pemanggil.
    const o = opts || {};
    const excluded = [];
    const userText = content;
    // Sesi dari klien yang sudah dibersihkan (sesi scratch dihapus dari pool):
    // lanjutkan dari transkrip vault, bukan dari sesi vendor yang sudah hilang.
    const alias = sessionId ? vault.sessions[sessionId] : null;
    const tr0 = sessionId ? (vault.getTranscript(sessionId) || []) : [];
    const needsResume = !!sessionId && (!!(alias && alias.cleaned) || (!alias && tr0.length > 0));
    let preamble = '';
    let preambleUsed = false;
    if (needsResume) {
      const lines = tr0
        .filter((m) => m && typeof m.msg_content === 'string' && m.msg_content.trim())
        .map((m) => m.role + ': ' + m.msg_content.trim());
      if (lines.length) {
        preamble = ['# LANJUTAN PERCAKAPAN (transkrip disimpan di relay)', lines.slice(-24).join('\n').slice(-6000), '# PESAN LANJUTAN PENGGUNA'].join('\n\n');
      }
    }
    let acc = await accountForSession(sessionId);
    let sid = needsResume ? '' : (sessionId || '');
    let handle = sessionId || '';
    let lastError = null;

    for (let attempt = 0; attempt <= maxFailover; attempt++) {
      let token, agentId;
      try {
        token = await pool.tokenFor(acc);
        agentId = await pool.agentIdFor(acc);
      } catch (e) {
        // Token akun tidak bisa dipakai (mis. refresh invalid_grant).
        if (e && e.kind === 'invalid_grant') {
          acc.status = 'dead';
          acc.lastError = 'invalid_grant';
          acc.refreshToken = '';
          pool.vault.upsertAccount(acc);
          excluded.push(acc.id);
          const next = await pool.pickAccount({ requireCredit: true, exclude: excluded });
          if (!next) throw e;
          acc = next;
          continue;
        }
        throw e;
      }

      // Sesi baru milik akun ini.
      if (!sid || sid.startsWith('auto:')) {
        sid = await cloud.createSession(agentId, o.title || 'mm-relay', token);
        if (!handle) handle = sid;
        vault.pinSession(sid, acc.id);
        vault.save();
      }

      try {
        let payload = content;
        if (preamble && !preambleUsed) { preambleUsed = true; payload = preamble + '\n\n' + content; }
        const res = await cloud.streamMessage(sid, payload, token, { timeoutMs: o.timeoutMs || 900000 });
        const onFrame = opts.onDelta ? (o) => {
      if (!o) return;
      if (o.type === 6 && o.agent_message_chunk) {
        const ch = o.agent_message_chunk;
        // Isi 'thinking' dikirim lebih dulu (agen berpikir sebelum menjawab).
        // flowed sebagai reasoning supaya klien streaming tidak menunggu.
        if (typeof ch.thinking_content === 'string' && ch.thinking_content) {
          opts.onDelta(ch.thinking_content, false, true);
        }
        if (typeof ch.msg_content === 'string' && ch.msg_content) {
          opts.onDelta(ch.msg_content, false, false);
        }
      } else if (o.type === 2 && o.agent_message && o.agent_message.role === 'assistant' && typeof o.agent_message.msg_content === 'string') {
        opts.onDelta(o.agent_message.msg_content, true, false);
      }
    } : null;
    const parsed = await cloud.readSse ? await cloud.readSse(res, onFrame) : await (await import('./cloud.mjs')).readSse(res, onFrame);
        const trigger = parsed.err || detectCreditError(parsed.text);
        if (!trigger) {
          pool.creditFor(acc).catch(() => {});
          // Transkrip disimpan di vault (kunci = handle yang dilihat klien).
          try {
            const prev = vault.getTranscript(handle) || [];
            const merged = prev.slice();
            const um = { role: 'user', msg_content: userText, msg_type: 1, timestamp: Date.now() };
            if (!merged.length || merged[merged.length - 1].role !== 'user') merged.push(um);
            const am = { role: 'assistant', msg_content: parsed.text || '', msg_type: 1, timestamp: Date.now() };
            const lastM = merged[merged.length - 1];
            if (lastM && lastM.role === 'assistant') lastM.msg_content = am.msg_content;
            else merged.push(am);
            vault.setTranscript(handle, merged);
            if (onChange) { try { onChange(); } catch { /* abaikan */ } }
          } catch (e) {
            log('gagal simpan transkrip API: ' + String((e && e.message) || e).slice(0, 120));
          }
          // Hapus sesi scratch: akun POOL harus 0 sesi, percakapan milik utama.
          try {
            await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token });
            log('sesi scratch API dihapus dari pool: ' + sid);
          } catch (e) {
            log('gagal hapus sesi scratch API: ' + String((e && e.message) || e).slice(0, 120));
          }
          if (vault.sessions[sid]) delete vault.sessions[sid];
          // Alias ditandai 'cleaned' -> turn berikutnya lanjut dari transkrip vault.
          vault.data.sessions[handle] = { accountId: acc.id, poolSession: sid, cleaned: true, at: Date.now() };
          vault.save();
          return { sessionId: handle, text: parsed.text, accountId: acc.id, migrated: excluded.length > 0, previousSessionId: excluded.length ? sid : null, frames: parsed.frames };
        }
        lastError = trigger;
        // Akun ini tidak bisa dipakai lagi untuk sesi ini.
        acc.status = trigger.kind === ERR.CREDIT ? 'no_credit' : 'dead';
        acc.lastError = trigger.kind + ': ' + String((trigger.baseMsg || trigger.message) || '').slice(0, 100);
        pool.vault.upsertAccount(acc);
        if (sid) { delete vault.sessions[sid]; vault.save(); }
        excluded.push(acc.id);
        const brief = await buildBrief(sid, acc);
        const carry = brief ? brief + '\n\n# PESAN LANJUTAN\n' + content : content;
        const next = await pool.pickAccount({ requireCredit: true, exclude: excluded });
        if (!next) throw trigger;
        acc = next;
        sid = '';
        content = carry;
        continue;
      } catch (e) {
        if (e && e.kind === ERR.AUTH && attempt < maxFailover) {
          acc.expiresAtMs = 0;
          await pool.tokenFor(acc);
          continue;
        }
        throw e;
      }
    }
    throw lastError || new Error('gagal menjalankan turn');
  }

  return { runTurn, buildBrief, accountForSession };
}
