import test from 'node:test';
import assert from 'node:assert/strict';
import {
  captureDensEntriesFromHar,
  mergeDensCandidates,
} from '../src/dens-capture.js';
import { parseM3U } from '../src/playlist.js';

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
const DENS_URL = 'https://op-group1-swiftservehd-1.dens.tv/h/h246/index2.m3u8?app_type=web&userid=lite&chname=DensPlay';

function harFixture() {
  return {
    log: {
      pages: [{ id: 'page_1', title: 'Live Streaming DensShowBiz | TV Online | Dens.TV' }],
      entries: [
        {
          pageref: 'page_1',
          request: {
            method: 'GET',
            url: DENS_URL,
            headers: [
              { name: 'Referer', value: 'https://delta.dens.tv/live/102/densshowbiz?temporary=not-copied' },
              { name: 'User-Agent', value: USER_AGENT },
              { name: 'Cookie', value: 'session=private' },
              { name: 'Authorization', value: 'Bearer private' },
            ],
          },
          response: { status: 403 },
        },
        {
          request: {
            method: 'GET',
            url: 'https://op-group1-swiftservehd-1.dens.tv/h/h222/index.m3u8?userid=lite&chname=denslife-style',
            headers: [{ name: 'Referer', value: 'https://www.dens.tv/' }],
          },
          response: { status: 200 },
        },
        {
          request: {
            method: 'GET',
            url: 'https://op-group1-swiftservehd-1.dens.tv/h/h223/index.m3u8?token=private&chname=MDTV',
            headers: [
              { name: 'Referer', value: 'https://www.dens.tv/' },
              { name: 'User-Agent', value: USER_AGENT },
            ],
          },
          response: { status: 200 },
        },
        {
          request: {
            method: 'GET',
            url: 'https://cdn.example.test/channel/index.m3u8',
            headers: [
              { name: 'Referer', value: 'https://www.dens.tv/' },
              { name: 'User-Agent', value: USER_AGENT },
            ],
          },
        },
        {
          request: {
            method: 'GET',
            url: 'https://op-group1-swiftservehd-1.dens.tv/h/h246/segment.ts',
            headers: [],
          },
        },
      ],
    },
  };
}

test('HAR capture hanya mengambil manifest HTTPS Dens dengan Referer dan User-Agent', () => {
  const { entries, stats } = captureDensEntriesFromHar(harFixture());

  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'DensPlay');
  assert.equal(entries[0].url, DENS_URL);
  assert.deepEqual(entries[0].options, [
    '#EXTVLCOPT:http-referrer=https://delta.dens.tv/live/102/densshowbiz',
    `#EXTVLCOPT:http-user-agent=${USER_AGENT}`,
  ]);
  assert.equal(stats.manifestRequests, 2);
  assert.equal(stats.captured, 1);
  assert.equal(stats.skippedMissingHeaders, 1);
  assert.equal(stats.skippedSensitiveUrl, 1);
  assert.equal(stats.skippedInvalidHeaders, 0);
  assert.doesNotMatch(JSON.stringify(entries), /Cookie|Authorization|session=private|temporary=not-copied/);
});

test('HAR tanpa struktur yang diperlukan ditolak dengan pesan yang jelas', () => {
  assert.throws(() => captureDensEntriesFromHar('{bad json'), /JSON yang valid/);
  assert.throws(() => captureDensEntriesFromHar({ log: {} }), /log\.entries/);
});

test('hasil tangkapan digabungkan dengan kandidat komunitas dan header baru menggantikan header lama', () => {
  const existing = `#EXTM3U
#EXTINF:-1 tvg-name="DensPlay" group-title="Entertainment",DensPlay
#EXTVLCOPT:http-referrer=https://old.dens.tv/
#EXTVLCOPT:http-user-agent=Old User Agent
#EXTHTTP:{"Referer":"https://old.dens.tv/","Origin":"https://www.dens.tv","User-Agent":"Old User Agent","X-Client":"keep"}
${DENS_URL}
`;
  const captured = [
    {
      name: 'DensPlay',
      group: 'Dens.TV',
      extinf: '#EXTINF:-1 group-title="Dens.TV",DensPlay',
      options: [
        '#EXTVLCOPT:http-referrer=https://www.dens.tv/',
        `#EXTVLCOPT:http-user-agent=${USER_AGENT}`,
      ],
      url: DENS_URL,
    },
    {
      name: 'Dens Food Channel',
      group: 'Dens.TV',
      extinf: '#EXTINF:-1 group-title="Dens.TV",Dens Food Channel',
      options: [
        '#EXTVLCOPT:http-referrer=https://www.dens.tv/',
        `#EXTVLCOPT:http-user-agent=${USER_AGENT}`,
      ],
      url: 'https://op-group1-swiftservehd-1.dens.tv/h/h221/index.m3u8?userid=lite&chname=densfood-channel',
    },
  ];

  const merged = mergeDensCandidates(existing, captured);
  const entries = parseM3U(merged.text, 'dens-tv');
  const updated = entries.find((entry) => entry.url === DENS_URL);

  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.total, 2);
  assert.equal(entries.length, 2);
  assert.ok(updated.options.includes('#EXTVLCOPT:http-referrer=https://www.dens.tv/'));
  assert.ok(updated.options.includes(`#EXTVLCOPT:http-user-agent=${USER_AGENT}`));
  assert.ok(updated.options.includes('#EXTHTTP:{"Origin":"https://www.dens.tv","X-Client":"keep"}'));
  assert.equal(updated.options.some((option) => /old\.dens\.tv|Old User Agent/.test(option)), false);
  assert.match(merged.text, /Dens Food Channel/);
});
