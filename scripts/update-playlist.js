import { refreshPlaylist } from '../src/playlist.js';

try {
  const { catalog } = await refreshPlaylist();
  console.log(`Playlist Indonesia diperbarui: ${catalog.stats.streams} link, ${catalog.stats.channels} channel unik.`);
  console.log(`Waktu sinkronisasi: ${catalog.generatedAt}`);
  for (const source of catalog.sources) {
    console.log(`- ${source.name}: ${source.matched} link cocok dari ${source.parsed} entri.`);
  }
  if (catalog.playlistUrl) console.log(`Link playlist: ${catalog.playlistUrl}`);
} catch (error) {
  console.error(`Pembaruan playlist gagal: ${error.message}`);
  process.exitCode = 1;
}
