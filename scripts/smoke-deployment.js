import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const DEFAULT_WORKER_URL = 'https://saktv.akuncadangans1tu.workers.dev';
const DEFAULT_PAGES_URL = 'https://akuncadangans1tu-beep.github.io/SAKTV/';
const PAGES_ORIGIN = 'https://akuncadangans1tu-beep.github.io';

function httpsUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} harus berupa URL HTTPS yang valid.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} harus berupa URL HTTPS tanpa kredensial, query, atau fragment.`);
  }
  return url;
}

async function fetchEventuallyOk(fetchImpl, input, options, label, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(input, options);
      if (response.ok) return response;
      lastError = new Error(`${label} gagal dengan HTTP ${response.status}.`);
    } catch (error) {
      lastError = error;
    }
    if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  throw lastError || new Error(`${label} belum bisa diakses setelah beberapa percobaan.`);
}

export async function smokeDeployment({
  workerUrl = DEFAULT_WORKER_URL,
  pagesUrl = DEFAULT_PAGES_URL,
  fetchImpl = globalThis.fetch,
  requireAi = false,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch API tidak tersedia.');
  const workerBase = httpsUrl(workerUrl, 'URL Worker');
  const pagesBase = httpsUrl(pagesUrl, 'URL GitHub Pages');
  if (workerBase.pathname !== '/') throw new Error('URL Worker harus berupa origin tanpa path.');
  if (pagesBase.origin !== PAGES_ORIGIN) throw new Error(`Origin Pages tidak cocok dengan allowlist ${PAGES_ORIGIN}.`);
  if (!pagesBase.pathname.endsWith('/')) pagesBase.pathname += '/';

  const pageResponse = await fetchEventuallyOk(fetchImpl, pagesBase, { headers: { Accept: 'text/html' } }, 'Dashboard GitHub Pages');
  const pageHtml = await pageResponse.text();
  assert.match(pageHtml, /<html\b/i, 'GitHub Pages harus mengirim dokumen HTML.');
  assert.match(pageHtml, /SAKTV/i, 'Halaman yang dipublikasikan harus benar-benar merupakan dashboard SAKTV.');
  const configResponse = await fetchEventuallyOk(fetchImpl, new URL('api-config.js', pagesBase), undefined, 'Konfigurasi API publik');
  const publicConfig = await configResponse.text();
  assert.ok(publicConfig.includes(workerBase.origin), 'GitHub Pages harus menunjuk ke origin Worker yang dikonfigurasi.');
  assert.doesNotMatch(publicConfig, /(?:sk-or-v1-|SAKTV_AI_API_KEY\s*=)/i, 'File konfigurasi publik tidak boleh berisi API key.');

  const capabilitiesResponse = await fetchEventuallyOk(fetchImpl, new URL('/api/capabilities', workerBase), {
    headers: { Origin: pagesBase.origin, Accept: 'application/json' },
  }, 'Worker capabilities');
  assert.equal(capabilitiesResponse.headers.get('access-control-allow-origin'), pagesBase.origin, 'CORS Worker harus mengizinkan origin Pages yang tepat.');
  const capabilities = await capabilitiesResponse.json();
  assert.equal(typeof capabilities.ai?.enabled, 'boolean');
  assert.equal(typeof capabilities.audio?.transcription, 'boolean');
  assert.equal(typeof capabilities.audio?.speech, 'boolean');
  assert.doesNotMatch(JSON.stringify(capabilities), /(?:sk-or-v1-|SAKTV_AI_API_KEY\s*=)/i, 'Capabilities tidak boleh membocorkan secret.');
  if (requireAi) {
    assert.equal(capabilities.ai.enabled, true, 'AI Worker Production belum aktif; periksa endpoint/model dan secret SAKTV_AI_API_KEY di environment Production.');
    assert.equal(capabilities.audio.transcription, true, 'STT Worker Production belum aktif; periksa secret SAKTV_AI_API_KEY dan model berakhiran :free.');
    assert.equal(capabilities.audio.speech, true, 'TTS Worker Production belum aktif; periksa secret SAKTV_AI_API_KEY dan model berakhiran :free.');
  }

  const preflight = await fetchImpl(new URL('/api/audio/speech', workerBase), {
    method: 'OPTIONS',
    headers: {
      Origin: pagesBase.origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204, 'Preflight audio harus dijawab tanpa memanggil provider.');
  assert.equal(preflight.headers.get('access-control-allow-origin'), pagesBase.origin);
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /POST/i);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /content-type/i);

  const noConsent = await fetchImpl(new URL('/api/audio/speech', workerBase), {
    method: 'POST',
    headers: { Origin: pagesBase.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'smoke test', consentToAI: false }),
  });
  assert.equal(noConsent.status, 400, 'Speech route harus menolak request tanpa persetujuan dan tidak memanggil provider.');
  assert.equal(noConsent.headers.get('access-control-allow-origin'), pagesBase.origin);

  return {
    pages: pageResponse.url || pagesBase.href,
    worker: workerBase.origin,
    aiEnabled: capabilities.ai.enabled,
    transcriptionEnabled: capabilities.audio.transcription,
    speechEnabled: capabilities.audio.speech,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  smokeDeployment({
    workerUrl: process.env.SAKTV_SMOKE_WORKER_URL || DEFAULT_WORKER_URL,
    pagesUrl: process.env.SAKTV_SMOKE_PAGES_URL || DEFAULT_PAGES_URL,
    requireAi: process.env.SAKTV_SMOKE_REQUIRE_AI === 'true',
  }).then((result) => {
    console.log('Smoke test deployment lulus (tanpa memanggil provider AI/audio).');
    const disabled = [
      !result.aiEnabled && 'AI teks',
      !result.transcriptionEnabled && 'transkripsi',
      !result.speechEnabled && 'sintesis suara',
    ].filter(Boolean);
    if (disabled.length) {
      console.warn(`Peringatan: Worker melaporkan fitur nonaktif: ${disabled.join(', ')}. Pemeriksaan integrasi lulus, tetapi fitur tersebut belum tersedia.`);
    }
    console.log(JSON.stringify(result, null, 2));
  }).catch((error) => {
    console.error(`Smoke test deployment gagal: ${error.message}`);
    process.exitCode = 1;
  });
}
