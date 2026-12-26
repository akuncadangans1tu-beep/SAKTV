# SAKTV — Playlist IPTV Indonesia

SAKTV menggabungkan tautan channel Indonesia dari dua playlist upstream dan beberapa sumber pilihan, termasuk kandidat komunitas Dens.TV, menyaring entri DASH/DRM yang tidak cocok untuk playlist umum, menghapus URL duplikat, dan menghasilkan katalog web serta satu file M3U yang bisa dimasukkan ke aplikasi IPTV.

> Proyek ini hanya mengolah metadata dan URL playlist. SAKTV tidak meng-host, mem-proxy, atau mengunduh siaran video. Ketersediaan dan hak atas setiap stream tetap menjadi tanggung jawab sumber/pemiliknya. Status free-to-air tidak otomatis memberi izin redistribusi; gunakan hanya tautan yang boleh Anda akses di wilayah Anda.

## Sumber data

| Sumber | Playlist yang dipakai | Pemrosesan |
| --- | --- | --- |
| [dhasap/dhanytv](https://github.com/dhasap/dhanytv) | `dhanytv-ott.m3u` | Mengambil channel ber-ID Indonesia atau kategori lokal yang dikenali. |
| [iptv-org/iptv](https://github.com/iptv-org/iptv) | `streams/id.m3u` | Mengambil daftar negara Indonesia. |
| Dens.TV + komunitas | `sources/dens-tv.m3u` | Snapshot berisi 22 kandidat Local dan 15 International dari grup [playlist komunitas m3ulink](https://github.com/m3ulink/m3u/blob/main/denstv.m3u), ditambah 5 URL alternatif Local yang sudah ada di katalog DhanyTV/iptv-org dan lolos satu pemeriksaan sesaat. Grup Premium dan URL DW TV bertoken dikecualikan. Ini bukan feed resmi Dens.TV; status gratis dan hak redistribusi tidak dibuktikan oleh playlist komunitas. |
| [TVRI Official](https://tvri.go.id/saluran) | `sources/tvri-official.m3u` | Menggunakan HLS resmi TVRI Sport; menggantikan URL TVRI Sport lama yang timeout. |
| [Angel TV](https://www.angeltv.org/livestream/indonesia) | `sources/angel-tv.m3u` | Menambahkan tautan HLS untuk siaran Angel TV Indonesia. |

Kartu sumber menggunakan logo dari situs penyiar atau fallback teks bila gambar tidak tersedia. Snapshot `sources/dens-tv.m3u` saat ini memuat 42 entri kandidat (27 Local, 15 International): 37 dari grup playlist komunitas dan 5 endpoint alternatif yang URL-nya sudah ada lewat sumber lain. Lima endpoint alternatif itu menambah atribusi Dens.TV, bukan URL stream unik baru di katalog gabungan. Semua kandidat tetap melewati pemeriksaan availability sebelum diterbitkan; pemeriksaan hanya mengukur respons sesaat dan tidak menjamin pemutaran penuh, akses tanpa pembatasan wilayah, status gratis, atau hak redistribusi. Playlist ini bukan feed resmi Dens.TV.

### Menangkap URL HLS Dens.TV dari browser

Untuk menambah URL yang benar-benar diminta oleh player, buka kanal pada kategori Local atau International yang dapat Anda akses secara sah di situs/aplikasi web Dens.TV—jangan tangkap kanal Premium. Di Chrome/Chromium, buka **DevTools → Network**, aktifkan **Preserve log**, mulai playback, lalu pilih **Save all as HAR with content**. Impor file lokalnya:

```bash
npm run capture:dens -- ./dens-capture.har
```

Tool `scripts/capture-dens-urls.js` mengekstrak hanya permintaan GET HTTPS ke manifest `.m3u8` pada host `*.dens.tv`, lalu mengambil nilai `Referer` dan `User-Agent` dari request HAR dan menggabungkannya dengan kandidat komunitas dalam `sources/dens-tv.m3u`. URL tanpa kedua header itu, URL dengan parameter credential/token, dan `userid` selain nilai umum `lite`/`web` dilewati. Query pada Referer dihapus; cookie, Authorization, serta header lain tidak disalin. Tool ini tidak menjalankan login, tidak mengambil stream sendiri, dan tidak melewati DRM atau paywall. Hasil tangkapan tetap kandidat: grup Premium jangan diimpor; pemeriksaan availability bukan jaminan pemutaran atau izin redistribusi.

HAR dapat memuat cookie/token sesi meskipun tool tidak menyalinnya: simpan file HAR hanya secara lokal, jangan unggah atau commit, dan hapus setelah digunakan. Periksa URL/query hasil gabungan sebelum commit karena parameter tertentu bisa bersifat sementara. Tangkapan browser maupun URL dari playlist komunitas tetap hanya kandidat; jalankan `npm run update` agar semuanya melewati pemeriksaan availability sebelum masuk katalog/M3U. Pemeriksaan yang gagal/timeout hanya menyatakan akses gagal pada saat tes, bukan bukti bahwa stream pasti mati.

Builder mengambil playlist upstream lewat GitHub Contents API dan membaca M3U pilihan dari `sources/`, menggabungkan URL yang sama, mengabaikan URL TVRI Sport lama yang digantikan, lalu melewati stream berformat `.mpd` atau entri yang diberi penanda lisensi/DRM. Pemeriksa memulai dengan playlist HLS dan segmen awal; untuk HLS live, ia memeriksa playlist berulang selama jendela stabilitas 25 detik secara default (interval 1–5 detik menurut target duration), mensyaratkan media sequence/segmen terbaru maju selama jendela itu, dan mengakses segmen terbaru. Untuk HLS VOD, ia memeriksa segmen pada posisi playback sekitar 25 detik bila tersedia. Untuk stream langsung, byte media harus terus diterima selama jendela itu tanpa jeda lebih dari 5 detik. Header user-agent/referer dari opsi sumber ikut dipakai. Hanya hasil berstatus `available` masuk ke `channels.json` dan `indonesia.m3u`; kegagalan, timeout, serta kandidat tanpa hasil dipisahkan di `health-report.json` dengan alasan. Probe ini lebih kuat daripada tes segmen pertama, tetapi tetap bukan playback lewat decoder/player dan tidak menjamin kualitas siaran, izin redistribusi, atau akses di semua wilayah.

## Hak sumber dan lisensi

Status asal dan hak redistribusi setiap sumber dicatat di [`SOURCES.md`](./SOURCES.md). Pemeriksaan availability bukan bukti izin. Repo ini belum memiliki `LICENSE`; jangan menganggap kode atau tautan playlist boleh digunakan ulang. Pemilihan lisensi kode dan verifikasi izin siaran memerlukan keputusan pemilik yang terpisah.

## Keamanan dan pemeriksaan rilis

- Setelah konfigurasi ini dideploy ke Worker, Cloudflare global Rate Limiting binding membatasi maksimal 5 permintaan AI/audio per alamat IP per 60 detik; Preview memakai namespace terpisah. Batas ini mitigasi abuse, bukan autentikasi atau hard cap biaya. CORS juga hanya kebijakan browser, bukan penghalang `curl`.
- Untuk endpoint OpenRouter, chat hanya menerima `openrouter/free` atau model `:free`; model STT/TTS juga harus berakhiran `:free`. Tetapkan batas pemakaian/alert di akun OpenRouter dan jangan anggap free-tier selalu tersedia.
- Pull request menjalankan `npm ci`, seluruh tes, dan Wrangler dry-run tanpa deploy. Actions dipin ke commit SHA; Dependabot memeriksa npm dan GitHub Actions setiap minggu.
- Smoke test deployment mengecek halaman Pages, konfigurasi Worker publik, capabilities, CORS, dan penolakan request tanpa persetujuan—tanpa mengirim audio/teks ke provider. Workflow Pages melaporkan AI/STT/TTS yang nonaktif sebagai peringatan agar fitur AI opsional tidak menggagalkan publikasi Pages; set `SAKTV_SMOKE_REQUIRE_AI=true` saat menjalankan smoke manual jika ingin ketiganya menjadi syarat wajib.
- Kebijakan pengguna: [Privasi AI & audio](./public/privacy.html). Pelaporan keamanan: [`SECURITY.md`](./SECURITY.md).

## Mulai lokal

Persyaratan: Node.js 22.19.0 atau lebih baru (dibutuhkan Wrangler 4.177.0). Aplikasi runtime memakai modul bawaan Node.js; dependency dev `wrangler` dipakai untuk uji/deploy Cloudflare.

```bash
npm test       # tes parser, capture HAR, filter, probe HLS berkelanjutan (respons simulasi), dan M3U
npm run update # ambil sumber, tes stream, lalu buat katalog/M3U/laporan di public/
npm start      # jalankan dashboard di http://localhost:4173
```

Pemeriksaan berjalan paralel dengan batas (default: 16 koneksi total dan maksimal 2 per host) agar refresh katalog besar lebih singkat tanpa mengurangi jendela stabilitas default 25 detik untuk memeriksa progres live. Timeout total per stream default 40 detik. Workflow refresh diberi batas 45 menit. Atur `SAKTV_HEALTH_CHECK_CONCURRENCY` (1–32; turunkan jika sumber sering membalas HTTP 429), `SAKTV_HEALTH_CHECK_STABILITY_MS` (0–50000; nilai 0 menonaktifkan probe lanjutan), atau `SAKTV_HEALTH_CHECK_TIMEOUT_MS` (500–60000; setidaknya sebesar jendela stabilitas ditambah waktu jaringan). Status `available` berarti segmen HLS maju/segmen lanjutan bisa diakses atau byte stream langsung terus masuk saat probe—bukan verifikasi decoder/player.

Dashboard menyediakan pencarian lokal dengan sinonim Bahasa Indonesia, filter kategori/sumber, salin URL per channel, unduh playlist, serta tombol sinkronisasi manual. Halaman **Tren kesehatan** menyimpan sampai 90 snapshot agregat tanpa URL stream; riwayat mulai terisi setelah refresh baru dan tidak menganggap laporan probe lama sebagai data terkini. **Diagnosis** membandingkan gejala dengan hasil probe, lalu dapat menyalin/mengunduh laporan dukungan yang menyamarkan URL dan kredensial. **Tools & audit** memeriksa struktur/marker M3U, bukan playback pada player. Kartu sumber menunjukkan repositori asal, jenis metadata, catatan hak yang belum diverifikasi, dan waktu pemeriksaan terakhir.

Fitur AI opsional nonaktif jika belum dikonfigurasi. Untuk OpenRouter, SAKTV hanya mengizinkan `openrouter/free` atau slug yang berakhiran `:free`; endpoint kompatibel lain dan endpoint lokal mengikuti konfigurasi operator. Set `SAKTV_AI_MODEL` dan `SAKTV_AI_API_KEY` (serta `SAKTV_AI_ENDPOINT` bila diperlukan). AI teks tidak dipanggil tanpa persetujuan eksplisit; ringkasan diagnosis hanya diminta jika ada hasil probe yang cocok, masih baru, dan cukup dalam (cek awal saja tidak cukup). Hanya metadata/gejala yang disanitasi dan ringkasan probe yang dikirim—URL stream, query bertoken, cookie, token, serta header autentikasi tidak dikirim. Transkripsi suara adalah izin terpisah: jika pengguna setuju dan merekam, audio mentah dikirim ke OpenRouter/Fish Audio untuk transkripsi, tidak disimpan oleh SAKTV, lalu teksnya bisa diperiksa sebelum dikirim untuk diagnosis. Tombol **Bacakan** juga merupakan tindakan terpisah yang mengirim teks jawaban ke Fish Audio untuk dibuatkan audio MP3; hasil hanya berada di browser. Transkripsi memakai `fish-audio/transcribe-2-pro:free`, sintesis suara memakai `fish-audio/s3-pro:free`, dan kedua endpoint audio menolak slug model berbayar. Model gratis tetap dapat terkena batas atau gangguan penyedia. Saran metadata tidak pernah diterapkan otomatis dan tetap memerlukan tinjauan manusia. Jangan simpan API key di frontend atau repositori.

Tombol sinkronisasi manual memanggil GitHub API dari server Node; **jangan mengekspos endpoint sinkronisasi ke internet tanpa proteksi**. Jika menjalankan server secara publik, atur token rahasia dan isi token saat diminta UI:

```bash
REFRESH_TOKEN="token-panjang-dan-acak" npm start
```

`PORT` dan `HOST` juga dapat diatur lewat environment. Default server mengikat `0.0.0.0` agar bisa digunakan di container/preview.

## GitHub Pages & link playlist

Workflow yang sama membangun dashboard dari folder `public/` dan menerbitkannya lewat GitHub Pages setelah update berhasil. URL proyek:

- **Dashboard:** <https://akuncadangans1tu-beep.github.io/SAKTV/>
- **M3U di Pages:** <https://akuncadangans1tu-beep.github.io/SAKTV/indonesia.m3u>
- **Laporan hasil tes:** <https://akuncadangans1tu-beep.github.io/SAKTV/health-report.json>
- **Riwayat tren health:** <https://akuncadangans1tu-beep.github.io/SAKTV/health-history.json>
- **Audit kompatibilitas M3U:** <https://akuncadangans1tu-beep.github.io/SAKTV/compatibility.json>
- **M3U Raw untuk aplikasi IPTV:** <https://raw.githubusercontent.com/akuncadangans1tu-beep/SAKTV/main/public/indonesia.m3u>

Di dashboard, tombol **Salin link M3U** menyalin URL Raw. File Pages juga bisa dipakai sebagai URL playlist. Masukkan salah satu URL M3U ke fitur **Add Playlist / M3U URL** di player IPTV. Navigasi sidebar memakai halaman terpisah berbasis hash (`#/ringkasan`, `#/katalog`, `#/sumber`, `#/diagnosis`, `#/tren`, `#/tools`) supaya routing tetap cocok dengan GitHub Pages dan tombol back/forward browser.

GitHub Pages memakai origin Worker publik `https://saktv.akuncadangans1tu.workers.dev`, yang diatur melalui `window.SAKTV_API_BASE_URL` pada `public/api-config.js`. Nilai tersebut bukan rahasia; jangan pernah menaruh API key di frontend. Dashboard yang dibuka langsung di Worker tetap memakai origin halaman sendiri, agar Worker Preview tidak diarahkan ke Production. Worker hanya mengizinkan request browser dari origin GitHub Pages proyek ini.

Workflow [Update and deploy SAKTV](.github/workflows/update-playlist.yml) berjalan setiap hari pukul 04:17 UTC, atau manual lewat **Actions → Update and deploy SAKTV → Run workflow**. Workflow menjalankan tes, memperbarui katalog, M3U, laporan health, riwayat agregat, dan audit kompatibilitas di `public/`, lalu menerbitkan isi folder `public/` ke Pages. Link Raw di atas stabil selama repo dan branch `main` tetap sama.

Jika deployment pertama kali gagal karena Pages belum diaktifkan, buka **Settings → Pages → Build and deployment**, pilih **Source: GitHub Actions**, lalu jalankan ulang workflow. Pastikan juga **Settings → Actions → General → Workflow permissions** mengizinkan `contents: write`; workflow menggunakan `GITHUB_TOKEN` bawaan dan tidak memerlukan token pribadi.

Untuk membangun file secara lokal, jalankan `npm run update`. Saat dashboard lokal berjalan, tombol salin menggunakan URL M3U dari host lokal tersebut.

## Deployment Cloudflare Workers

Repo ini disiapkan untuk layar **Workers Builds**: Worker `src/cloudflare-worker.js` menangani API, sedangkan binding aset Wrangler menyajikan isi `public/`. Ini bukan server Node yang selalu hidup; `/api/refresh` sengaja mengembalikan 405 agar probe panjang tetap dijalankan lewat workflow GitHub Actions.

Pada Cloudflare **Workers Builds**, hubungkan repo ini dan branch `main`, dengan root repo sebagai build root. Gunakan:

- Build command: `npm ci && npm test` (agar dependency terkunci terpasang dan deploy hanya lanjut jika tes lulus; aset tidak perlu dibangun ulang).
- Deploy command: `npm run cloudflare:deploy`
- Preview command: `npx wrangler preview` (Worker Previews terisolasi per branch).
- Aktifkan Preview builds bila ingin deployment preview untuk branch/PR.

Nama Worker production adalah `saktv-dashboard`; perintah preview menerbitkan Preview terpisah untuk branch yang sedang dibangun. `preview_urls = true` di `wrangler.toml` menyalakan URL Preview `workers.dev`; konfigurasi ini harus diterbitkan dari branch production (`main`) sebelum URL Preview muncul. Deploy tersebut juga memperbarui Worker Production, jadi lakukan setelah siap.

Di **Workers & Pages → saktv-dashboard → Settings → Variables and Secrets**, isi untuk Production (dan Preview bila ingin AI tersedia di preview):

- Variable `SAKTV_AI_ENDPOINT` = `https://openrouter.ai/api/v1/chat/completions`
- Variable `SAKTV_AI_MODEL` = slug model yang tersedia di OpenRouter
- Secret `SAKTV_AI_API_KEY` = API key OpenRouter

Setelah deploy, gunakan domain Worker (`*.workers.dev`) dan cek `/api/capabilities`; `ai.enabled` akan `true` jika ketiga nilai AI valid. API key tetap di server, bukan browser. Diagnosis AI masih memerlukan persetujuan eksplisit dan probe yang cocok, baru, serta cukup. Pembaruan katalog tetap lewat workflow GitHub Actions. Free-tier dan kuota provider dapat berubah.

API audio Worker memakai secret `SAKTV_AI_API_KEY` yang sama: `POST /api/audio/transcriptions` menerima rekaman (maksimal 30 detik di UI dan 5 MB di server) setelah persetujuan, lalu mengembalikan transkrip untuk ditinjau; `POST /api/audio/speech` mengubah teks menjadi MP3 setelah pengguna menekan tombol **Bacakan**. Model default-nya `fish-audio/transcribe-2-pro:free` dan `fish-audio/s3-pro:free`. Batasnya 5 permintaan AI per 60 detik per alamat IP melalui Cloudflare global rate limit (bersama endpoint AI lain; implementasi lokal memakai fallback per-isolate), teks TTS maksimal 2.000 karakter, hasil audio maksimal 10 MB, dan permintaan audio dibatasi waktu 55 detik. Audio mentah tidak disimpan oleh SAKTV. Untuk GitHub Pages, isi `window.SAKTV_API_BASE_URL` pada `public/api-config.js` dengan origin Worker; API key tidak boleh dimasukkan ke file itu.

Untuk uji lokal, salin `.dev.vars.example` menjadi `.dev.vars`, isi nilai lokal tanpa meng-commit file itu, lalu jalankan `npm run cloudflare:dev`. `.dev.vars` sudah diabaikan Git. Perintah ini menjalankan Worker lokal; untuk menerbitkan ke Cloudflare gunakan perintah deploy di atas.

## Endpoint server lokal

| Path | Fungsi |
| --- | --- |
| `/` | Dashboard |
| `/channels.json` atau `/api/data` | Katalog yang hanya memuat stream lolos pemeriksaan |
| `/health-report.json` | Hasil terpisah: stream tersedia dan stream gagal/tidak teruji, dengan alasan |
| `/health-history.json` atau `/api/health-history` | Hingga 90 snapshot agregat tanpa URL stream |
| `/compatibility.json` atau `/api/compatibility` | Temuan statis M3U; bukan hasil playback |
| `/indonesia.m3u`, `/playlist.m3u`, atau `/api/playlist.m3u` | Playlist M3U berisi stream lolos pemeriksaan |
| `GET /api/capabilities` | Status konfigurasi AI tanpa membuka nilai rahasia |
| `POST /api/diagnose` | Diagnosis lokal; AI opsional dengan persetujuan dan bukti probe yang cocok |
| `POST /api/metadata-suggestions` | Saran metadata AI; persetujuan eksplisit diperlukan dan hasil tidak diterapkan otomatis |
| `POST /api/refresh` | Sinkronisasi manual dari upstream dan pemeriksaan semua kandidat |
| `/health` | Health check |

## Catatan

- Playlist gabungan dapat berubah sewaktu-waktu karena sumber upstream berubah atau stream berhenti.
- Link stream disalin apa adanya; beberapa penyedia dapat mensyaratkan header atau pembatasan wilayah.
- Untuk permintaan penghapusan, hubungi repositori sumber yang menerbitkan tautannya.
