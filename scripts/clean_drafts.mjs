// scripts/clean_drafts.mjs - Hapus draft kosong (tanpa pesan & tanpa judul) yangibekan.
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vault = new Vault({ file: process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc'), passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const maxAccounts = Number(process.env.MAX_ACCOUNTS || 120);
const dry = process.env.DRY === '1';
let total = 0, empty = 0, deleted = 0, kept = 0, err = 0;
for (const acc of vault.accounts.slice(0, maxAccounts)) {
  if (!acc.accessToken && !acc.refreshToken) continue;
  try {
    const token = acc.accessToken;
    const ag = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token });
    const list = ag.agents || (ag.data && ag.data.agents) || [];
    const pick = list.find((a) => a.agent_role === 'mavis') || list[0];
    if (!pick) continue;
    const aid = String(pick.name);
    const sj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(aid) + '/session', query: { limit: 100 }, token });
    const sessions = sj.sessions || (sj.data && sj.data.sessions) || [];
    for (const s of sessions) {
      const sid = String(s.session_id ?? s.id ?? '');
      if (!sid) continue;
      total++;
      if (String(s.title || '').trim()) { kept++; continue; }
      empty++;
      // pastikan benar-benar kosong (tidak ada pesan)
      try {
        const mj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/message', query: { limit: 3 }, token });
        const msgs = mj.messages || (mj.data && mj.data.messages) || [];
        if (msgs.length) { kept++; continue; }
      } catch { kept++; continue; }
      if (dry) continue;
      try {
        const r = await cloud.call({ method: 'DELETE', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), token });
        if (r && r.success) deleted++; else err++;
      } catch { err++; }
    }
  } catch { /* akun tidak bisa dipakai */ }
}
console.log('total=' + total + ' bertitle=' + kept + ' kosong=' + empty + ' dihapus=' + deleted + ' gagal=' + err + (dry ? ' (DRY RUN)' : ''));
