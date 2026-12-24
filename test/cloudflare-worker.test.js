import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/cloudflare-worker.js';

function request(path, method = 'GET') {
  return new Request(`https://saktv.example${path}`, { method });
}

test('Cloudflare Worker routes API requests without exposing configured secrets', async () => {
  const response = await worker.fetch(request('/api/capabilities'), {
    SAKTV_AI_ENDPOINT: 'https://openrouter.ai/api/v1/chat/completions',
    SAKTV_AI_MODEL: 'provider/model-slug',
    SAKTV_AI_API_KEY: 'worker-secret-key',
    ASSETS: { fetch: async () => new Response('unexpected asset request', { status: 500 }) },
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ai.enabled, true);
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
