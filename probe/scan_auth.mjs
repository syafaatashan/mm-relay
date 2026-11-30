import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const f = fs.readdirSync(dir).find((x) => x.startsWith('39061'));
const txt = fs.readFileSync(path.join(dir, f), 'utf8');
const i = txt.indexOf('65776:function');
const chunk = txt.slice(i, i + 4200).replace(/\s+/g, ' ');
console.log(chunk);
