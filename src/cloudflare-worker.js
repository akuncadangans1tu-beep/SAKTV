import { onRequestGet as getCapabilities } from '../functions/api/capabilities.js';
import { onRequestPost as postDiagnosis } from '../functions/api/diagnose.js';
import { onRequestPost as postMetadataSuggestion } from '../functions/api/metadata-suggestions.js';
import { onRequestPost as postRefresh } from '../functions/api/refresh.js';
import { onRequestPost as postAudioTranscription } from '../functions/api/audio/transcriptions.js';
import { onRequestPost as postAudioSpeech } from '../functions/api/audio/speech.js';
import { jsonResponse } from './pages-functions-shared.js';

const GITHUB_PAGES_ORIGIN = 'https://akuncadangans1tu-beep.github.io';

function methodNotAllowed(allowed) {
  return jsonResponse({ error: 'Metode tidak diizinkan.' }, 405, { Allow: allowed });
}

function withGithubPagesCors(response, request) {
  const origin = request.headers.get('Origin');
  if (origin !== GITHUB_PAGES_ORIGIN) return response;

  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', GITHUB_PAGES_ORIGIN);
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  headers.set('Access-Control-Expose-Headers', 'Retry-After');
  headers.set('Access-Control-Max-Age', '600');
  headers.set('Vary', 'Origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    const context = { request, env };
    const isApi = pathname.startsWith('/api/');

    if (isApi && request.method === 'OPTIONS') {
      return withGithubPagesCors(new Response(null, { status: 204 }), request);
    }

    let response;
    if (pathname === '/api/capabilities') {
      response = request.method === 'GET' ? await getCapabilities(context) : methodNotAllowed('GET');
    } else if (pathname === '/api/diagnose') {
      response = request.method === 'POST' ? await postDiagnosis(context) : methodNotAllowed('POST');
    } else if (pathname === '/api/metadata-suggestions') {
      response = request.method === 'POST' ? await postMetadataSuggestion(context) : methodNotAllowed('POST');
    } else if (pathname === '/api/audio/transcriptions') {
      response = request.method === 'POST' ? await postAudioTranscription(context) : methodNotAllowed('POST');
    } else if (pathname === '/api/audio/speech') {
      response = request.method === 'POST' ? await postAudioSpeech(context) : methodNotAllowed('POST');
    } else if (pathname === '/api/refresh') {
      response = request.method === 'POST' ? await postRefresh(context) : methodNotAllowed('POST');
    } else if (pathname === '/health') {
      response = request.method === 'GET'
        ? jsonResponse({ ok: true, name: 'SAKTV' })
        : methodNotAllowed('GET');
    } else {
      response = await env.ASSETS.fetch(request);
    }

    return isApi ? withGithubPagesCors(response, request) : response;
  },
};
