import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/cloudflare-worker.js';

function request(path, method = 'GET', origin = '') {
  return new Request(`https://saktv.example${path}`, {
    method,
    headers: origin ? { Origin: origin } : {},
  });
}

test('Cloudflare Worker routes API requests without exposing configured secrets', async () => {
  const response = await worker.fetch(request('/api/capabilities'), {
    SAKTV_AI_ENDPOINT: 'https://openrouter.ai/api/v1/chat/completions',
    SAKTV_AI_MODEL: 'openrouter/free',
    SAKTV_AI_API_KEY: 'worker-secret-key',
    ASSETS: { fetch: async () => new Response('unexpected asset request', { status: 500 }) },
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ai.enabled, true);
  assert.equal(payload.audio.transcription, true);
  assert.equal(payload.audio.speech, true);
  assert.equal(JSON.stringify(payload).includes('worker-secret-key'), false);
});

test('Cloudflare Worker keeps refresh disabled and enforces API methods', async () => {
  const env = { ASSETS: { fetch: async () => new Response('unexpected asset request', { status: 500 }) } };
  const refresh = await worker.fetch(request('/api/refresh', 'POST'), env);
  assert.equal(refresh.status, 405);
  assert.match((await refresh.json()).error, /workflow GitHub Actions/i);

  const capabilities = await worker.fetch(request('/api/capabilities', 'POST'), env);
  assert.equal(capabilities.status, 405);
  assert.equal(capabilities.headers.get('allow'), 'GET');

  const metadata = await worker.fetch(request('/api/metadata-suggestions', 'GET'), env);
  assert.equal(metadata.status, 405);
  assert.equal(metadata.headers.get('allow'), 'POST');
});

test('Cloudflare Worker exposes the API to GitHub Pages and routes consented audio requests server-side', async () => {
  const origin = 'https://akuncadangans1tu-beep.github.io';
  const env = { ASSETS: { fetch: async () => new Response('unexpected asset request', { status: 500 }) } };

  const capabilities = await worker.fetch(request('/api/capabilities', 'GET', origin), env);
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.headers.get('access-control-allow-origin'), origin);

  const preflight = await worker.fetch(request('/api/audio/speech', 'OPTIONS', origin), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/i);

  const untrusted = await worker.fetch(request('/api/capabilities', 'GET', 'https://example.invalid'), env);
  assert.equal(untrusted.headers.get('access-control-allow-origin'), null);

  const transcription = await worker.fetch(request('/api/audio/transcriptions', 'POST', origin), env);
  assert.equal(transcription.status, 415);

  const audioEnv = { ...env, SAKTV_AI_API_KEY: 'audio-worker-secret' };
  let providerRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    providerRequests.push({ url: String(url), ...options });
    if (String(url).endsWith('/audio/transcriptions')) return Response.json({ text: 'Audio berhasil ditranskripsikan.' });
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'audio/mpeg' } });
  };
  try {
    const form = new FormData();
    form.append('file', new Blob(['test recording'], { type: 'audio/webm' }), 'recording.webm');
    form.append('consentToAI', 'true');
    const transcriptionRequest = new Request('https://saktv.example/api/audio/transcriptions', {
      method: 'POST',
      headers: { Origin: origin },
      body: form,
    });
    const transcriptResponse = await worker.fetch(transcriptionRequest, audioEnv);
    assert.equal(transcriptResponse.status, 200);
    assert.equal(transcriptResponse.headers.get('access-control-allow-origin'), origin);
    assert.deepEqual(await transcriptResponse.json(), { text: 'Audio berhasil ditranskripsikan.' });

    const speechRequest = new Request('https://saktv.example/api/audio/speech', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Jawaban aman untuk dibacakan.', consentToAI: true }),
    });
    const speechResponse = await worker.fetch(speechRequest, audioEnv);
    assert.equal(speechResponse.status, 200);
    assert.equal(speechResponse.headers.get('content-type'), 'audio/mpeg');
    assert.deepEqual([...new Uint8Array(await speechResponse.arrayBuffer())], [1, 2, 3]);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(providerRequests.length, 2);
  assert.equal(providerRequests[0].url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(providerRequests[1].url, 'https://openrouter.ai/api/v1/audio/speech');
  assert.equal(providerRequests.every(({ headers }) => headers.Authorization === 'Bearer audio-worker-secret'), true);
});

test('Cloudflare Worker enforces its configured global rate limit before contacting audio providers', async () => {
  let providerCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    providerCalls += 1;
    return new Response('unexpected provider call', { status: 500 });
  };
  try {
    const request = new Request('https://saktv.example/api/audio/speech', {
      method: 'POST',
      headers: {
        Origin: 'https://akuncadangans1tu-beep.github.io',
        'CF-Connecting-IP': '198.51.100.88',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: 'Halo', consentToAI: true }),
    });
    const response = await worker.fetch(request, {
      SAKTV_AI_API_KEY: 'not-used-test-secret',
      SAKTV_AI_RATE_LIMITER: {
        limit: async ({ key }) => {
          assert.equal(key, '198.51.100.88');
          return { success: false };
        },
      },
      ASSETS: { fetch: async () => new Response('unexpected asset request', { status: 500 }) },
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '60');
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://akuncadangans1tu-beep.github.io');
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Cloudflare Worker serves health directly and delegates static paths to the assets binding', async () => {
  let forwardedRequest;
  const env = {
    ASSETS: {
      fetch: async (assetRequest) => {
        forwardedRequest = assetRequest;
        return new Response('static dashboard asset', { status: 200 });
      },
    },
  };

  const health = await worker.fetch(request('/health'), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, name: 'SAKTV' });

  const dashboard = await worker.fetch(request('/'), env);
  assert.equal(dashboard.status, 200);
  assert.equal(await dashboard.text(), 'static dashboard asset');
  assert.equal(new URL(forwardedRequest.url).pathname, '/');
});
