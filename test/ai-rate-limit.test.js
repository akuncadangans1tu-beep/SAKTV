import test from 'node:test';
import assert from 'node:assert/strict';
import { aiRateLimit } from '../src/pages-functions-shared.js';

function requestFor(ip) {
  return new Request('https://saktv.example/api/audio/speech', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': ip },
  });
}

test('AI rate limiter uses the Cloudflare binding and keys by client IP', async () => {
  const keys = [];
  const environment = {
    SAKTV_AI_RATE_LIMITER: {
      limit: async ({ key }) => {
        keys.push(key);
        return { success: true };
      },
    },
  };

  assert.equal(await aiRateLimit(requestFor('198.51.100.51'), environment), 0);
  assert.deepEqual(keys, ['198.51.100.51']);
});

test('AI rate limiter returns a retry window when the global binding rejects a request', async () => {
  const environment = {
    SAKTV_AI_RATE_LIMITER: { limit: async () => ({ success: false }) },
  };

  assert.equal(await aiRateLimit(requestFor('198.51.100.52'), environment), 60);
});

test('AI rate limiter fails closed if the configured Cloudflare binding errors', async () => {
  const environment = {
    SAKTV_AI_RATE_LIMITER: { limit: async () => { throw new Error('binding unavailable'); } },
  };

  await assert.rejects(
    aiRateLimit(requestFor('198.51.100.53'), environment),
    (error) => error.statusCode === 503 && /pembatasan/i.test(error.message),
  );
});

test('AI rate limiter retains a local fallback when the Cloudflare binding is absent', async () => {
  const request = requestFor('198.51.100.54');
  for (let count = 0; count < 5; count += 1) {
    assert.equal(await aiRateLimit(request, {}), 0);
  }
  assert.ok(await aiRateLimit(request, {}) > 0);
});
