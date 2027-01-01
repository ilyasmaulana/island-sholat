# Island Sholat

Pengingat waktu sholat berbentuk *island* di bagian atas layar desktop. Saat diam, island tampil sebagai pil kecil berisi ikon langit dan jam waktu berikutnya. Beberapa menit sebelum waktu sholat, island memanjang dan menampilkan countdown. Saat masuk waktu, muncul ilustrasi langit penuh dengan animasi, notifikasi, dan azan.

Dibangun dengan **Tauri v2** (Rust + HTML/CSS/JS biasa, tanpa bundler). Jadwal diambil dari **API myQuran v3** (sumber: Kemenag RI).

## Menjalankan

Prasyarat (sekali saja):

1. [Rust](https://rustup.rs) versi stabil
2. [Node.js](https://nodejs.org) 18 atau lebih baru
3. Windows: Microsoft C++ Build Tools dan WebView2 (sudah bawaan di Windows 10/11). Lihat [prasyarat Tauri](https://v2.tauri.app/start/prerequisites/).

Lalu jalankan:

```bash
npm install
npm run dev      # mode pengembangan
npm run build    # membuat installer di src-tauri/target/release/bundle/
npm test         # menguji logika jadwal
```

Build pertama memakan waktu beberapa menit karena Rust mengompilasi semua dependensi.

## Build tanpa memasang apa pun (GitHub Actions)

Kalau tidak ingin memasang Rust dan Visual Studio di laptop, biarkan GitHub yang meng-build:

1. Buat repo baru (boleh private) di GitHub, lalu upload seluruh isi folder ini, termasuk folder `.github`.
2. Buka tab **Actions** di repo. Workflow "Build installer Windows" jalan otomatis, sekitar 10–15 menit.
3. Setelah selesai, buka halaman **Releases**, unduh `Island Sholat_0.1.0_x64-setup.exe`, lalu jalankan.

Setiap push ke `main` otomatis menjadi rilis baru. Nomor versinya `major.minor` dari `tauri.conf.json` ditambah nomor build, jadi tidak perlu dinaikkan manual.

### Pembaruan otomatis

Aplikasi mengecek `latest.json` di Releases satu menit setelah mulai, lalu setiap jam (atau saat **Cek pembaruan sekarang** di menu tray diklik). Versi baru diunduh di belakang, lalu dipasang otomatis saat island sedang diam: tidak dalam 30 menit menjelang waktu sholat, tidak dalam 15 menit sesudahnya, dan tidak saat panel island terbuka. Aplikasi keluar beberapa detik, installer memasang versi baru, lalu aplikasi terbuka lagi dan memberi notifikasi. Pilihan **Pasang pembaruan vX** di menu tray tetap ada untuk memasang saat itu juga. Setiap update ditandatangani dengan kunci di Secret `TAURI_SIGNING_PRIVATE_KEY`. Kunci publiknya ada di `tauri.conf.json`. Simpan salinan kunci rahasia di tempat aman: tanpa kunci itu, update berikutnya tidak bisa ditandatangani dan aplikasi yang terpasang akan menolaknya.

## Sinkron dengan HP

Task dan notes tersimpan di Supabase. Di laptop: Pengaturan › Sinkron dengan HP, masuk dengan email dan password. Di HP: buka https://ilyasmaulana.github.io/island-sholat/ di Chrome, masuk dengan akun yang sama, lalu pilih "Tambahkan ke layar utama". Skema database ada di `supabase/schema.sql`; alamat proyek dan publishable key di `src/js/config.js`. Web app ada di `web/` dan dibangun dengan `npm run web` (GitHub Pages lewat workflow `deploy-web.yml`).

## Cara pakai

- Ilustrasi langit bergerak halus (awan berarak, cahaya matahari/bulan, bintang berkelip). Di Pengaturan, **Animasi** bisa "Ikuti Windows" (mati bila efek animasi Windows dimatikan), "Selalu", atau "Mati".
- Island muncul otomatis di tengah atas layar, dan ikut jalan saat laptop menyala (bisa dimatikan di Pengaturan).
- **Ctrl + Alt + S** menampilkan jadwal berikutnya selama 8 detik dari aplikasi mana pun.
- Klik ikon di system tray untuk: tampilkan jadwal, sembunyikan island 1 jam, pengaturan, keluar.
- **Task per waktu sholat.** Task tidak diberi jam, tapi ditempel ke blok di antara dua waktu sholat ("Setelah Dzuhur" = sejak Dzuhur sampai Ashar), ditambah blok "Kapan saja". Buka island dari pil lalu klik **Task** untuk melihat, mencentang, dan menambah task blok yang sedang berjalan. Menjelang waktu berikutnya, task yang belum selesai ikut ditampilkan dengan pilihan **Pindah** ke blok berikutnya atau **Biarkan**. Semua blok hari ini dan besok ada di jendela **Task & Notes…** dari menu tray. Task punya prioritas (tinggi/sedang/rendah); yang tertinggi muncul sebagai **Kerjakan dulu**. Task bisa ditarik (seluruh barisnya) ke blok lain atau ke Hari ini/Besok, atau lewat menu ⋯. Task tersinkron dengan HP setelah masuk di Pengaturan › Sinkron dengan HP.
- **Posisi island.** Tarik pil island ke mana saja; menempel ke tengah atau ke tepi atas bila didekatkan. Pengaturan › Tampilan › **Ke tengah atas** mengembalikannya.
- **Notes.** Di kolom kanan jendela **Task & Notes…** (atau ikon catatan di island) berisi daftar notes, folder, pencarian, dan editor yang menyimpan otomatis. Isinya sama dengan tab Notes di web app HP. `Ctrl+N` note baru, `Ctrl+F` cari.
- **Tanya Claude.** Tombol di kolom Task (laptop) dan di bawah daftar task (HP) menyalin task hari ini, yang tertinggal, dan besok beserta jadwal sholat sebagai prompt, lalu membuka claude.ai. Gratis, tanpa API key. Notes tidak ikut. Bila kotak chat kosong, tempel (Ctrl+V).
- Saat island diam atau sedang countdown, klik **tembus** ke aplikasi di bawahnya. Island hanya bisa diklik saat masuk waktu (tombol Oke dan Matikan azan).

## Suara azan

File azan **tidak disertakan**. Taruh file milikmu sendiri di `src/audio/azan.mp3`. Kalau file itu tidak ada, aplikasi memutar bunyi pengingat pendek sebagai gantinya. Pastikan kamu punya hak memakai rekaman azan yang dipilih, terutama kalau aplikasi ini akan dibagikan.

## Struktur

```
src/
  island.html, settings.html   jendela island dan pengaturan
  tasks.html                   jendela "Task hari ini"
  js/schedule.js               logika jadwal dan keadaan island (murni, diuji)
  js/store.js                  pengaturan, cache, panggilan API myQuran
  js/tasks.js                  logika task per blok waktu sholat (murni, diuji)
  js/taskstore.js              penyimpanan task di localStorage
  js/taskswin.js               jendela "Task hari ini"
  js/island.js                 jendela island: tampilan, animasi, notifikasi, azan
  js/settings.js               jendela pengaturan
  js/scenes.js                 ilustrasi langit tiap waktu (SVG)
  css/, fonts/                 gaya dan font Schibsted Grotesk (lisensi OFL)
src-tauri/
  src/lib.rs                   tray, pintasan global, autostart, satu instance
  tauri.conf.json              konfigurasi jendela (transparan, tanpa bingkai, selalu di atas)
  capabilities/default.json    izin yang boleh dipakai frontend
tests/*.test.mjs               uji logika jadwal dan task
```

## Cara kerja jadwal

- Jadwal diambil per bulan lalu disimpan di perangkat, jadi island tetap jalan saat offline.
- Countdown dihitung ulang dari jam sungguhan setiap detik, bukan dikurangi satu per satu. Jadi angkanya tetap benar setelah laptop bangun dari sleep.
- Keadaan "masuk waktu" bertahan 3 menit atau sampai Oke ditekan.
- Zona waktu mengikuti pengaturan laptop (dikirim ke API sebagai `tz`).

## Yang belum ada

- **Sembunyikan saat aplikasi layar penuh.** Butuh kode native Windows untuk mendeteksi aplikasi fullscreen. Sementara ini, pakai "Sembunyikan island 1 jam" dari tray.
- **Pengumuman countdown untuk pembaca layar** hanya dikirim saat keadaan berubah (menjelang, masuk waktu), tidak tiap detik. Ini disengaja.
- **macOS dan Linux** belum diuji. Kode Rust sudah dicek bisa dikompilasi di Linux, tapi island transparan di macOS butuh pengaturan tambahan (`macOSPrivateApi`).
- Lokasi otomatis memakai lokasi Windows bila diizinkan, selain itu perkiraan dari IP (ipwho.is). Koordinat dikirim ke OpenStreetMap (Nominatim) untuk diubah jadi nama wilayah.
- Ilustrasi langit masih versi kasar dari tahap desain, dan sebaiknya diganti aset final.
