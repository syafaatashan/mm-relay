import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
const found = new Map();
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  // path template "/session/:id/xxx" atau "/session/:id"
  const re = /["'`](\/?(?:minimax-desktop|minimax-cloud)\/api\/v\d\/session\/[:][a-z]+\/[a-z0-9_-]+)["'`]/g;
  let m;
  while ((m = re.exec(txt))) {
    const p = m[1];
    if (!found.has(p)) found.set(p, new Set());
    found.get(p).add(f.slice(0, 16));
  }
  // juga path relatif ke session
  const re2 = /["'`](\/session\/[:][a-z]+\/[a-z0-9_-]+)["'`]/g;
  while ((m = re2.exec(txt))) {
    const p = m[1];
    if (!found.has(p)) found.set(p, new Set());
    found.get(p).add(f.slice(0, 16));
  }
}
console.log('--- endpoint sesi yang ditemukan ---');
for (const [p, fs2] of [...found.entries()].sort()) console.log('  ' + p + '   [' + [...fs2].join(',') + ']');
