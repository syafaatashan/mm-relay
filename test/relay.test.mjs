// test/relay.test.mjs - Uji relay tanpa jaringan: fault injection ke cloud.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Vault } from '../src/vault.mjs';
import { Pool } from '../src/pool.mjs';
import { createTurnRunner, detectCreditError } from '../src/turn.mjs';
import { readSse } from '../src/cloud.mjs';

const log = () => {};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-relay-test-'));
const vault = new Vault({ file: path.join(tmp, 'v.enc'), passphrase: 'test-passphrase' });
vault.load();

let calls = [];
function makeCloud(behaviour) {
  return {
    resolveAgentId: async () => ({ agentId: 'agent_' + behaviour.name, role: 'mavis' }),
    createSession: async (agentId, title) => { calls.push({ op: 'createSession', agentId, title }); return 'sess_' + calls.length; },
    listMessages: async (sid) => { calls.push({ op: 'listMessages', sid }); return { messages: [
      { role: 'user', msg_content: 'nama saya Budi' },
      { role: 'assistant', msg_content: 'Halo Budi' },
    ] }; },
    streamMessage: async (sid, content, token) => {
      calls.push({ op: 'streamMessage', sid, content, token });
      const b = behaviour.next();
      const enc = (o) => new TextEncoder().encode('data: ' + JSON.stringify(o) + '\n\n');
      if (b.kind === 'creditText') {
        return { body: (async function* () { yield enc({ type: 6, agent_message_chunk: { msg_content: '50110:insufficient balance (1008)' } }); })() };
      }
      if (b.kind === 'baseRespCredit') {
        return { body: (async function* () { yield enc({ base_resp: { status_code: 50110, status_msg: 'insufficient balance' } }); })() };
      }
      return { body: (async function* () { yield enc({ type: 2, agent_message: { role: 'assistant', msg_content: 'JAWAB: ' + content.slice(0, 40) } }); })() };
    },
    readSse,
  };
}

function seedPool(cloud) {
  vault.data.accounts = [
    { id: 'acc_A', email: 'a@x.test', accessToken: 'tokA', refreshToken: 'rA', expiresAtMs: Date.now() + 10 * 3600000, agentId: 'agent_A', credit: 0, creditAt: Date.now(), status: 'active' },
    { id: 'acc_B', email: 'b@x.test', accessToken: 'tokB', refreshToken: 'rB', expiresAtMs: Date.now() + 10 * 3600000, agentId: 'agent_B', credit: 500, creditAt: Date.now(), status: 'active' },
  ];
  vault.save();
  const pool = new Pool({ vault, cloud, log });
  pool.rrIndex = 0;
  return pool;
}

// Uji 1: deteksi kredit dari teks
assert.ok(detectCreditError('50110:insufficient balance (1008)'), 'error kredit harus terdeteksi dari teks');
assert.ok(detectCreditError('insufficient balance'), 'error kredit harus terdeteksi');
assert.equal(detectCreditError('JAWAB: hello'), null, 'teks normal bukan error kredit');
console.log('PASS uji1: deteksi error kredit dari teks');

// Uji 2: failover dari akun tanpa kredit
calls = [];
const behaviour2 = { name: 'failover', seq: [{ kind: 'creditText' }], next() { return this.seq.shift() || { kind: 'ok' }; } };
const cloud2 = makeCloud(behaviour2);
const pool2 = seedPool(cloud2);
const turn2 = createTurnRunner({ pool: pool2, cloud: cloud2, vault, log });
// Skenario nyata: sesi dibuat & dipin ke akun yang kreditempty.
vault.pinSession('sess_pinned_A', 'acc_A');
vault.save();
const out2 = await turn2.runTurn('sess_pinned_A', 'sekarang lanjut ya', { title: 'uji' });
assert.equal(out2.migrated, true, 'turn harus terdeteksi migrasi');
assert.equal(out2.accountId, 'acc_B', 'turn harus dilayani akun B');
const sc2 = calls.filter((c) => c.op === 'streamMessage');
assert.equal(sc2.length, 2, 'harus ada 2 streamMessage (gagal lalu sukses)');
assert.ok(/nama saya Budi/.test(sc2[1].content), 'histori harus di-inject ke akun tujuan');
assert.ok(/LANJUTAN PERCAKAPAN/.test(sc2[1].content), 'brief konteks harus dikirim');
console.log('PASS uji2: failover + inject histori ->', out2.accountId);

// Uji 3: session pinning dihormati
calls = [];
const behaviour3 = { name: 'pin', seq: [], next() { return { kind: 'ok' }; } };
const cloud3 = makeCloud(behaviour3);
const pool3 = seedPool(cloud3);
const turn3 = createTurnRunner({ pool: pool3, cloud: cloud3, vault, log });
vault.pinSession('sess_pin_B', 'acc_B');
const out3 = await turn3.runTurn('sess_pin_B', 'halo', { title: 'uji' });
const sc3 = calls.filter((c) => c.op === 'streamMessage');
assert.equal(sc3.length, 1, 'hanya 1 streamMessage');
assert.equal(sc3[0].token, 'tokB', 'sesi harus dilayani akun yang dipin');
assert.equal(out3.migrated, false, 'tidak ada migrasi');
console.log('PASS uji3: session pinning dihormati');

// Uji 4: base_resp credit error memicu failover
calls = [];
const behaviour4 = { name: 'base', seq: [{ kind: 'baseRespCredit' }], next() { return this.seq.shift() || { kind: 'ok' }; } };
const cloud4 = makeCloud(behaviour4);
const pool4 = seedPool(cloud4);
const turn4 = createTurnRunner({ pool: pool4, cloud: cloud4, vault, log });
vault.pinSession('sess_pinned_A', 'acc_A');
vault.save();
const out4 = await turn4.runTurn('sess_pinned_A', 'lagi', { title: 'uji' });
assert.equal(out4.accountId, 'acc_B', 'base_resp credit error harus memicu failover');
console.log('PASS uji4: base_resp credit error -> failover');

// Uji 5: vault terenkripsi + roundtrip
const raw = fs.readFileSync(path.join(tmp, 'v.enc'), 'utf8');
assert.ok(!raw.includes('tokA'), 'token tidak boleh muncul di file vault');
const v2 = new Vault({ file: path.join(tmp, 'v.enc'), passphrase: 'test-passphrase' });
v2.load();
assert.equal(v2.accounts.length, 2, 'vault harus bisa dibuka lagi');
console.log('PASS uji5: vault terenkripsi + roundtrip');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\nALL TESTS PASS');
