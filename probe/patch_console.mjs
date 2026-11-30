import fs from 'node:fs';
const p = process.argv[2];
let t = fs.readFileSync(p, 'utf8');
let n = 0;

// 1) pipe(): dukung on404 (sesi basi -> 200 dengan daftar kosong, bukan 404)
const a1 = `  async pipe(req, res, url, token, rawBody, params, upstreamPath, extraHeaders, onFrame) {`;
const b1 = `  async pipe(req, res, url, token, rawBody, params, upstreamPath, extraHeaders, onFrame, on404) {`;
if (!t.includes(a1)) { console.log('EDIT pipe-sign GAGAL'); process.exit(2); }
t = t.replace(a1, b1); n++;

const a2 = `    const up = await this.fetchUpstream(full, { method: req.method, headers, body: rawBody || undefined });
    const ctype = up.headers.get('content-type') || '';`;
const b2 = `    const up = await this.fetchUpstream(full, { method: req.method, headers, body: rawBody || undefined });
    // 404 untuk sesi yang sudah tidak ada (mis. sesi lama yang sudah dimigrasi):
    // balas 200 dengan daftar kosong supaya app berhenti mencoba, bukan spam 404.
    if (up.status === 404 && on404) { return on404(); }
    const ctype = up.headers.get('content-type') || '';`;
if (!t.includes(a2)) { console.log('EDIT pipe-404 GAGAL'); process.exit(2); }
t = t.replace(a2, b2); n++;

const a3 = `      const token = await this.pool.tokenFor(acc);
      return this.pipe(req, res, APP, token, '', params, path, { 'x-mm-account': acc.id });
    }`;
const b3 = `      const token = await this.pool.tokenFor(acc);
      return this.pipe(req, res, APP, token, '', params, path, { 'x-mm-account': acc.id }, null, () => {
        const empty = { messages: [], base_resp: { status_code: 0, status_msg: 'success' } };
        const s = JSON.stringify(empty);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
        res.end(s);
      });
    }`;
if (!t.includes(a3)) { console.log('EDIT read-404 GAGAL'); process.exit(2); }
t = t.replace(a3, b3); n++;

// 2) HTML: buang preload tak berguna + tambah meta mobile-web-app-capable
const a4 = `      const inject = '<script src="/__mm/inject.js" data-mm-relay="1"></script>';
      html = html.includes('</head>') ? html.replace('</head>', inject + '</head>') : inject + html;`;
const b4 = `      const inject = '<script src="/__mm/inject.js" data-mm-relay="1"></script>'
        + '<meta name="mobile-web-app-capable" content="yes"/>';
      // Buang preload yang tidak pernah dipakai (pixel marketing, analytics, chunk
      // yang dimuat app sendiri) -> console bersih.
      html = html
        .replace(/<link[^>]*rel="preload"[^>]*href="https:\/\/www\.facebook\.com\/[^"]*"[^>]*>/g, '')
        .replace(/<link[^>]*rel="preload"[^>]*href="https:\/\/www\.googletagmanager\.com\/[^"]*"[^>]*>/g, '')
        .replace(/<link rel="preload"([^>]*)>/g, '<link rel="prefetch"\\$1>');
      html = html.includes('</head>') ? html.replace('</head>', inject + '</head>') : inject + html;`;
if (!t.includes(a4)) { console.log('EDIT html GAGAL'); process.exit(2); }
t = t.replace(a4, b4); n++;

fs.writeFileSync(p, t);
console.log('webproxy: ' + n + ' edit diterapkan, baris: ' + t.split(/\r?\n/).length);
