import test from 'node:test';
import assert from 'node:assert/strict';
import { audioCapabilities, synthesizeSpeech, transcribeAudio } from '../src/audio-assistant.js';

const environment = { SAKTV_AI_API_KEY: 'server-only-test-key' };

function audioBlob(content = 'sample audio') {
  return new Blob([content], { type: 'audio/webm' });
}

test('audio capabilities expose availability only and never the API key', () => {
  assert.deepEqual(audioCapabilities({}), {
    transcription: false,
    speech: false,
    consentRequired: true,
  });
  const capabilities = audioCapabilities(environment);
  assert.deepEqual(capabilities, {
    transcription: true,
    speech: true,
    consentRequired: true,
  });
  assert.equal(JSON.stringify(capabilities).includes(environment.SAKTV_AI_API_KEY), false);
  assert.deepEqual(audioCapabilities({
    ...environment,
    SAKTV_STT_MODEL: 'fish-audio/transcribe-2-pro',
    SAKTV_TTS_MODEL: 'fish-audio/s3-pro:free',
  }), {
    transcription: false,
    speech: true,
    consentRequired: true,
  });
});

test('transcription requires explicit consent and a configured server-side key', async () => {
  await assert.rejects(
    transcribeAudio({ file: audioBlob(), environment, consentToAI: false }),
    /persetujuan/i,
  );
  await assert.rejects(
    transcribeAudio({ file: audioBlob(), environment: {}, consentToAI: true }),
    /belum dikonfigurasi/i,
  );
});

test('transcription forwards a bounded audio file to Fish Audio via OpenRouter and returns only text', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, ...options };
    return Response.json({ text: '  Suara berhenti setelah dua puluh detik.  ' });
  };
  const result = await transcribeAudio({
    file: audioBlob(),
    consentToAI: true,
    environment,
    fetchImpl,
  });

  assert.equal(request.url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.Authorization, `Bearer ${environment.SAKTV_AI_API_KEY}`);
  assert.equal(request.headers['Content-Type'], 'application/json');
  const requestBody = JSON.parse(request.body);
  assert.equal(requestBody.model, 'fish-audio/transcribe-2-pro:free');
  assert.equal(requestBody.input_audio.format, 'webm');
  assert.equal(requestBody.response_format, 'json');
  assert.equal(atob(requestBody.input_audio.data), 'sample audio');
  assert.deepEqual(result, { text: 'Suara berhenti setelah dua puluh detik.' });
  assert.equal(JSON.stringify(result).includes(environment.SAKTV_AI_API_KEY), false);
});

test('audio endpoints refuse paid model overrides before contacting OpenRouter', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return Response.json({ text: 'unused' }); };
  await assert.rejects(
    transcribeAudio({
      file: audioBlob(),
      consentToAI: true,
      environment: { ...environment, SAKTV_STT_MODEL: 'fish-audio/transcribe-2-pro' },
      fetchImpl,
    }),
    (error) => error.statusCode === 503 && /:free/.test(error.message),
  );
  await assert.rejects(
    synthesizeSpeech({
      text: 'Halo',
      consentToAI: true,
      environment: { ...environment, SAKTV_TTS_MODEL: 'fish-audio/s3-pro' },
      fetchImpl,
    }),
    (error) => error.statusCode === 503 && /:free/.test(error.message),
  );
  assert.equal(calls, 0);
});

test('transcription rejects non-audio and oversized uploads before contacting the provider', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return Response.json({ text: 'unused' }); };
  await assert.rejects(
    transcribeAudio({ file: new Blob(['not audio'], { type: 'text/plain' }), consentToAI: true, environment, fetchImpl }),
    /format audio|bukan audio/i,
  );
  await assert.rejects(
    transcribeAudio({ file: new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'audio/webm' }), consentToAI: true, environment, fetchImpl }),
    /5 MB/i,
  );
  assert.equal(calls, 0);
});

test('speech synthesis requires explicit consent, limits text, and returns audio bytes', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, ...options };
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  };
  const result = await synthesizeSpeech({
    text: 'Halo, ini uji suara.',
    consentToAI: true,
    environment,
    fetchImpl,
  });

  assert.equal(request.url, 'https://openrouter.ai/api/v1/audio/speech');
  assert.equal(request.headers.Authorization, `Bearer ${environment.SAKTV_AI_API_KEY}`);
  assert.deepEqual(JSON.parse(request.body), {
    model: 'fish-audio/s3-pro:free',
    input: 'Halo, ini uji suara.',
    response_format: 'mp3',
  });
  assert.equal(result.contentType, 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(result.audio)], [1, 2, 3]);

  await assert.rejects(
    synthesizeSpeech({ text: 'Halo', consentToAI: false, environment, fetchImpl }),
    /persetujuan/i,
  );
  await assert.rejects(
    synthesizeSpeech({ text: 'a'.repeat(2_001), consentToAI: true, environment, fetchImpl }),
    /2.000 karakter/i,
  );
});

test('audio provider 429 errors are surfaced without exposing provider payloads', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: { message: 'provider secret detail' } }), { status: 429 });
  await assert.rejects(
    transcribeAudio({ file: audioBlob(), consentToAI: true, environment, fetchImpl }),
    (error) => error.statusCode === 429 && /HTTP 429/.test(error.message) && !error.message.includes('provider secret detail'),
  );
});
