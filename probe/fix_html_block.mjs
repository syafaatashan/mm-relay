import fs from 'node:fs';
const p = process.argv[2];
let t = fs.readFileSync(p, 'utf8');
// ganti blok rewrite HTML yang rusak dengan versi fungsi callback
const start = t.indexOf("      // Buang preload yang tidak pernah dipakai");
if (start < 0) { console.log('BLOK TIDAK DITEMUKAN'); process.exit(2); }
const end = t.indexOf("      html = html.includes('</head>')", start);
if (end < 0) { console.log('AKHIR TIDAK DITEMUKAN'); process.exit(2); }
const baru = [
  "      // Buang preload yang tidak pernah dipakai (pixel marketing, analytics, chunk",
  "      // yang dimuat app sendiri) -> console browser bersih.",
  "      html = html.replace(/<link[^>]*rel=\"preload\"[^>]*>/g, (m) => {",
  "        if (/facebook\\.com|googletagmanager\\.com/.test(m)) return '';",
  "        return m.replace('rel=\"preload\"', 'rel=\"prefetch\"');",
  "      });",
  "",
].join("\n");
t = t.slice(0, start) + baru + t.slice(end);
fs.writeFileSync(p, t);
console.log('blok HTML diperbaiki, baris: ' + t.split(/\r?\n/).length);
