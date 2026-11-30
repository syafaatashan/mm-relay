import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
const keys = process.argv.slice(3);
const counts = {};
for (const k of keys) counts[k] = [];
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  for (const k of keys) {
    if (counts[k].length >= 6) continue;
    let i = txt.indexOf(k);
    let hits = 0;
    while (i >= 0 && hits < 2 && counts[k].length < 6) {
      const s = Math.max(0, i - 110);
      counts[k].push(f + ' :: ' + txt.slice(s, i + k.length + 110).replace(/\s+/g, ' '));
      hits++;
      i = txt.indexOf(k, i + k.length);
    }
  }
}
for (const k of keys) {
  console.log('=== ' + k + ' ===');
  for (const c of counts[k]) console.log('  ' + c);
  if (!counts[k].length) console.log('  (tidak ada)');
}
