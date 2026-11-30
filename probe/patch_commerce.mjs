import fs from 'node:fs';
const p = process.argv[2];
let t = fs.readFileSync(p, 'utf8');
const a = `    const buf = Buffer.from(await up.arrayBuffer());
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    delete out['set-cookie'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // ---------- halaman & aset ----------`;
const b = `    let buf = Buffer.from(await up.arrayBuffer());
    // Informasi kredit harus menunjuk PAYER, bukan akun utama. Kalau tidak, app
    // menampilkan paywall "Fewer than 1,000 Credits remain" padahal tagihan
    // sebenarnya dibayar akun pool.
    if (/commerce|get_membership_info/.test(path) && up.status === 200) {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        const payer = await this.accountForVisitor(visitorId);
        if (payer) {
          let credit = payer.credit != null ? Number(payer.credit) : 0;
          if (!credit || Date.now() - Number(payer.creditAt || 0) > 60000) {
            try { const c = await this.pool.creditFor(payer); credit = c.remaining; } catch { /* pakai cache */ }
          }
          if (credit > 0) {
            const s = credit.toFixed(3);
            j.total_remains_credit = credit;
            j.opcredit_balance = credit;
            j.op_credit_summary = Object.assign({}, j.op_credit_summary || {}, {
              total_remaining_amount: s, free_remaining_amount: s,
            });
            buf = Buffer.from(JSON.stringify(j), 'utf8');
          }
        }
      } catch (e) { /* biarkan */ }
    }
    const out = buf2Headers(up.headers);
    delete out['content-encoding'];
    delete out['content-length'];
    delete out['set-cookie'];
    res.writeHead(up.status, out);
    res.end(buf);
  }

  // ---------- halaman & aset ----------`;
if (!t.includes(a)) { console.log('ANCHOR TIDAK DITEMUKAN'); process.exit(2); }
t = t.replace(a, b);
fs.writeFileSync(p, t);
console.log('patch ok, baris: ' + t.split(/\r?\n/).length);
