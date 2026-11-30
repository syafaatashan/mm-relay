# mm-relay

Relay sendiri untuk **MiniMax Code Cloud** (`https://agent.minimax.io/`) dengan pendekatan
**OAuth token + embedded credentials**. **Tidak memakai 9Router sama sekali.**

Relay ini menggantikan 9router: pool akun, refresher, signing, dan failover semuanya milik relay.

## Status terukur (30-Nov-2026, laptop)

| Uji | Hasil |
|---|---|
| Login OAuth device-flow dari `email\|password` | **199/200 akun** (1 akun memang belum set password) |
| Kecepatan login | ~1,3 detik/akun (6 worker paralel) |
| Check-in harian | **37/41 diklaim**, 400 kredit/akun, 0 gagal |
| Kredit riil pool (240 akun) | **1.740.984 kredit**, median 7.377, maks 10.993 |
| Chat via relay (OpenAI-like) | 2,9 detik, jawaban benar |
| Chat via domain publik | 3,7 detik, `answer=PUBLIK` |
| Proxy native (SSE agent) | 200 `text/event-stream`, jawaban benar |
| Rotasi kredit native | 4 sesi -> **4 akun berbeda** |
| Test otomatis | **5/5 PASS** |
| Tunnel | `https://relay.ashan.my.id` (health 200, tanpa key 401) |

## Arsitektur

```
caller (MCode CLI / bot / tool)
   |  Authorization: Bearer <MM_RELAY_KEY>
   v
mm-relay  (Node 24, zero-dependency)
   |  1) pilih akun pool yang punya kredit
   |  2) PIN sessionId -> akun  (wajib; error vendor 1406010061)
   |  3) sign + forward ke agent.minimax.io
   |  4) kalau kredit habis -> failover: sesi baru + inject histori
   v
agent.minimax.io
```

- **Pool akun** dari file `email | password`. Tiap akun di-login lewat OAuth device-flow
  (PKCE, `client_id=mcode-public`) -> access token + refresh token.
- **Embedded credentials**: kredensial OAuth disimpan di vault terenkripsi
  (scrypt + aes-256-gcm), bukan di router pihak ketiga.
- **Satu refresher saja**: refresh token MiniMax *single use*. Dua pihak yang me-refresh
  akun yang sama = seluruh token family akun itu dibunuh (`invalid_grant`).
  Relay memakai file lock (PID) supaya hanya satu proses yang me-refresh.

## Dua mode pakai

### 1. Mode OpenAI-like (tool apa pun)

```bash
curl https://relay.ashan.my.id/v1/chat/completions \
  -H "Authorization: Bearer $MM_RELAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"halo"}]}'
```

Kontinuitas percakapan: kirim `session_id` dari balasan sebelumnya.
Sesi baru otomatis dibuat & dipin ke akun pool tertentu.

### 2. Mode proxy native (MCode CLI)

```bash
export MCODE_API_BASE_URL=https://relay.ashan.my.id
export MCODE_API_KEY="$MM_RELAY_KEY"
mcode
```

Relay meneruskan path `/minimax-cloud/api/v1/*` apa adanya (SSE mentah, streaming).
Header `Authorization` milik caller diabaikan; relay memakai token akun pool.

> `MCODE_API_BASE_URL` **tidak bisa** dipakai saat `MCODE_AUTH_PROVIDER=shared-broker`
> (mode yang dipakai Desktop app). Pakai CLI standalone atau set
> `MCODE_AUTH_PROVIDER=standalone-file`.


## Web UI (browser)

Buka **https://relay.ashan.my.id/** di browser -> masuk dengan kunci relay
(`MM_RELAY_KEY`, tersimpan di `data/relay-key.txt`) -> langsung ngobrol.

Fitur:
- Chat dengan **streaming SSE asli** dari agent MiniMax Code Cloud (bukan polling).
- Blok **"Proses berpikir"** yang bisa dibuka-tutup (isi `thinking_content`).
- Riwayat percakapan tersimpan di browser (localStorage) + judul otomatis dari pesan pertama.
- Panel **Pool Akun**: jumlah akun, kredit, akun aktif/mati, status koneksi.
- Badge akun di header: menunjukkan **akun mana** yang melayani sesi itu.
- Tombol stop saat sedang mengalir; Enter kirim, Shift+Enter baris baru.
- Render markdown ringan: kode, bold, italic, list, heading.

Semua panggilan dari UI memakai API relay sendiri (mode proxy native), sehingga
browser **tidak pernah** melihat token akun. Sesi di-pin ke satu akun; sesi baru
memakai akun lain yang punya kredit (rotasi otomatis).

> Kunci relay bisa berulti: isi `data/relay-keys.txt` (satu per baris) untuk
> caller tambahan atau rotasi kunci. `MM_RELAY_KEYS_FILE` menunjuk file itu.


## Deploy 24/7 (Northflank) - AKTIF

Relay produksi berjalan di **Northflank project `gibran-ai`**, service `mm-relay`
(combined service, build Docker, 1 instance). Domain tetap: **https://relay.ashan.my.id/**

```
browser -> https://relay.ashan.my.id/
           |  CNAME -> 467fc4c3-d990-402c-974f-91be1866a2b3.cfargotunnel.com
           v
  Cloudflare tunnel "mm-relay"  <- cloudflared DI DALAM container Northflank
           v
  container mm-relay (node src/server.mjs + cloudflared)
           |  boot: tarik vault+creds dari repo privat mm-relay-state (git+SSH deploy key)
           |  refresh: SATU refresher (cloud); laptop tidak boleh refresh
           v
  agent.minimax.io   <- API cloud dibayar pool akun
```

| Komponen | Nilai |
|---|---|
| Northflank service | `gibran-ai/mm-relay` (build nf-compute-400-16, deploy nf-compute-20) |
| URL internal Northflank | `http://http--mm-relay--t2lhy99dxnfp.code.run` |
| Tunnel | `mm-relay` id `467fc4c3-d990-402c-974f-91be1866a2b3` (ingress `relay.ashan.my.id -> 127.0.0.1:8787`) |
| Repo kode | `syafaatashan/mm-relay` (**publik** - tidak ada rahasia di dalamnya) |
| Repo state | `syafaatashan/mm-relay-state` (**privat**, isi terenkripsi scrypt+aes-256-gcm) |
| Akses state | deploy key SSH (hanya repo state), bukan token GitHub di cloud |
| Secret | env service: passphrase vault, CF_TUNNEL_TOKEN, MM_STATE_SSH_KEY, MM_IMPORT_KEY |

### State & satu refresher

- Boot: container menarik `vault.enc` + `creds.enc` dari repo privat lewat git+SSH.
- Rotasi: setelah refresh token, cloud **mendorong** vault baru ke repo state.
- **Hanya cloud yang me-refresh.** Laptop memakai `MM_REFRESH=0` + `MM_STATE_PUSH=0`.
  Dua refresher pada akun yang sama = seluruh token family dibunuh (`invalid_grant`).

### Fallback lokal (tanpa refresh)

```bash
set MM_REFRESH=0 && set MM_STATE_PUSH=0
node src/server.mjs
```

### Bikin ulang secret / deploy ulang

```bash
python scripts/nf_create_relay.py       # buat service
python scripts/nf_set_env.py             # env + secret
python scripts/nf_build_relay.py         # build + tunggu deploy
python scripts/push_state.mjs <dir>      # dorong state terenkripsi ke repo state
```

## Temuan penting: host streaming MiniMax

| Host | Endpoint SSE | Frame pertama | conclusively |
|---|---|---|---|
| `agent.minimax.io` | `POST /minimax-cloud/api/v1/session/:id/message` | **16.713 ms** (semua menumpuk di akhir) | buffered |
| `agent-stream.minimax.io` | idem | **644 ms** (mengalir) | streaming asli |
| `agent.minimax.io` | `GET /minimax-cloud/api/v1/events` | tidak merespons | Cloudflare 524 |
| `agent-stream.minimax.io` | idem | 430 ms | streaming asli |

Jadi relay **wajib** meneruskan SSE ke `agent-stream.minimax.io`.
Kalau tidak, jawaban tetap benar tapi seluruh teks muncul sekaligus di akhir turn.

## Bug lain yang ketemu saat pengujian

1. **Cookie upstream menimpa cookie relay.** Respons vendor membawa
   `Set-Cookie: bm_sz=...; Domain=.minimax.io`. Kalau diteruskan, ia menimpa
   cookie `mm_visitor` milik relay, sehingga tiap request jatuh ke akun pool
   berbeda -> `session ownership denied`. Fix: buang `set-cookie` upstream.
2. **Pin pengunjung harus durable.** Kalau hanya di memori, restart container
   membuat browser dapat daftar agent dari akun A lalu create session di akun B.
   Fix: peta `visitors` + `agents` disimpan di vault (terenkripsi).
3. **Mapping agent -> akun.** `POST /agent/{agentId}/session` harus memakai
   akun pemilik agentId tersebut.

## Model akun: utama = identitas, pool = payer

```
akun utama (user yang menentukannya sendiri)
  -> identitas: login app, localStorage._token, user_detail_agent
  -> kredit BEKU: tidak diklaim check-in, tidak di-refresh, tidak jadi payer

akun lain (pool)
  -> payer: create session, kirim pesan, komputasi
  -> check-in harian 400 kredit/akun, refresh proaktif ambang 2 jam
```

### Menentukan akun utama (user yang menentukan)

| Sumber | Env | Contoh | Catatan |
|---|---|---|---|
| 1 | `MM_MAIN_EMAIL` + `MM_MAIN_PASSWORD` | akun di luar file kredensial | dipakai kalau keduanya diisi |
| 2 | `MM_MAIN_EMAIL` saja | password diambil dari file kredensial | gagal kalau emailnya tidak ada di file |
| 3 | `MM_MAIN_CRED_LINE=N` | baris ke-N file kredensial | **bisa menunjuk akun di luar pool** |
| 4 | (default) | baris pertama file kredensial | perilaku lama |

File kredensial di container = **1901 baris**, pool = **240 baris pertama**.
Jadi `MM_MAIN_CRED_LINE=241` memakai akun yang sama sekali tidak dipakai sebagai payer.

```bash
# lihat kandidat (baris > 240 = di luar pool)
python scripts/set_main_account.py --line 241 --apply   # ganti akun utama
python scripts/nf_build_relay.py                       # deploy ulang (wajib)
```

### Pagar agar kredit akun utama tidak pernah turun

| Aturan | Implementasi |
|---|---|
| Akun utama tak jadi payer | `Pool.excluded` -> skip di `pickAccount`, `claimAll`, `refreshAll`, `primary`, `claimDaily` |
| Akun lama tetap beku | `MM_EXCLUDE_EMAILS` -> akun lama dikeluarkan dari pool payer (tidak jadi payer, check-in, refresh) |
| Turn API tak pakai akun utama | `turn.accountForSession` -> pin ke akun utama langsung diabaikan |
| Operasi yang menjalankan model dialihkan ke payer | `webproxy` -> POST `/cron`, `…/message` |
| Tulisan pakai akun utama dicatat | `webproxy` -> log `PERHATIAN: operasi tulis memakai akun utama` |
| Ganti akun utama otomatis di browser | `inject.js` -> validasi token tiap muat halaman; token relay = acuan |
| Pantau kredit akun utama | `GET /health` -> `main.credit` (segera disegarkan) |

### Konfigurasi aktif (cloud)

| Env | Nilai | Arti |
|---|---|---|
| `MM_MAIN_CRED_LINE` | `241` | akun utama = baris 241 file kredensial (di luar 240 pool payer) |
| `MM_EXCLUDE_EMAILS` | email akun utama lama | akun lama beku: 100 percakapan lama utuh, tak pernah jadi payer |
| `MM_CRED_FILE` | `/data/creds.txt` | 1901 akun tersedia; 240 pertama = pool payer |

```bash
node scripts/credit_report.mjs /data/vault.enc main   # rincian kuota akun utama
node scripts/main_sessions.mjs /data/vault.enc         # sesi vendor yang dibuat di luar relay
```

| Aturan | Implementasi |
|---|---|
| Akun utama tak pernah dibiayai | `Pool.excluded` -> skip di `pickAccount`, `claimAll`, `refreshAll`, `primary`, `claimDaily` |
| Bukti | check-in cloud = **239** (bukan 240); kredit akun utama 395,55 -> 395,55 (0,000 berubah) |
| Identitas stabil lintas browser | kunci pengunjung = `main:<email>` (bukan cookie acak) |
| Riwayat lengkap | respons sesi digabung dari semua akun yang dipakai identitas itu |
| Judul sesi | judul mengikuti pesan pengguna; draft kosong dihapus (`scripts/clean_drafts.mjs`) |

## Temuan dari uji menyeluruh (project game Ular Tangga)

Uji: buat project -> agent bikin game ular tangga -> main -> reload. Empat bug ditemukan:

| Gejala | Akar | Perbaikan |
|---|---|---|
| Tile file agent: "Failed to load" | Berkas milik akun POOL, app mengunduh dengan token akun utama (`drive node not found` 1406010111) | `webproxy.pipeDrive`: coba token payer sebagai cadangan |
| Percakapan kosong setelah reload | Transkrip hilang: `state-sync.pull()` menimpa vault lokal dengan versi repo yang lebih lama | Pull tidak menimpa vault lokal yang lebih baru + push otomatis ke repo tiap vault berubah |
| Metadata file/attachment hilang | Transkrip hanya menyimpan teks, field file dibuang | Simpan pesan LENGKAP dari sesi scratch sebelum dihapus |
| Chrome: "Duplicate form field id" | Patcher memberi id sama untuk input dengan `data-testid` sama | Id unik per elemen |

Bukti akhir: 27 pesan tersimpan lengkap, tile artefak termuat setelah reload, pool payer 0 sesi,
kredit akun utama tetap 10.657,06 sepanjang dua长时间 agent run (komputasi dibayar pool).

## Host streaming MiniMax (penting)

| Host | Endpoint SSE | Frame pertama |
|---|---|---|
| `agent.minimax.io` | `POST …/session/:id/message` | **16,7 dtk** (buffer, semua di akhir) |
| `agent-stream.minimax.io` | idem | **644 ms** (mengalir) |
| `agent.minimax.io` | `GET …/events` | tidak merespons (Cloudflare 524) |
| `agent-stream.minimax.io` | idem | 430 ms |

Relay meneruskan SSE ke `agent-stream.minimax.io` (lihat `STREAM_BASE` di `src/cloud.mjs`).
## Model final (terverifikasi 30-Nov-2026)

```
AKUN UTAMA (identitas + pemilik percakapan)
  - login app, localStorage._token, ringkasan sidebar
  - SEMUA sesi percakapan dibuat di sini -> terlihat penuh di agent.minimax.io
  - kredit BEKU: 395,55 -> 395,55 (0,000 berubah), check-in 239 (bukan 240)

239 AKUN POOL (payer)
  - turn (inference) dieksekusi di sini -> kredit dibayar akun lain
  - 0 sesi: sesi scratch DIHAPUS setelah turn, transkrip disimpan di vault relay
```

| Bukti audit (`scripts/audit_sessions.mjs`) | Nilai |
|---|---|
| Sesi di akun utama | **100** (semua bertitle) |
| Sesi di akun pool | **0** |
| Kredit akun utama | **395,55** (tidak berubah) |
| Check-in harian | **239** akun (main dikecualikan) |
| Paywall 'Fewer than 1,000 Credits' | hilang (kredit dibaca dari payer) |

### Alur satu turn

1. App POST /agent/{id}/session -> relay buat sesi di **akun utama**.
2. App POST /session/{id}/message -> relay bikin sesi scratch di **akun pool**,
   suntik konteks dari percakapan utama, stream jawabannya ke browser,
   simpan transkrip ke vault (terenkripsi), beri judul sesi utama,
   lalu **hapus sesi scratch** dari akun pool.
3. App GET /session/{id}/message -> relay sajikan transkrip dari vault.
## Endpoint

| Method | Path | Fungsi |
|---|---|---|
| GET | `/health` | status relay + ringkasan pool (tanpa auth) |
| GET | `/v1/models` | daftar model |
| POST | `/v1/chat/completions` | chat (OpenAI-like); `stream:true` + `session_id` |
| GET | `/v1/sessions` | daftar sesi yang dipin ke akun mana |
| DELETE | `/v1/sessions/:id` | lepas pin sesi |
| POST | `/ops/login` | isi pool dari file `email|password` |
| POST | `/ops/checkin` | klaim check-in harian |
| POST | `/ops/refresh` | refresh proaktif (hanya pemilik lock) |
| GET | `/ops/pool` | detail pool (email disamarkan, token tidak pernah keluar) |
| ANY | `/minimax-cloud/api/v1/*` | proxy native ke agent.minimax.io |

## Env

| Variabel | Default | Keterangan |
|---|---|---|
| `MM_RELAY_KEY` | (kosong = tanpa auth) | kunci bearer untuk caller |
| `MM_VAULT_FILE` | `./data/vault.enc` | lokasi vault terenkripsi |
| `MM_VAULT_PASSPHRASE` / `MM_VAULT_PASSPHRASE_FILE` | - | passphrase vault |
| `MM_REFRESH_LOCK` | `./data/refresh.lock` | mutex refresher (PID) |
| `MM_CRED_FILE` | - | file `email\|password` untuk seeding |
| `MM_CLOUD_BASE` | `https://agent.minimax.io` | base API cloud |
| `MINIMAX_TIMEZONE` | `Asia/Makassar` | timezone_id check-in |
| `MM_IDLE_MS` | `900000` | timeout SSE |
| `MM_REFRESH_EVERY_MS` | `10800000` | interval refresh proaktif (3 jam) |
| `MM_CHECKIN_EVERY_MS` | `1800000` | interval cek check-in (30 mnt) |

## Perintah

```bash
# isi pool (login device-flow dari email+password)
node scripts/seed.mjs --vault data/vault.enc --cred /path/akun.txt --limit 200 --workers 6 --mode login

# klaim check-in harian
node scripts/seed.mjs --vault data/vault.enc --mode checkin

# cek kredit tiap akun
node scripts/seed.mjs --vault data/vault.enc --mode credit --workers 8

# jalankan relay
node src/server.mjs

# test (tanpa jaringan, fault injection)
node test/relay.test.mjs
```

## Operasional di laptop ini

- Task Scheduler **`MM-Relay`** (logon + tiap 3 menit, self-heal): menjalankan
  `start-relay.cmd` -> `src/server.mjs`. Script menolak start kedua (port 8787 dipakai).
- Tunnel: `mcode-native` (Cloudflare) dengan ingress
  `relay.ashan.my.id -> http://127.0.0.1:8787`. Tunnel dijalankan oleh
  `Gibran-Bot-Chrome-Bridge` (logon + tiap 5 menit).
- Vault: `data/vault.enc` (scrypt + aes-256-gcm), passphrase di
  `E:\Deeseek-Harness\keys\seed_pass.txt`.
- Auto-seed: kalau pool kosong (vault hilang / container baru), relay login ulang
  sendiri dari `MM_CRED_FILE`.

## Aturan yang tidak boleh dilanggar

1. Refresh token = single use. **Hanya satu proses** boleh memakainya.
2. Sesi cloud terikat akun pembuatnya (error `1406010061`). Sesi yang dipin
   tidak boleh dijawab pakai token akun lain. Failover = sesi baru + inject histori.
3. Refresh proaktif ambang **2 jam**, jangan rotasi paksa token expired.
4. Jangan pernah mencetak access/refresh token atau password (maks 12 karakter).
5. 9Router **tidak boleh** dipakai untuk me-refresh akun pool relay. Uji terkontrol
   (30-Nov-2026) membuktikan refresh token mati milik router tidak mematikan family
   baru relay, tapi aturan ini tetap dijaga.

## Berkas

| Berkas | Isi |
|---|---|
| `src/oauth.mjs` | OAuth device-flow (login) + refresh grant, pure Node |
| `src/vault.mjs` | vault terenkripsi (scrypt+aes-256-gcm), atomic write + merge |
| `src/pool.mjs` | pool akun: login, token, refresh lock, check-in, pemilihan akun |
| `src/cloud.mjs` | klien API MiniMax Cloud (signing + SSE) |
| `src/turn.mjs` | logika turn: pin sesi, failover, inject histori |
| `src/proxy.mjs` | mode proxy native (rotasi akun + rewrite agentId) |
| `src/server.mjs` | HTTP server + scheduler + auto-seed |
| `scripts/seed.mjs` | CLI admin: login / checkin / credit / status |
| `test/relay.test.mjs` | 5 uji otomatis (fault injection, tanpa jaringan) |
