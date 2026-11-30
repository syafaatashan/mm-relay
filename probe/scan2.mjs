import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
const keys = process.argv.slice(3);
for (const k of keys) {
  console.log('=== ' + k + ' ===');
  let shown = 0;
  for (const f of files) {
    if (shown >= 4) break;
    const txt = fs.readFileSync(path.join(dir, f), 'utf8');
    let i = txt.indexOf(k);
    while (i >= 0 && shown < 4) {
      const s = Math.max(0, i - 260);
      console.log('  [' + f + '] ' + txt.slice(s, i + k.length + 260).replace(/\s+/g, ' '));
      shown++;
      i = txt.indexOf(k, i + k.length);
    }
  }
  if (!shown) console.log('  (tidak ada)');
}
