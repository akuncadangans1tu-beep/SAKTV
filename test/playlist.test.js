import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCatalog,
  parseM3U,
  SOURCE_CONFIG,
  refreshPlaylist,
  separateCatalogByHealth,
  serializeM3U,
} from '../src/playlist.js';

const DUMMY_URL = 'https://stream.example.test/live.m3u8';
const SUPERSEDED_TVRI_URL = 'http://202.150.172.59/TVRISport/index.m3u8';
const OFFICIAL_TVRI_URL = 'https://ott-balancer.tvri.go.id/live/eds/SportHD/hls/SportHD.m3u8';
const ANGEL_TV_URL = 'https://janya-digimix.akamaized.net/vglive-sk-234616/indonesia/ngrp:angelindonesia_all/playlist.m3u8';
const SHARED_DENS_URL = 'https://stream.example.test/dens-play.m3u8';
const DENS_TV_URL = 'https://stream.example.test/dens-food.m3u8';
const DENS_ALTERNATE_URLS = [
  'https://op-flashcon-digdayahd-1.dens.tv/h/h221/02.m3u8',
  'https://op-flashcon-digdayahd-1.dens.tv/s/s104/index.m3u8',
  'https://op-flashcon-digdayahd-1.dens.tv/h/h24/01.m3u8',
  'https://op-flashcon-digdayahd-1.dens.tv/h/h37/index.m3u8?app_type=web&userid=lite&chname=Nusantara_TV_NTV-',
  'https://op-group1-densxvisionhd-1.dens.tv/h/h40/01.m3u8',
];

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
#EXTINF:-1 tvg-id="TVRISport.id@SD",TVRI Sport (1080p)
${SUPERSEDED_TVRI_URL}
#EXTINF:-1 tvg-id="DensPlay.id" group-title="Local Channel",DensPlay community
#EXTVLCOPT:http-user-agent=Old community agent
#EXTHTTP:{"Referer":"https://old.dens.tv/","Origin":"https://www.dens.tv","User-Agent":"Old community agent","X-Client":"keep"}
#KODIPROP:inputstream.adaptive.stream_headers=Referer=https://old.dens.tv/|referrer=https://old.dens.tv/|Origin=https://www.dens.tv|User-Agent=Old community agent|X-Client=keep
${SHARED_DENS_URL}
`;

const DENS_TV_PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-name="DensPlay" group-title="Entertainment",DensPlay
#EXTVLCOPT:http-referrer=https://www.dens.tv/
#EXTVLCOPT:http-user-agent=Captured Dens browser agent
${SHARED_DENS_URL}
#EXTINF:-1 tvg-id="DensFoodChannel.id@SD" tvg-name="Dens Food Channel" group-title="Lifestyle",Dens Food Channel
#EXTVLCOPT:http-referrer=https://www.dens.tv/
#EXTVLCOPT:http-user-agent=Captured Dens browser agent
${DENS_TV_URL}
`;

const TVRI_OFFICIAL_PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-id="TVRISport.id@SD" tvg-name="TVRI Sport" group-title="Sports",TVRI Sport HD
${OFFICIAL_TVRI_URL}
`;

const ANGEL_TV_PLAYLIST = `#EXTM3U
#EXTINF:-1 tvg-id="AngelTV.in@Indonesia" group-title="Religious",Angel TV Indonesia (720p)
${ANGEL_TV_URL}
`;

const TEST_SOURCE_TEXTS = {
  dhanytv: DHANY_PLAYLIST,
  'iptv-org': IPTV_ORG_PLAYLIST,
  'dens-tv': DENS_TV_PLAYLIST,
  'tvri-official': TVRI_OFFICIAL_PLAYLIST,
  'angel-tv': ANGEL_TV_PLAYLIST,
};

test('parseM3U mempertahankan nama, atribut dan opsi channel', () => {
  const [channel] = parseM3U(DHANY_PLAYLIST, 'dhanytv');
  assert.equal(channel.name, 'SCTV HD');
  assert.equal(channel.tvgId, 'SCTV.id');
  assert.equal(channel.logo, 'https://logo.example.test/sctv.png');
  assert.equal(channel.group, 'Indonesia Channels');
  assert.deepEqual(channel.options, ['#EXTVLCOPT:http-user-agent=Test Player']);
  assert.equal(channel.sourceId, 'dhanytv');
});

test('sumber Dens.TV berisi kandidat Local dan International tanpa Premium atau URL sensitif', async () => {
  const source = SOURCE_CONFIG.find((item) => item.id === 'dens-tv');
  assert.ok(source);
  assert.equal(source.filter, 'curated');
  assert.match(source.description, /Local\/International/i);
  assert.match(source.description, /bukan feed resmi/i);

  const sourceText = await readFile(source.filePath, 'utf8');
  const entries = parseM3U(sourceText, source.id);
  const scopedEntries = entries.filter((entry) => ['Local Channel', 'International Channel'].includes(entry.group));
  const countsByGroup = Object.fromEntries(
    [...new Set(scopedEntries.map((entry) => entry.group))]
      .map((group) => [group, scopedEntries.filter((entry) => entry.group === group).length]),
  );
  assert.equal(scopedEntries.length, 42);
  assert.deepEqual(countsByGroup, { 'Local Channel': 27, 'International Channel': 15 });
  assert.equal(new Set(entries.map((entry) => entry.url)).size, entries.length);
  assert.ok(entries.every((entry) => ['Local Channel', 'International Channel', 'Dens.TV'].includes(entry.group)));
  assert.equal(entries.some((entry) => /premium|dw tv/i.test(`${entry.group} ${entry.name}`)), false);
  assert.ok(scopedEntries.some((entry) => entry.name === 'Metro TV'));
  assert.ok(scopedEntries.some((entry) => entry.name === 'CNA'));
  assert.deepEqual(entries.filter((entry) => DENS_ALTERNATE_URLS.includes(entry.url)).map((entry) => entry.url).sort(), [...DENS_ALTERNATE_URLS].sort());

  const catalog = buildCatalog({ ...TEST_SOURCE_TEXTS, [source.id]: sourceText }, { environment: {} });
  assert.equal(catalog.channels.filter((channel) => channel.sources.includes(source.id)).length, entries.length);
  for (const entry of entries) {
    const url = new URL(entry.url);
    assert.equal(url.protocol, 'https:');
    assert.ok(url.hostname === 'dens.tv' || url.hostname.endsWith('.dens.tv'));
    if (DENS_ALTERNATE_URLS.includes(entry.url)) {
      if (entry.url === DENS_ALTERNATE_URLS[0]) {
        assert.deepEqual(entry.options, []);
      } else {
        assert.ok(entry.options.some((option) => option.startsWith('#EXTVLCOPT:http-referrer=https://')));
        assert.ok(entry.options.some((option) => option.startsWith('#EXTVLCOPT:http-user-agent=')));
      }
    } else if (entry.group === 'Dens.TV') {
      assert.ok(entry.options.some((option) => option.startsWith('#EXTVLCOPT:http-referrer=https://')));
      assert.ok(entry.options.some((option) => option.startsWith('#EXTVLCOPT:http-user-agent=')));
    } else {
      assert.ok(entry.options.some((option) => option === '#EXTVLCOPT:http-referrer=https://www.dens.tv/'));
      assert.ok(entry.options.some((option) => option === '#EXTVLCOPT:http-user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36'));
    }
    for (const [name, value] of url.searchParams) {
      assert.doesNotMatch(name, /token|secret|credential|signature|authorization|auth|session|password|(?:api|access)[_-]?key|^jwt$|^sig$/i);
      if (/^(?:userid|user_id|user-id)$/i.test(name)) assert.ok(['lite', 'web'].includes(value.toLowerCase()));
    }
  }
});

test('kandidat Dens.TV Local/International hanya diterbitkan setelah lolos availability checker', async () => {
  const source = SOURCE_CONFIG.find((item) => item.id === 'dens-tv');
  const sourceText = await readFile(source.filePath, 'utf8');
  const sourceEntries = parseM3U(sourceText, source.id);
  const candidates = buildCatalog({ ...TEST_SOURCE_TEXTS, [source.id]: sourceText }, { environment: {} });
  const availableUrls = new Set(DENS_ALTERNATE_URLS);
  const checkedAt = '2026-12-21T00:00:00.000Z';
  const checks = candidates.channels.map((channel) => ({
    url: channel.url,
    status: availableUrls.has(channel.url) ? 'available' : 'unavailable',
    reason: availableUrls.has(channel.url) ? 'Respons media awal terjangkau.' : 'Belum lolos pemeriksaan simulasi.',
    checkedAt,
    method: 'hls-first-segment',
  }));
  const { catalog, report } = separateCatalogByHealth(candidates, checks, { checkedAt });

  assert.deepEqual(catalog.channels.map((channel) => channel.url).sort(), [...availableUrls].sort());
  assert.ok(catalog.channels.every((channel) => channel.sources.includes('dens-tv')));
  assert.equal(parseM3U(serializeM3U(catalog)).length, availableUrls.size);
  assert.equal(report.unavailable.filter((channel) => channel.sources.includes('dens-tv')).length, sourceEntries.length - availableUrls.size);
});

test('parser menangani koma di atribut EXTINF yang dikutip', () => {
  const input = '#EXTM3U\n#EXTINF:-1 tvg-name="Kanal, Lokal" group-title="Berita, Indonesia",Nama channel\nhttps://stream.example.test/news.m3u8';
  const [channel] = parseM3U(input);
  assert.equal(channel.name, 'Nama channel');
  assert.equal(channel.attributes['tvg-name'], 'Kanal, Lokal');
  assert.equal(channel.group, 'Berita, Indonesia');
});

test('katalog memfilter DhanyTV ke kategori Indonesia dan mengecualikan DRM/DASH', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, {
    generatedAt: '2026-01-01T00:00:00.000Z',
    environment: {},
  });

  assert.equal(catalog.channels.some((channel) => channel.name === 'KBS World'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'MetroTV Widevine'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'Film Berbayar'), false);
  assert.equal(catalog.channels.some((channel) => channel.name === 'TVRI Nasional'), true);
});

test('katalog mendeduplikasi URL tetapi menyimpan kedua sumber', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const matching = catalog.channels.filter((channel) => channel.url === DUMMY_URL);

  assert.equal(matching.length, 1);
  assert.deepEqual(matching[0].sources, ['dhanytv', 'iptv-org']);
  assert.equal(catalog.stats.streams, catalog.channels.length);
  assert.ok(catalog.stats.channels <= catalog.stats.streams);
});

test('katalog memakai TVRI resmi, menekan URL lama, dan menambahkan Angel TV', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const tvriSport = catalog.channels.find((channel) => channel.url === OFFICIAL_TVRI_URL);
  const angelTv = catalog.channels.find((channel) => channel.url === ANGEL_TV_URL);

  assert.equal(catalog.channels.some((channel) => channel.url === SUPERSEDED_TVRI_URL), false);
  assert.equal(tvriSport.name, 'TVRI Sport HD');
  assert.equal(tvriSport.sources.includes('tvri-official'), true);
  assert.equal(tvriSport.sourceProvenance[0].type, 'official');
  assert.equal(tvriSport.sourceProvenance[0].rightsStatus, 'unverified');
  assert.equal(tvriSport.identity, 'id:tvrisport');
  assert.equal(angelTv.name, 'Angel TV Indonesia (720p)');
  assert.deepEqual(angelTv.sources, ['angel-tv']);
  assert.equal(angelTv.group, 'Religious');
});

test('katalog menggabungkan kandidat Dens.TV dan memakai header tangkapan saat URL berulang', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const shared = catalog.channels.find((channel) => channel.url === SHARED_DENS_URL);
  const densFood = catalog.channels.find((channel) => channel.url === DENS_TV_URL);

  assert.deepEqual(shared.sources, ['iptv-org', 'dens-tv']);
  assert.equal(shared.options.includes('#EXTVLCOPT:http-referrer=https://www.dens.tv/'), true);
  assert.equal(shared.options.includes('#EXTVLCOPT:http-user-agent=Captured Dens browser agent'), true);
  assert.equal(shared.options.some((option) => option.includes('Old community agent') || option.includes('old.dens.tv')), false);
  assert.equal(shared.options.includes('#EXTHTTP:{"Origin":"https://www.dens.tv","X-Client":"keep"}'), true);
  assert.equal(shared.options.includes('#KODIPROP:inputstream.adaptive.stream_headers=Origin=https://www.dens.tv|X-Client=keep'), true);
  assert.deepEqual(densFood.sources, ['dens-tv']);
  assert.equal(densFood.name, 'Dens Food Channel');
});

test('M3U hasil gabungan valid dan menambahkan kategori serta asal sumber', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const output = serializeM3U(catalog);

  assert.ok(output.startsWith('#EXTM3U\n'));
  assert.match(output, /saktv-source="DhanyTV \+ iptv-org"/);
  assert.match(output, /saktv-source="TVRI Official"/);
  assert.match(output, /saktv-source="Angel TV"/);
  assert.match(output, /group-title="Indonesia"/);
  assert.match(output, /#EXTVLCOPT:http-user-agent=Test Player/);
  assert.doesNotMatch(output, /license_type|\.mpd/i);
  assert.doesNotMatch(output, /202\.150\.172\.59\/TVRISport/);
  assert.equal(parseM3U(output).length, catalog.stats.streams);
});

test('link playlist dapat diturunkan dari environment GitHub Actions', () => {
  const catalog = buildCatalog(TEST_SOURCE_TEXTS, {
    environment: { GITHUB_REPOSITORY: 'akun/SAKTV', GITHUB_REF_NAME: 'main' },
  });
  assert.equal(catalog.playlistUrl, 'https://raw.githubusercontent.com/akun/SAKTV/main/public/indonesia.m3u');
});

test('M3U memuat kandidat Dens.TV hanya setelah hasil checker menyatakan available', () => {
  const candidates = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const checks = candidates.channels.map((channel) => ({
    url: channel.url,
    status: channel.url === SHARED_DENS_URL ? 'available' : 'unavailable',
    reason: channel.url === SHARED_DENS_URL ? 'Respons HLS awal terjangkau.' : 'Tidak lolos pada pemeriksaan simulasi.',
    checkedAt: '2026-12-21T00:00:00.000Z',
    method: 'direct-stream-bytes',
  }));
  const { catalog, report } = separateCatalogByHealth(candidates, checks, { checkedAt: '2026-12-21T00:00:00.000Z' });
  const output = serializeM3U(catalog);

  assert.deepEqual(catalog.channels.map((channel) => channel.url), [SHARED_DENS_URL]);
  assert.deepEqual(catalog.channels[0].sources, ['iptv-org', 'dens-tv']);
  assert.ok(output.includes(SHARED_DENS_URL));
  assert.ok(output.includes('#EXTVLCOPT:http-referrer=https://www.dens.tv/'));
  assert.ok(output.includes('#EXTVLCOPT:http-user-agent=Captured Dens browser agent'));
  assert.equal(output.includes(DENS_TV_URL), false);
  assert.ok(report.unavailable.some((channel) => channel.url === DENS_TV_URL));
});

test('katalog publik hanya memuat stream yang lolos tes dan laporan memisahkan sisanya', () => {
  const candidates = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const checkedAt = '2026-12-21T00:00:00.000Z';
  const checks = candidates.channels.map((channel) => ({
    url: channel.url,
    status: channel.url === DUMMY_URL ? 'available' : 'unavailable',
    reason: channel.url === DUMMY_URL ? 'Byte awal stream langsung terjangkau.' : 'HTTP 403 Forbidden',
    checkedAt,
    method: 'direct-stream-bytes',
    httpStatus: channel.url === DUMMY_URL ? 200 : 403,
  }));
  const { catalog, report } = separateCatalogByHealth(candidates, checks, { checkedAt });

  assert.deepEqual(catalog.channels.map((channel) => channel.url), [DUMMY_URL]);
  assert.equal(catalog.channels[0].health.status, 'available');
  assert.equal(catalog.stats.streams, 1);
  assert.equal(catalog.healthCheck.checked, candidates.channels.length);
  assert.equal(report.summary.available, 1);
  assert.equal(report.summary.unavailable, candidates.channels.length - 1);
  assert.equal(report.summary.missingResults, 0);
  assert.ok(report.unavailable.some((channel) => channel.url === ANGEL_TV_URL));
  assert.ok(report.unavailable.some((channel) => channel.url === DENS_TV_URL));
  assert.equal(catalog.channels.some((channel) => channel.url === DENS_TV_URL), false);
  assert.doesNotMatch(serializeM3U(catalog), /ott-balancer\.tvri\.go\.id|janya-digimix|dens-food\.m3u8/);
});

test('hasil tes yang hilang diperlakukan sebagai tidak lolos, bukan dianggap tersedia', () => {
  const candidates = buildCatalog(TEST_SOURCE_TEXTS, { environment: {} });
  const { catalog, report } = separateCatalogByHealth(candidates, [{
    url: DUMMY_URL,
    status: 'available',
    reason: 'OK',
  }]);

  assert.equal(catalog.channels.length, 1);
  assert.equal(report.summary.missingResults, candidates.channels.length - 1);
  assert.equal(report.summary.checked, 1);
  assert.equal(report.unavailable.length, candidates.channels.length - 1);
});

test('refreshPlaylist menulis M3U dan katalog tersaring bersama laporan health terpisah', async () => {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'saktv-health-test-'));
  try {
    const { catalog, report, playlist, history, compatibility } = await refreshPlaylist({
      outputDir,
      environment: {},
      sourceTexts: TEST_SOURCE_TEXTS,
      healthChecker: async (channels) => channels.map((channel) => ({
        url: channel.url,
        status: channel.url === DUMMY_URL ? 'available' : 'unavailable',
        reason: channel.url === DUMMY_URL ? 'Akses teruji.' : 'HTTP 403 Forbidden',
        checkedAt: '2026-12-21T00:00:00.000Z',
        method: 'direct-stream-bytes',
        httpStatus: channel.url === DUMMY_URL ? 200 : 403,
      })),
    });

    const savedCatalog = JSON.parse(await readFile(path.join(outputDir, 'channels.json'), 'utf8'));
    const savedReport = JSON.parse(await readFile(path.join(outputDir, 'health-report.json'), 'utf8'));
    const savedPlaylist = await readFile(path.join(outputDir, 'indonesia.m3u'), 'utf8');
    const savedHistory = JSON.parse(await readFile(path.join(outputDir, 'health-history.json'), 'utf8'));
    const savedCompatibility = JSON.parse(await readFile(path.join(outputDir, 'compatibility.json'), 'utf8'));

    assert.equal(catalog.stats.streams, 1);
    assert.equal(savedCatalog.channels.length, 1);
    assert.equal(savedReport.summary.unavailable, report.summary.unavailable);
    assert.equal(savedPlaylist, playlist);
    assert.equal(parseM3U(savedPlaylist).length, 1);
    assert.ok(savedReport.unavailable.length > 0);
    assert.equal(savedHistory.snapshots.length, 1);
    assert.equal(savedHistory.snapshots[0].checkedAt, report.checkedAt);
    assert.equal(savedHistory.snapshots[0].available, report.summary.available);
    assert.equal(savedCompatibility.summary.channels, compatibility.summary.channels);
    assert.equal(savedCompatibility.summary.channels, catalog.channels.length);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});
