import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
const found = new Map();
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  const re = /["'`](\/api\/[a-zA-Z0-9\/_:.-]{2,60})["'`]/g;
  let m;
  while ((m = re.exec(txt))) {
    const p = m[1];
    if (!found.has(p)) found.set(p, new Set());
    found.get(p).add(f.slice(0, 18));
  }
}
console.log('--- path BFF /api/* ---');
for (const [p, fs2] of [...found.entries()].sort()) console.log(p + '   [' + [...fs2].join(',') + ']');
console.log('--- path commerce/credit ---');
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  const re2 = /["'`]([^"'`]{0,80}(credit|membership|remains)[^"'`]{0,60})["'`]/gi;
  let m2; let n = 0;
  while ((m2 = re2.exec(txt)) && n < 8) { console.log('  ' + m2[1].slice(0, 90)); n++; }
}
