import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, parseM3U, serializeM3U } from '../src/playlist.js';

const DUMMY_URL = 'https://stream.example.test/live.m3u8';

const DHANY_PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-id="SCTV.id" tvg-name="SCTV" tvg-logo="https://logo.example.test/sctv.png" group-title="Indonesia Channels",SCTV HD
#EXTVLCOPT:http-user-agent=Test Player
${DUMMY_URL}
#EXTINF:-1 tvg-id="KBS.World.kr" group-title="Korea",KBS World
https://stream.example.test/kbs.m3u8
#EXTINF:-1 tvg-id="Metro.id" group-title="News",MetroTV Widevine
#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha
https://stream.example.test/metro.m3u8
#EXTINF:-1 tvg-id="Movie.id" group-title="Indonesia Channels",Film Berbayar
https://stream.example.test/movie.mpd
`;

const IPTV_ORG_PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-id="SCTV.id@HD",SCTV HD (1080p)
${DUMMY_URL}
#EXTINF:-1 tvg-id="TVRI.id@SD",TVRI Nasional
https://stream.example.test/tvri.m3u8
`;

test('parseM3U mempertahankan nama, atribut dan opsi channel', () => {
  const [channel] = parseM3U(DHANY_PLAYLIST, 'dhanytv');
  assert.equal(channel.name, 'SCTV HD');
  assert.equal(channel.tvgId, 'SCTV.id');
  assert.equal(channel.logo, 'https://logo.example.test/sctv.png');
  assert.equal(channel.group, 'Indonesia Channels');
  assert.deepEqual(channel.options, ['#EXTVLCOPT:http-user-agent=Test Player']);
  assert.equal(channel.sourceId, 'dhanytv');
});

test('parser menangani koma di atribut EXTINF yang dikutip', () => {
  const input = '#EXTM3U\n#EXTINF:-1 tvg-name="Kanal, Lokal" group-title="Berita, Indonesia",Nama channel\nhttps://stream.example.test/news.m3u8';
  const [channel] = parseM3U(input);
  assert.equal(channel.name, 'Nama channel');
  assert.equal(channel.attributes['tvg-name'], 'Kanal, Lokal');
  assert.equal(channel.group, 'Berita, Indonesia');
});

test('katalog memfilter DhanyTV ke kategori Indonesia dan mengecualikan DRM/DASH', () => {
  const catalog = buildCatalog({ dhanytv: DHANY_PLAYLIST, 'iptv-org': IPTV_ORG_PLAYLIST }, {
    generatedAt: '2026-01-01T00:00:00.000Z',
    environment: {},
  });

  assert.equal(catalog.channels.some((channel) => channel.name === 'KBS World'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'MetroTV Widevine'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'Film Berbayar'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'TVRI Nasional'), true);
});

test('katalog mendeduplikasi URL tetapi menyimpan kedua sumber', () => {
  const catalog = buildCatalog({ dhanytv: DHANY_PLAYLIST, 'iptv-org': IPTV_ORG_PLAYLIST }, {
    environment: {},
  });
  const matching = catalog.channels.filter((channel) => channel.url === DUMMY_URL);

  assert.equal(matching.length, 1);
  assert.deepEqual(matching[0].sources, ['dhanytv', 'iptv-org']);
  assert.equal(catalog.stats.streams, catalog.channels.length);
  assert.ok(catalog.stats.channels <= catalog.stats.streams);
});

test('M3U hasil gabungan tetap valid dan menambahkan kategori serta asal link', () => {
  const catalog = buildCatalog({ dhanytv: DHANY_PLAYLIST, 'iptv-org': IPTV_ORG_PLAYLIST }, {
    environment: {},
  });
  const output = serializeM3U(catalog);

  assert.ok(output.startsWith('#EXTM3U\n'));
  assert.match(output, /saktv-source="DhanyTV \+ iptv-org"/);
  assert.match(output, /group-title="Indonesia"/);
  assert.match(output, /#EXTVLCOPT:http-user-agent=Test Player/);
  assert.doesNotMatch(output, /license_type|\.mpd/i);
  assert.equal(parseM3U(output).length, catalog.stats.streams);
});

test('link playlist dapat diturunkan dari environment GitHub Actions', () => {
  const catalog = buildCatalog({ dhanytv: DHANY_PLAYLIST, 'iptv-org': IPTV_ORG_PLAYLIST }, {
    environment: { GITHUB_REPOSITORY: 'akun/SAKTV', GITHUB_REF_NAME: 'main' },
  });
  assert.equal(catalog.playlistUrl, 'https://raw.githubusercontent.com/akun/SAKTV/main/public/indonesia.m3u');
});
