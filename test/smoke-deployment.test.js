import test from 'node:test';
import assert from 'node:assert/strict';
import { smokeDeployment } from '../scripts/smoke-deployment.js';

const workerUrl = 'https://saktv.akuncadangans1tu.workers.dev';
const pagesUrl = 'https://akuncadangans1tu-beep.github.io/SAKTV/';
const pagesOrigin = 'https://akuncadangans1tu-beep.github.io';

function response(body, status = 200, headers = {}) {
  return new Response(body, { status, headers });
}

function mockDeployment({ aiEnabled = true, transcriptionEnabled = true, speechEnabled = true } = {}) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || 'GET';
    calls.push({ url, method, options });
    if (url.href === pagesUrl) return response('<!doctype html><html><head><title>SAKTV</title></head><body></body></html>');
    if (url.href === `${pagesUrl}api-config.js`) {
      return response(`window.SAKTV_API_BASE_URL = '${workerUrl}';`);
    }
    if (url.href === `${workerUrl}/api/capabilities`) {
      return Response.json({
        ai: { enabled: aiEnabled },
        audio: { transcription: transcriptionEnabled, speech: speechEnabled },
      }, { headers: { 'Access-Control-Allow-Origin': pagesOrigin } });
    }
    if (url.href === `${workerUrl}/api/audio/speech` && method === 'OPTIONS') {
      return response(null, 204, {
        'Access-Control-Allow-Origin': pagesOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
    }
    if (url.href === `${workerUrl}/api/audio/speech` && method === 'POST') {
      return Response.json({ error: 'Persetujuan diperlukan.' }, {
        status: 400,
        headers: { 'Access-Control-Allow-Origin': pagesOrigin },
      });
    }
    throw new Error(`Unexpected smoke-test request: ${method} ${url.href}`);
  };
  return { calls, fetchImpl };
}

test('deployment smoke test verifies Pages config, Worker CORS, capabilities, and no-consent guard only', async () => {
  const { calls, fetchImpl } = mockDeployment();
  const result = await smokeDeployment({ workerUrl, pagesUrl, fetchImpl, requireAi: true });
  assert.deepEqual(result, {
    pages: pagesUrl,
    worker: workerUrl,
    aiEnabled: true,
    transcriptionEnabled: true,
    speechEnabled: true,
  });
  assert.equal(calls.length, 5);
  const speechCall = calls.find(({ url, method }) => url.pathname === '/api/audio/speech' && method === 'POST');
  assert.deepEqual(JSON.parse(speechCall.options.body), { text: 'smoke test', consentToAI: false });
});

test('deployment smoke test passes core checks when optional AI is disabled, but strict mode still fails', async () => {
  const mock = mockDeployment({ aiEnabled: false, transcriptionEnabled: false, speechEnabled: false });
  const result = await smokeDeployment({ workerUrl, pagesUrl, fetchImpl: mock.fetchImpl });
  assert.equal(result.aiEnabled, false);
  assert.equal(result.transcriptionEnabled, false);
  assert.equal(result.speechEnabled, false);
  assert.equal(mock.calls.length, 5);

  await assert.rejects(
    smokeDeployment({
      workerUrl,
      pagesUrl,
      fetchImpl: mockDeployment({ aiEnabled: false }).fetchImpl,
      requireAi: true,
    }),
    /AI Worker Production belum aktif/i,
  );
});

test('deployment smoke test rejects a mismatched Pages origin before making requests', async () => {
  let calls = 0;
  await assert.rejects(
    smokeDeployment({
      workerUrl,
      pagesUrl: 'https://example.invalid/',
      fetchImpl: async () => { calls += 1; return response('unexpected'); },
    }),
    /Origin Pages tidak cocok/i,
  );
  assert.equal(calls, 0);
});
