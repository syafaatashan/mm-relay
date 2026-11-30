// Bentuk respons session tree dari vendor (untuk digabung).
import fs from 'node:fs';
import path from 'node:path';
import { Vault, resolvePassphrase } from '../src/vault.mjs';
import { MiniMaxCloud } from '../src/cloud.mjs';
const vault = new Vault({ file: process.argv[2], passphrase: resolvePassphrase() });
vault.load();
const cloud = new MiniMaxCloud({});
const acc = vault.accounts.find(a => a.accessToken && a.status !== 'dead');
const token = acc.accessToken;
const ag = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent', query:{client:'desktop'}, token });
const aid = String((ag.agents||[])[0].name);
const tj = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/sidebar/session/tree', query:{client:'desktop'}, token });
console.log('tree keys =', Object.keys(tj||{}).join(','));
console.log('tree sample =', JSON.stringify(tj).slice(0, 700));
const sj = await cloud.call({ method:'GET', path:'/minimax-cloud/api/v1/agent/'+aid+'/session', query:{limit:5}, token });
console.log('\nlist keys =', Object.keys(sj||{}).join(','), '| sample =', JSON.stringify(sj).slice(0,400));
