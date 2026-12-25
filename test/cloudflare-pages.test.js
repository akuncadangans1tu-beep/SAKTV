import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as getCapabilities } from '../functions/api/capabilities.js';
import { onRequestPost as postDiagnosis } from '../functions/api/diagnose.js';
import { onRequestPost as postMetadataSuggestion } from '../functions/api/metadata-suggestions.js';
import { onRequestPost as postRefresh } from '../functions/api/refresh.js';

const AI_ENVIRONMENT = {
  SAKTV_AI_ENDPOINT: 'https://openrouter.ai/api/v1/chat/completions',
  SAKTV_AI_MODEL: 'provider/model-slug',
  SAKTV_AI_API_KEY: 'cloudflare-secret-key',
};

function context(path, { method = 'GET', body, headers = {}, env = {} } = {}) {
  const requestHeaders = new Headers(headers);
  if (body !== undefined && !requestHeaders.has('content-type')) {
    requestHeaders.set('content-type', 'application/json');
  }
  const request = new Request(`https://saktv.pages.dev${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { request, env };
}

function healthAssets(report) {
  return {
    ASSETS: {
      fetch: async (request) => {
        assert.equal(new URL(request.url).pathname, '/health-report.json');
        return new Response(JSON.stringify(report), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };
}

function currentHealthReport() {
  return {
    available: [{
      name: 'Metro TV',
      tvgId: 'MetroTV.id',
      status: 'available',
      reason: 'Playlist HLS maju dan segmen terbaru terjangkau.',
      method: 'hls-stability-window',
      checkedAt: new Date().toISOString(),
      httpStatus: 200,
      sources: ['dhanytv'],
      sourceNames: ['DhanyTV'],
      url: 'https://media.example.test/live.m3u8?token=health-secret',
    }],
    unavailable: [],
  };
}

test('Cloudflare Pages capabilities only exposes AI enablement, never the API key', async () => {
  const response = getCapabilities({ env: AI_ENVIRONMENT });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ai.enabled, true);
  assert.equal(payload.ai.consentRequired, true);
  assert.equal(payload.metadataSuggestions, true);
  assert.equal(JSON.stringify(payload).includes('cloudflare-secret-key'), false);
});

test('Cloudflare Pages diagnosis reads the static health asset and returns a sanitized local report', async () => {
  const response = await postDiagnosis(context('/api/diagnose', {
    method: 'POST',
    env: healthAssets(currentHealthReport()),
    body: {
      channel: 'Metro TV',
      symptoms: 'Authorization: Bearer input-secret. Cookie: session=cookie-secret',
      consentToAI: false,
    },
  }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.aiStatus, 'not-requested');
  assert.equal(payload.diagnosis.category, 'probe_progressed');
  const serialized = JSON.stringify(payload);
  for (const secret of ['health-secret', 'input-secret', 'cookie-secret', 'media.example.test']) {
    assert.equal(serialized.includes(secret), false, `${secret} must not appear in the Pages API response`);
  }
});

test('Cloudflare Pages will not request AI without explicit consent or sufficient probe evidence', async () => {
  const noConsent = await postDiagnosis(context('/api/diagnose', {
    method: 'POST',
    env: { ...AI_ENVIRONMENT, ...healthAssets({ available: [], unavailable: [] }) },
    body: { channel: 'Unknown channel', consentToAI: false },
  }));
  assert.equal(noConsent.status, 200);
  assert.equal((await noConsent.json()).aiStatus, 'not-requested');

  const insufficient = await postDiagnosis(context('/api/diagnose', {
    method: 'POST',
    env: { ...AI_ENVIRONMENT, ...healthAssets({ available: [], unavailable: [] }) },
    body: { channel: 'Unknown channel', consentToAI: true },
  }));
  assert.equal(insufficient.status, 200);
  const payload = await insufficient.json();
  assert.equal(payload.aiSummary, '');
  assert.equal(payload.aiStatus, 'insufficient-data');
});

test('Cloudflare Pages metadata suggestions require one-request consent and refresh stays disabled', async () => {
  const missingConsent = await postMetadataSuggestion(context('/api/metadata-suggestions', {
    method: 'POST',
    env: AI_ENVIRONMENT,
    body: { metadata: { name: 'Metro TV' } },
  }));
  assert.equal(missingConsent.status, 400);
  assert.match((await missingConsent.json()).error, /persetujuan/i);

  const refresh = postRefresh(context('/api/refresh', { method: 'POST' }));
  assert.equal(refresh.status, 405);
  assert.match((await refresh.json()).error, /workflow GitHub Actions/i);
});

test('Cloudflare Pages JSON handlers reject invalid content type, null bodies, and oversized bodies', async () => {
  const wrongType = await postDiagnosis(context('/api/diagnose', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{"channel":"Metro TV"}',
  }));
  assert.equal(wrongType.status, 415);

  const nullBody = await postDiagnosis(context('/api/diagnose', { method: 'POST', body: 'null' }));
  assert.equal(nullBody.status, 400);

  const tooLarge = await postDiagnosis(context('/api/diagnose', {
    method: 'POST',
    body: { channel: 'Too large', symptoms: 'x'.repeat(9_000) },
  }));
  assert.equal(tooLarge.status, 413);
});
