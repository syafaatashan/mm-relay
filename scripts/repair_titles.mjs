// scripts/repair_titles.mjs - Beri judul pada sesi yang kosong (tampil "Unnamed session").
//
// Vendor memberi judul otomatis setelah pesan pertama masuk. Sesi yang tak pernah
// menerima pesan tetap kosong. Skrip ini memberi judul dari pesan pertama.
// Dijalankan sekali (lokal) -> perbaiki di sisi vendor.
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';

const vaultFile = process.argv[2] || path.join(process.cwd(), 'data', 'vault.enc');
const maxAccounts = Number(process.env.MAX_ACCOUNTS || 40);
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const log = (m) => console.log(m);

let scanned = 0, unnamed = 0, fixed = 0, failed = 0;
for (const acc of vault.accounts.slice(0, maxAccounts)) {
  if (!acc.accessToken && !acc.refreshToken) continue;
  let token, agentId;
  try {
    token = acc.accessToken;
    const ag = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent', query: { client: 'desktop' }, token });
    const list = ag.agents || (ag.data && ag.data.agents) || [];
    const pick = list.find((a) => a.agent_role === 'mavis') || list[0];
    if (!pick) continue;
    agentId = String(pick.name);
    const sj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/agent/' + encodeURIComponent(agentId) + '/session', query: { limit: 50 }, token });
    const sessions = sj.sessions || (sj.data && sj.data.sessions) || [];
    scanned += sessions.length;
    for (const s of sessions) {
      const sid = String(s.session_id ?? s.id ?? '');
      if (!sid) continue;
      if (String(s.title || '').trim()) continue;
      unnamed++;
      try {
        const mj = await cloud.call({ method: 'GET', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid) + '/message', query: { limit: 5 }, token });
        const msgs = mj.messages || (mj.data && mj.data.messages) || [];
        const first = msgs.find((m) => m.role === 'user' && typeof m.msg_content === 'string' && m.msg_content.trim());
        const title = first ? first.msg_content.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
        if (!title) { failed++; continue; }
        await cloud.call({ method: 'PATCH', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(sid), body: { title }, token });
        fixed++;
      } catch (e) { failed++; }
    }
  } catch (e) { /* akun tidak bisa dipakai */ }
}
log('scanned=' + scanned + ' unnamed=' + unnamed + ' fixed=' + fixed + ' failed=' + failed);
