import fs from 'node:fs';
const p = process.argv[2];
let t = fs.readFileSync(p, 'utf8');
const block = "\r\n// Riwayat identitas utama: cari akun pool yang memegang percakapan lama,\r\n// lalu daftarkan supaya sidebar menampilkan SEMUA riwayat (digabung).\r\nsetTimeout(() => {\r\n  webProxy.ensureIdentityHistory(MAIN ? 'main:' + String(MAIN.email).toLowerCase() : '').catch((e) => {\r\n    log('bootstrap riwayat gagal: ' + String((e && e.message) || e).slice(0, 140));\r\n  });\r\n}, 4000);";
if (!t.includes(block)) { console.log('BLOCK TIDAK DITEMUKAN'); process.exit(2); }
t = t.replace(block, '');
fs.writeFileSync(p, t);
console.log('blok dihapus, sisa baris: ' + t.split(/\r?\n/).length);
