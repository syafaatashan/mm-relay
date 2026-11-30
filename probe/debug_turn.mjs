import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Vault } from '../src/vault.mjs';
import { Pool } from '../src/pool.mjs';
import { createTurnRunner } from '../src/turn.mjs';
import { readSse } from '../src/cloud.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-dbg-'));
const vault = new Vault({ file: path.join(tmp, 'v.enc'), passphrase: 'pp' });
vault.load();
vault.data.accounts = [
  { id: 'acc_A', email: 'a@x.test', accessToken: 'tokA', refreshToken: 'rA', expiresAtMs: Date.now() + 10*3600000, agentId: 'agent_A', credit: 0, creditAt: Date.now(), status: 'active' },
  { id: 'acc_B', email: 'b@x.test', accessToken: 'tokB', refreshToken: 'rB', expiresAtMs: Date.now() + 10*3600000, agentId: 'agent_B', credit: 500, creditAt: Date.now(), status: 'active' },
];
vault.save();
vault.pinSession('sess_A', 'acc_A');
vault.save();

let n = 0;
const cloud = {
  resolveAgentId: async () => ({ agentId: 'agent_X' }),
  createSession: async () => 'sess_new_' + (++n),
  listMessages: async () => ({ messages: [{ role: 'user', msg_content: 'nama saya Budi' }] }),
  streamMessage: async (sid, content, token) => {
    console.log('streamMessage sid=' + sid + ' token=' + token + ' contentHead=' + JSON.stringify(content.slice(0, 30)));
    const enc = (o) => new TextEncoder().encode('data: ' + JSON.stringify(o) + '\n\n');
    if (token === 'tokA') {
      return { body: (async function* () { yield enc({ type: 6, agent_message_chunk: { msg_content: '50110:insufficient balance (1008)' } }); })() };
    }
    return { body: (async function* () { yield enc({ type: 2, agent_message: { role: 'assistant', msg_content: 'JAWAB OK' } }); })() };
  },
  readSse,
};
const pool = new Pool({ vault, cloud, log: console.log });
pool.rrIndex = 0;
const turn = createTurnRunner({ pool, cloud, vault, log: console.log });
const out = await turn.runTurn('sess_A', 'l lanjut', { title: 'uji' });
console.log('OUT ' + JSON.stringify(out));
fs.rmSync(tmp, { recursive: true, force: true });
