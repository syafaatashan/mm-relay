import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';
const vault = new Vault({ file: process.argv[2] || path.join(process.cwd(),'data','vault.enc'), passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const acc = vault.accounts[0];
const token = acc.accessToken;
const ag = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent', query:{client:'desktop'}, token });
const aid = String((ag.agents||[])[0].name);
const sj = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent/'+encodeURIComponent(aid)+'/session', query:{limit:50}, token });
const sessions = sj.sessions || [];
const empty = sessions.find(s => !String(s.title||'').trim());
const titled = sessions.find(s => String(s.title||'').trim());
console.log('total sesi=' + sessions.length + ' | kosong=' + (empty?empty.session_id:'tidak ada') + ' | bertitle=' + (titled?titled.title:'tidak ada'));
if (titled) {
  try {
    const r = await cloud.call({ method:'PATCH', path:'/minimax-cloud/api/v1/session/'+encodeURIComponent(titled.session_id), body:{ title:'UJI RENAME' }, token });
    console.log('PATCH judul -> ok', JSON.stringify(r).slice(0,120));
    const g = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/session/'+encodeURIComponent(titled.session_id), query:{client:'desktop'}, token });
    console.log('judul sesudah =', JSON.stringify((g.session||{}).title));
    await cloud.call({ method:'PATCH', path:'/minimax-cloud/api/v1/session/'+encodeURIComponent(titled.session_id), body:{ title: titled.title }, token });
    console.log('judul dikembalikan =', titled.title);
  } catch (e) { console.log('PATCH judul GAGAL: ' + String(e.message||e).slice(0,180)); }
}
if (empty) {
  try {
    const r = await cloud.call({ method:'DELETE', path:'/minimax-cloud/api/v1/session/'+encodeURIComponent(empty.session_id), token });
    console.log('DELETE draft -> ok', JSON.stringify(r).slice(0,140));
  } catch (e) { console.log('DELETE draft GAGAL: ' + String(e.message||e).slice(0,180)); }
}
