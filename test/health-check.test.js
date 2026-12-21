import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStream, checkStreams } from '../src/health-check.js';

const LOOKUP_PUBLIC_IP = async () => [{ address: '1.1.1.1', family: 4 }];

function playlistResponse(body) {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/vnd.apple.mpegurl' },
  });
}

function mediaResponse() {
  return new Response(new Uint8Array([0x47, 0x00, 0x01, 0x02]), {
    status: 206,
    headers: { 'content-type': 'video/mp2t' },
  });
}

test('pemeriksa HLS menguji playlist, varian, dan segmen pertama dengan header sumber', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, headers: new Headers(options.headers) });
    if (url.endsWith('/master.m3u8')) {
      return playlistResponse('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000\nvariant.m3u8\n');
    }
    if (url.endsWith('/variant.m3u8')) {
      return playlistResponse('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegments/first.ts\n');
    }
    if (url.endsWith('/segments/first.ts')) return mediaResponse();
    throw new Error(`URL tak terduga: ${url}`);
  };

  const result = await checkStream({
    id: 'hls-test',
    name: 'HLS test',
    url: 'https://stream.example.test/master.m3u8',
    options: [
      '#EXTVLCOPT:http-user-agent=Test IPTV Player',
      '#EXTVLCOPT:http-referrer=https://player.example.test/',
      '#EXTHTTP:{"X-Client":"SAKTV"}',
    ],
  }, {
    checkedAt: '2026-12-21T00:00:00.000Z',
    fetchImpl,
    lookupFn: LOOKUP_PUBLIC_IP,
  });

  assert.equal(result.status, 'available');
  assert.equal(result.method, 'hls-first-segment');
  assert.equal(result.httpStatus, 206);
  assert.equal(result.requestCount, 3);
  assert.equal(result.checkedAt, '2026-12-21T00:00:00.000Z');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].headers.get('user-agent'), 'Test IPTV Player');
  assert.equal(requests[0].headers.get('referer'), 'https://player.example.test/');
  assert.equal(requests[0].headers.get('x-client'), 'SAKTV');
  assert.equal(requests[2].headers.get('range'), 'bytes=0-1023');
});

test('header sensitif tidak diteruskan ke host CDN berbeda di dalam playlist', async () => {
  const requests = [];
  const result = await checkStream({
    name: 'Cross-origin HLS',
    url: 'https://origin.example.test/master.m3u8',
    options: ['#EXTHTTP:{"Authorization":"Bearer test","Cookie":"session=test","Referer":"https://player.example.test/"}'],
  }, {
    lookupFn: LOOKUP_PUBLIC_IP,
    fetchImpl: async (url, options) => {
      requests.push({ url, headers: new Headers(options.headers) });
      if (url.endsWith('/master.m3u8')) {
        return playlistResponse('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000\nhttps://cdn.example.test/variant.m3u8\n');
      }
      if (url.endsWith('/variant.m3u8')) {
        return playlistResponse('#EXTM3U\n#EXTINF:5,\nhttps://cdn.example.test/segment.ts\n');
      }
      return mediaResponse();
    },
  });

  assert.equal(result.status, 'available');
  assert.equal(requests[0].headers.get('authorization'), 'Bearer test');
  assert.equal(requests[0].headers.get('cookie'), 'session=test');
  assert.equal(requests[1].headers.get('authorization'), null);
  assert.equal(requests[1].headers.get('cookie'), null);
  assert.equal(requests[1].headers.get('referer'), 'https://player.example.test/');
});

test('pemeriksa menerima stream langsung setelah byte media diterima', async () => {
  const result = await checkStream({
    name: 'Direct test',
    url: 'https://stream.example.test/live',
    options: [],
  }, {
    fetchImpl: async () => new Response(new Uint8Array([0x47, 0x10, 0x20]), {
      status: 200,
      headers: { 'content-type': 'video/mp2t' },
    }),
    lookupFn: LOOKUP_PUBLIC_IP,
  });

  assert.equal(result.status, 'available');
  assert.equal(result.method, 'direct-stream-bytes');
  assert.equal(result.httpStatus, 200);
});

test('pemeriksa memisahkan respons HTTP error dan halaman HTML yang bukan stream', async () => {
  const unavailable = await checkStream({ name: 'Gone', url: 'https://stream.example.test/gone.m3u8' }, {
    fetchImpl: async () => new Response('Not found', { status: 404, statusText: 'Not Found' }),
    lookupFn: LOOKUP_PUBLIC_IP,
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.reason, 'HTTP 404 Not Found');
  assert.equal(unavailable.httpStatus, 404);

  const html = await checkStream({ name: 'HTML', url: 'https://stream.example.test/player' }, {
    fetchImpl: async () => new Response('<!doctype html><html><body>Login</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
    lookupFn: LOOKUP_PUBLIC_IP,
  });
  assert.equal(html.status, 'unavailable');
  assert.match(html.reason, /bukan data media/);

  const textError = await checkStream({ name: 'Text error', url: 'https://stream.example.test/wrong-type' }, {
    fetchImpl: async () => new Response('Gateway Timeout', {
      status: 200,
      headers: { 'content-type': 'video/mp2t' },
    }),
    lookupFn: LOOKUP_PUBLIC_IP,
  });
  assert.equal(textError.status, 'unavailable');
});

test('pemeriksa menolak playlist HLS yang tidak memiliki segmen', async () => {
  const result = await checkStream({ name: 'Empty HLS', url: 'https://stream.example.test/empty.m3u8' }, {
    fetchImpl: async () => playlistResponse('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-ENDLIST\n'),
    lookupFn: LOOKUP_PUBLIC_IP,
  });

  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /tidak memiliki varian atau segmen/);
});

test('pemeriksa tidak menghubungi host yang DNS-nya mengarah ke IP privat', async () => {
  let fetched = false;
  const result = await checkStream({ name: 'Private', url: 'https://stream.example.test/private.m3u8' }, {
    fetchImpl: async () => {
      fetched = true;
      return playlistResponse('#EXTM3U');
    },
    lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
  });

  assert.equal(fetched, false);
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /IP privat/);
});

test('pemeriksa memberi batas waktu pada resolusi DNS', async () => {
  const result = await checkStream({ name: 'Slow DNS', url: 'https://stream.example.test/live.m3u8' }, {
    timeoutMs: 500,
    fetchImpl: async () => {
      throw new Error('Fetch tidak boleh dipanggil setelah timeout DNS.');
    },
    lookupFn: async () => new Promise(() => {}),
  });

  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /Waktu tunggu 500 ms habis/);
  assert.equal(result.requestCount, 0);
});

test('pemeriksa memvalidasi tujuan redirect sebelum mengikutinya', async () => {
  let requestCount = 0;
  const result = await checkStream({ name: 'Redirect', url: 'https://stream.example.test/redirect' }, {
    fetchImpl: async () => {
      requestCount += 1;
      return new Response(null, {
        status: 302,
        headers: { location: 'https://127.0.0.1/admin' },
      });
    },
    lookupFn: LOOKUP_PUBLIC_IP,
  });

  assert.equal(requestCount, 1);
  assert.equal(result.status, 'unavailable');
  assert.match(result.reason, /bukan IP publik/);
});

test('checkStreams membatasi konkurensi global/per-host dan mempertahankan urutan kandidat', async () => {
  let active = 0;
  let maxActive = 0;
  const activeByHost = new Map();
  const maxByHost = new Map();
  const channels = Array.from({ length: 6 }, (_, index) => ({
    name: `Channel ${index}`,
    url: `https://stream-${index % 3}.example.test/${index}`,
  }));
  const results = await checkStreams(channels, {
    concurrency: 2,
    perHostConcurrency: 1,
    timeoutMs: 2_000,
    lookupFn: LOOKUP_PUBLIC_IP,
    fetchImpl: async (url) => {
      const host = new URL(url).hostname;
      active += 1;
      maxActive = Math.max(maxActive, active);
      const hostCount = (activeByHost.get(host) || 0) + 1;
      activeByHost.set(host, hostCount);
      maxByHost.set(host, Math.max(maxByHost.get(host) || 0, hostCount));
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      activeByHost.set(host, activeByHost.get(host) - 1);
      return new Response(new Uint8Array([0x47, 0x01]), {
        status: 200,
        headers: { 'content-type': 'video/mp2t' },
      });
    },
  });

  assert.equal(maxActive, 2);
  assert.ok([...maxByHost.values()].every((count) => count <= 1));
  assert.deepEqual(results.map((result) => result.name), channels.map((channel) => channel.name));
  assert.ok(results.every((result) => result.status === 'available'));
});
