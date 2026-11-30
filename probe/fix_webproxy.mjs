import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const repo = 'E:/Minimax Code/Minimax-Cloud/mm-relay';
const file = repo + '/src/webproxy.mjs';
// 1) pulihkan versi panjang dari commit yang BAIK (sebelum penulisan terpotong)
const good = execFileSync('git', ['-C', repo, 'show', '944f94b:src/webproxy.mjs'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
fs.writeFileSync(file, good);
let t = fs.readFileSync(file, 'utf8');
console.log('dipulihkan, baris: ' + t.split(/\r?\n/).length);

// 2) edit 1: kredit yang ditampilkan = kredit PAYER
const a1 = `    // 4) SIAP-SESI & endpoint umum -> akun utama (percakapan milik akun utama).
    const acc = mainAcc || await this.accountForVisitor(visitorId);`;
const b1 = `    // 4) SIAP-SESI & endpoint umum -> akun utama (percakapan milik akun utama).
    //    Kecuali informasi kredit: yang ditampilkan harus kredit PAYER, kalau tidak
    //    app web menampilkan paywall "Fewer than 1,000 Credits remain".
    if (/\\/minimax-cloud\\/api\\/v1\\/(credit|signin)/.test(path)) {
      const payer = await this.accountForVisitor(visitorId);
      if (payer) {
        const tkn = await this.pool.tokenFor(payer);
        return this.pipe(req, res, targetBase, tkn, rawBody, params, path, { 'x-mm-account': payer.id });
      }
    }
    const acc = mainAcc || await this.accountForVisitor(visitorId);`;
if (!t.includes(a1)) { console.log('EDIT1 GAGAL'); process.exit(2); }
t = t.replace(a1, b1);
console.log('edit1 ok');

// 3) edit 2: judul sesi utama dari pesan pengguna
const a2 = `      // Hapus sesi scratch: percakapan TIDAK boleh tersisa di akun pool.`;
const b2 = `      // Beri judul sesi utama dari pesan pengguna. Auto-title vendor tidak jalan
      // karena turn dieksekusi di sesi scratch (akun pool).
      try {
        if (mainAcc) {
          const t2 = String(userText || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
          if (t2) {
            await self.cloud.call({ method: 'PATCH', path: '/minimax-cloud/api/v1/session/' + encodeURIComponent(mainSid), body: { title: t2 }, token: await self.pool.tokenFor(mainAcc) });
          }
        }
      } catch (e) {
        self.log('gagal beri judul sesi utama: ' + String((e && e.message) || e).slice(0, 120));
      }
      // Hapus sesi scratch: percakapan TIDAK boleh tersisa di akun pool.`;
if (!t.includes(a2)) { console.log('EDIT2 GAGAL'); process.exit(2); }
t = t.replace(a2, b2);
console.log('edit2 ok');

fs.writeFileSync(file, t);
console.log('selesai, baris: ' + t.split(/\r?\n/).length);
