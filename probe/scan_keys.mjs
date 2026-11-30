import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const f = fs.readdirSync(dir).find((x) => x.startsWith('27083'));
const txt = fs.readFileSync(path.join(dir, f), 'utf8');
// cari blok konstanta storage
const i = txt.indexOf('"ANONYMOUS_REAL_USER_ID"');
const window = txt.slice(Math.max(0, i - 700), i + 1200).replace(/\s+/g, ' ');
console.log('--- konstanta sekitar ---');
console.log(window);
// cari export mapping yang memuat Xw / FH / rM / OH / vQ / w8
for (const name of ['Xw', 'FH', 'rM', 'OH', 'vQ', 'w8']) {
  const re = new RegExp(name + '\\s*:\\s*\\(\\)\\s*=>\\s*([A-Za-z_$][\\w$]*)');
  const m = txt.match(re);
  console.log(name + ' => ' + (m ? m[1] : '?'));
}
// cari daftar export module itu
const j = txt.indexOf('Xw:');
console.log('--- export map ---');
console.log(txt.slice(Math.max(0, j - 700), j + 700).replace(/\s+/g, ' '));
