// Uji failover: sesi dipin ke akun tanpa kredit -> harus pindah ke akun lain.
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';
import { Pool, accountId } from '../src/pool.mjs';
import { loginWithPassword, md5, SALT, CLOUD } from '../src/oauth.mjs';

const log = (m) => console.log(m);
const raw = fs.readFileSync(process.env.MM_ENV_FILE, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);

// Cari 1 akun tanpa kredit (jangan diklaim) dan 1 akun dengan kredit (diklaim).
let empty = null, funded = null;
for (let i = 0; i < accs.length && (!empty || !funded); i++) {
  const a = accs[i];
  const lg = await loginWithPassword(a.email, a.password);
  if (!lg.ok) { log('skip (login gagal ' + lg.code + '): ' + a.email.slice(0,3)); continue; }
  const hdr=(b='',tok=lg.accessToken)=>{const ts=String(Math.floor(Date.now()/1000));return{Authorization:'Bearer '+tok,'x-timestamp':ts,'x-signature':md5(ts+SALT+b),Accept:'application/json','User-Agent':'Mozilla/5.0 Chrome/156.0.0.0'};};
  const cr = await fetch(CLOUD+'/minimax-cloud/api/v1/credit/details?client=desktop',{headers:hdr()});
  const cj = await cr.json();
  const credit = (cj.details||[]).reduce((s,x)=>s+Number(x.remaining_amount||0),0);
  log('akun ' + a.email.slice(0,3) + ' credit=' + credit);
  if (credit <= 0 && !empty) { empty = { ...a, lg }; }
  else if (credit > 0 && !funded) { funded = { ...a, lg }; }
  if (empty && funded) break;
}
if (!empty || !funded) { log('GAGAL: butuh 1 akun kosong + 1 akun ber Kredit'); process.exit(2); }

// Bangun vault uji: sesi dibuat oleh akun KOSONG, lalu dipin ke akun kosong.
const vaultFile = path.join(process.cwd(), 'data', 'vault-failover.enc');
const vault = new Vault({ file: vaultFile, passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const pool = new Pool({ vault, cloud, log, lockFile: path.join(process.cwd(), 'data', 'refresh-failover.lock') });

for (const [role, rec] of [['empty', empty], ['funded', funded]]) {
  const id = accountId(rec.email);
  vault.upsertAccount({
    id, email: rec.email, accessToken: rec.lg.accessToken, refreshToken: rec.lg.refreshToken,
    expiresAtMs: rec.lg.expiresAtMs, agentId: '', credit: role === 'funded' ? 400 : 0,
    status: 'active', lastError: '',
  });
}
// Sesi dibuat oleh akun kosong (pemiliknya = akun kosong).
const emptyAcc = pool.byEmail(empty.email);
const agentId = await pool.agentIdFor(emptyAcc);
const sid = await cloud.createSession(agentId, 'failover-test', await pool.tokenFor(emptyAcc));
vault.pinSession(sid, emptyAcc.id);
vault.save();
log('sesi dibuat oleh akun KOSONG: ' + sid + ' -> ' + emptyAcc.id);

// Paksa: akun kosong kehilangan kredit (0) -> failover harus terjadi.
emptyAcc.credit = 0;
emptyAcc.status = 'active';
vault.upsertAccount(emptyAcc);
vault.save();
fs.writeFileSync(path.join(process.cwd(), 'data', 'failover-session.txt'), sid, 'utf8');
log('siap: sesi ' + sid + ' dipin ke akun tanpa kredit');
