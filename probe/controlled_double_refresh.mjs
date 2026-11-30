// Uji terkontrol: apakah refresh token MATI milik router membunuhnya token family
// BARU yang dipakai relay? Kalau iya, refreshToken wajib dibuang dari DB router.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'node:sqlite';
import { loginWithPassword, refreshAccessToken } from '../src/oauth.mjs';

const envFile = process.env.MM_ENV_FILE;
const raw = fs.readFileSync(envFile, 'utf8');
const accs = raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.indexOf('|');return i>0?{email:s.slice(0,i).trim(),password:s.slice(i+1).trim()}:null;}).filter(Boolean);
const target = accs[1];
console.log('target email=' + target.email.slice(0,3) + '***');

// 1) Login relay -> token family BARU
const lg = await loginWithPassword(target.email, target.password);
if (!lg.ok) { console.log('login gagal', lg.code); process.exit(1); }
console.log('STEP1 relay login OK, dapat refreshToken family baru');

// 2) Ambil refreshToken MATI milik router untuk email yang sama
const db = path.join(process.env.APPDATA, '9router', 'db', 'data.sqlite');
const con = new sqlite3.DatabaseSync(db, { readOnly: true });
const rows = con.prepare("select data from providerConnections where provider='minimax-code-global'").all();
let routerRt = null;
for (const r of rows) {
  try { const j = JSON.parse(r.data); if (String(j.email||'').toLowerCase() === target.email.toLowerCase() && j.refreshToken) { routerRt = j.refreshToken; break; } } catch {}
}
if (!routerRt) {
  const rows2 = con.prepare("select data from providerConnections where provider='minimax-code-global'").all();
  for (const r of rows2) { try { const j = JSON.parse(r.data); if (j.refreshToken) { routerRt = j.refreshToken; break; } } catch {} }
}
con.close();
console.log('STEP2 refreshToken router diambil (len=' + (routerRt ? routerRt.length : 0) + ')');

// 3) Pakai refresh token router itu (seperti yang akan dilakukan router)
let routerResult = '';
try { const c = await refreshAccessToken(routerRt); routerResult = 'OK (token baru)'; }
catch (e) { routerResult = 'GAGAL: ' + e.kind; }
console.log('STEP3 router refresh -> ' + routerResult);

// 4) Uji token family relay MASIH HIDUP?
let relayAlive = false, relayErr = '';
try { const c = await refreshAccessToken(lg.refreshToken); relayAlive = true; console.log('STEP4 relay refresh token MASIH HIDUP -> OK'); }
catch (e) { relayErr = e.kind; console.log('STEP4 relay refresh token MATI -> ' + e.kind); }
console.log('HASIL: router_refresh=' + routerResult + ' | relay_family_alive=' + relayAlive + ' ' + relayErr);
