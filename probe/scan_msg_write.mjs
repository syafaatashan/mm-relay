import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
const f = fs.readdirSync(dir).find(x => x.startsWith('39061'));
const txt = fs.readFileSync(path.join(dir, f), 'utf8');
for (const want of ['RemoteMessage','ToolCallResult','EditSessionMessage','SendMessage']) {
  const j = txt.indexOf('methodName:"' + want + '"');
  if (j < 0) { console.log(want + ': tidak ada'); continue; }
  const seg = txt.slice(j, j + 2200);
  const pathM = seg.match(/path:"([^"]+)"/);
  const methM = seg.match(/method:"(\w+)"/);
  const fields = [...seg.matchAll(/fieldName:"([^"]+)",wireName:"([^"]+)",jsonName:"([^"]+)",requiredness:"([^"]+)"/g)].map(x => x[3] + ':' + x[4]);
  console.log('\n### ' + want + '  ' + (methM ? methM[1] : '?') + ' ' + (pathM ? pathM[1] : '?'));
  console.log('   fields: ' + fields.join(' | ').slice(0, 700));
}
console.log('\n--- cari endpoint tulis pesan tanpa turn ---');
for (const pat of ['message/append','messages/append','insert_message','appendMessage','/local','syncMessage','clientMessage']) {
  const k = txt.indexOf(pat);
  console.log(pat + ' -> ' + (k >= 0 ? 'ADA @' + k : 'tidak ada'));
}
