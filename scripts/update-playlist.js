import { refreshPlaylist } from '../src/playlist.js';

try {
  const { catalog, report } = await refreshPlaylist();
  console.log(`Playlist Indonesia diperbarui: ${catalog.stats.streams} stream lolos tes, ${catalog.stats.channels} channel unik.`);
  console.log(`Pemeriksaan: ${report.summary.available} tersedia, ${report.summary.unavailable} dipisahkan dari ${report.summary.candidates} kandidat.`);
  console.log(`Waktu sinkronisasi: ${catalog.generatedAt}`);
  console.log('Laporan detail: public/health-report.json');
  for (const source of catalog.sources) {
    console.log(`- ${source.name}: ${source.available} lolos, ${source.unavailable} gagal tes dari ${source.matched} link cocok.`);
  }
  if (catalog.playlistUrl) console.log(`Link playlist: ${catalog.playlistUrl}`);
} catch (error) {
  console.error(`Pembaruan playlist gagal: ${error.message}`);
  process.exitCode = 1;
}
