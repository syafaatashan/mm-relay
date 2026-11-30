import fs from 'node:fs';
const p = process.argv[2];
let t = fs.readFileSync(p, 'utf8');
const a = `  // Peringatan kecil di console (berguna saat debug).
  console.info('[mm-relay] aktif - API dibayar pool akun. Mode:', localStorage.getItem(K.token) ? 'sesi aktif' : 'menunggu sesi');`;
const b = `  // Info relay sengaja TIDAK dicetak ke console agar console browser bersih.
  // (Aktifkan bila perlu: localStorage.setItem('mm_relay_debug', '1'))`;
if (!t.includes(a)) { console.log('inject: pola tidak ketemu'); process.exit(3); }
t = t.replace(a, b);
fs.writeFileSync(p, t);
console.log('inject: log info dihapus');
