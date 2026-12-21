# SAKTV — Playlist IPTV Indonesia

SAKTV menggabungkan tautan channel Indonesia dari dua playlist upstream, menyaring entri DASH/DRM yang tidak cocok untuk playlist umum, menghapus URL duplikat, dan menghasilkan katalog web serta satu file M3U yang bisa dimasukkan ke aplikasi IPTV.

> Proyek ini hanya mengolah metadata dan URL playlist. SAKTV tidak meng-host, mem-proxy, atau mengunduh siaran video. Ketersediaan dan hak atas setiap stream tetap menjadi tanggung jawab sumber/pemiliknya. Gunakan hanya tautan yang boleh Anda akses di wilayah Anda.

## Sumber data

| Sumber | Playlist yang dipakai | Pemrosesan |
| --- | --- | --- |
| [dhasap/dhanytv](https://github.com/dhasap/dhanytv) | `dhanytv-ott.m3u` | Mengambil channel ber-ID Indonesia atau kategori lokal yang dikenali. |
| [iptv-org/iptv](https://github.com/iptv-org/iptv) | `streams/id.m3u` | Mengambil daftar negara Indonesia. |

Builder mengambil berkas lewat GitHub Contents API, menggabungkan URL yang sama, lalu melewati stream berformat `.mpd` atau entri yang diberi penanda lisensi/DRM. Opsi per-channel yang disediakan sumber (misalnya user-agent/referer) dipertahankan di M3U bila tidak ditandai DRM. SAKTV tidak melakukan pemeriksaan apakah stream sedang aktif.

## Mulai lokal

Persyaratan: Node.js 20 atau lebih baru. Tidak ada dependency npm eksternal.

```bash
npm test       # jalankan tes parser, filter, deduplikasi, dan M3U
npm run update # ambil playlist terbaru dan buat file di public/
npm start      # jalankan dashboard di http://localhost:4173
```

Dashboard menyediakan pencarian, filter kategori/sumber, salin URL per channel, unduh playlist, serta tombol sinkronisasi manual. Tombol sinkronisasi memanggil GitHub API dari server Node; **jangan mengekspos endpoint sinkronisasi ke internet tanpa proteksi**. Jika menjalankan server secara publik, atur token rahasia dan isi token saat diminta UI:

```bash
REFRESH_TOKEN="token-panjang-dan-acak" npm start
```

`PORT` dan `HOST` juga dapat diatur lewat environment. Default server mengikat `0.0.0.0` agar bisa digunakan di container/preview.

## Hasil dan link playlist

- `public/index.html` — dashboard katalog.
- `public/channels.json` — metadata channel dan ringkasan sumber.
- `public/indonesia.m3u` — playlist gabungan untuk TiviMate, VLC, Kodi, dan player M3U lain.

Jalankan `npm run update` untuk membangun/menyegarkan file tersebut. Saat dashboard berjalan, tombol **Salin link M3U** menyalin URL `indonesia.m3u` yang dapat dijangkau dari host dashboard. Setelah file di-commit ke GitHub, URL langsungnya berbentuk:

```text
https://raw.githubusercontent.com/OWNER/REPOSITORY/BRANCH/public/indonesia.m3u
```

Di GitHub Actions, URL ini juga ditampilkan sebagai output langkah pembaruan.

## Pembaruan otomatis

Workflow [Update Indonesia playlist](.github/workflows/update-playlist.yml) dapat dijalankan manual melalui **Actions → Update Indonesia playlist → Run workflow**, dan terjadwal setiap hari pukul 04:17 UTC. Workflow menjalankan tes, mengambil ulang dua sumber, lalu membuat commit hanya pada file hasil di `public/`.

Pastikan **Settings → Actions → General → Workflow permissions** mengizinkan workflow menulis konten repository (`contents: write`). Workflow memakai `GITHUB_TOKEN` bawaan GitHub; tidak perlu menambahkan token pribadi. File playlist dapat disajikan langsung dari GitHub Raw, atau dari static hosting yang Anda pilih.

## Endpoint server lokal

| Path | Fungsi |
| --- | --- |
| `/` | Dashboard |
| `/channels.json` atau `/api/data` | Data katalog |
| `/indonesia.m3u`, `/playlist.m3u`, atau `/api/playlist.m3u` | Playlist M3U |
| `POST /api/refresh` | Sinkronisasi manual dari upstream |
| `/health` | Health check |

## Catatan

- Playlist gabungan dapat berubah sewaktu-waktu karena sumber upstream berubah atau stream berhenti.
- Link stream disalin apa adanya; beberapa penyedia dapat mensyaratkan header atau pembatasan wilayah.
- Untuk permintaan penghapusan, hubungi repositori sumber yang menerbitkan tautannya.
