import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const f = fs.readdirSync(dir).find(x => x.startsWith('39061'));
const txt = fs.readFileSync(path.join(dir, f), 'utf8');
// ambil definisi service: serviceName:"DesktopService" ... reqSchema
const i = txt.indexOf('serviceName:"DesktopService"');
console.log('--- awal definisi service ---');
console.log(txt.slice(i, i + 1200).replace(/\s+/g, ' '));
// daftar method + path + request schema ringkas
const re = /(\w+):\{serviceName:"DesktopService",methodName:"(\w+)",method:"(\w+)",path:"([^"]+)"/g;
let m; const rows = [];
while ((m = re.exec(txt))) rows.push(m[1] + ' | ' + m[2] + ' | ' + m[3].toUpperCase() + ' | ' + m[4]);
console.log('\n--- method desktop ---');
rows.forEach(r => console.log('  ' + r));
// cari schema request untuk method menarik
for (const want of ['EditSessionMessage','ToolCallResult','RemoteMessage','Fork']) {
  const j = txt.indexOf('methodName:"' + want + '"');
  if (j < 0) continue;
  const seg = txt.slice(j, j + 1600);
  const fields = [...seg.matchAll(/(w+):\{thriftName:"([^"]+)",fieldName:"([^"]+)",requiredness:"([^"]+)"/g)].map(x => x[3] + '(' + x[4] + ')');
  console.log('\n' + want + ' fields: ' + fields.join(', '));
}
