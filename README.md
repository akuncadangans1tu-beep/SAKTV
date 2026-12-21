# SAKTV — Playlist IPTV Indonesia

SAKTV menggabungkan tautan channel Indonesia dari dua playlist upstream dan beberapa stream resmi yang dipilih, menyaring entri DASH/DRM yang tidak cocok untuk playlist umum, menghapus URL duplikat, dan menghasilkan katalog web serta satu file M3U yang bisa dimasukkan ke aplikasi IPTV.

> Proyek ini hanya mengolah metadata dan URL playlist. SAKTV tidak meng-host, mem-proxy, atau mengunduh siaran video. Ketersediaan dan hak atas setiap stream tetap menjadi tanggung jawab sumber/pemiliknya. Status free-to-air tidak otomatis memberi izin redistribusi; gunakan hanya tautan yang boleh Anda akses di wilayah Anda.

## Sumber data

| Sumber | Playlist yang dipakai | Pemrosesan |
| --- | --- | --- |
| [dhasap/dhanytv](https://github.com/dhasap/dhanytv) | `dhanytv-ott.m3u` | Mengambil channel ber-ID Indonesia atau kategori lokal yang dikenali. |
| [iptv-org/iptv](https://github.com/iptv-org/iptv) | `streams/id.m3u` | Mengambil daftar negara Indonesia. |
| [TVRI Official](https://tvri.go.id/saluran) | `sources/tvri-official.m3u` | Menggunakan HLS resmi TVRI Sport; menggantikan URL TVRI Sport lama yang timeout. |
| [Angel TV](https://www.angeltv.org/livestream/indonesia) | `sources/angel-tv.m3u` | Menambahkan tautan HLS untuk siaran Angel TV Indonesia. |

Kartu sumber menggunakan logo dari situs penyiar atau fallback teks bila gambar tidak tersedia.

Builder mengambil playlist upstream lewat GitHub Contents API dan membaca M3U pilihan dari `sources/`, menggabungkan URL yang sama, mengabaikan URL TVRI Sport lama yang digantikan, lalu melewati stream berformat `.mpd` atau entri yang diberi penanda lisensi/DRM. Opsi per-channel yang disediakan sumber (misalnya user-agent/referer) dipertahankan di M3U bila tidak ditandai DRM. SAKTV tidak melakukan pemeriksaan ketersediaan stream secara otomatis.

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

## GitHub Pages & link playlist

Workflow yang sama membangun dashboard dari folder `public/` dan menerbitkannya lewat GitHub Pages setelah update berhasil. URL proyek:

- **Dashboard:** <https://akuncadangans1tu-beep.github.io/SAKTV/>
- **M3U di Pages:** <https://akuncadangans1tu-beep.github.io/SAKTV/indonesia.m3u>
- **M3U Raw untuk aplikasi IPTV:** <https://raw.githubusercontent.com/akuncadangans1tu-beep/SAKTV/main/public/indonesia.m3u>

Di dashboard, tombol **Salin link M3U** menyalin URL Raw. File Pages juga bisa dipakai sebagai URL playlist. Masukkan salah satu URL M3U ke fitur **Add Playlist / M3U URL** di player IPTV. Navigasi sidebar memakai halaman terpisah berbasis hash (`#/ringkasan`, `#/katalog`, `#/sumber`) supaya routing tetap cocok dengan GitHub Pages dan tombol back/forward browser.

Workflow [Update and deploy SAKTV](.github/workflows/update-playlist.yml) berjalan setiap hari pukul 04:17 UTC, atau manual lewat **Actions → Update and deploy SAKTV → Run workflow**. Workflow menjalankan tes, memperbarui `public/channels.json` dan `public/indonesia.m3u`, lalu menerbitkan isi folder `public/` ke Pages. Link Raw di atas stabil selama repo dan branch `main` tetap sama.

Jika deployment pertama kali gagal karena Pages belum diaktifkan, buka **Settings → Pages → Build and deployment**, pilih **Source: GitHub Actions**, lalu jalankan ulang workflow. Pastikan juga **Settings → Actions → General → Workflow permissions** mengizinkan `contents: write`; workflow menggunakan `GITHUB_TOKEN` bawaan dan tidak memerlukan token pribadi.

Untuk membangun file secara lokal, jalankan `npm run update`. Saat dashboard lokal berjalan, tombol salin menggunakan URL M3U dari host lokal tersebut.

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
