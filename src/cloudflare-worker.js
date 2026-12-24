import { onRequestGet as getCapabilities } from '../functions/api/capabilities.js';
import { onRequestPost as postDiagnosis } from '../functions/api/diagnose.js';
import { onRequestPost as postMetadataSuggestion } from '../functions/api/metadata-suggestions.js';
import { onRequestPost as postRefresh } from '../functions/api/refresh.js';
import { jsonResponse } from './pages-functions-shared.js';

function methodNotAllowed(allowed) {
  return jsonResponse({ error: 'Metode tidak diizinkan.' }, 405, { Allow: allowed });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    const context = { request, env };

    if (pathname === '/api/capabilities') {
      return request.method === 'GET' ? getCapabilities(context) : methodNotAllowed('GET');
    }
    if (pathname === '/api/diagnose') {
      return request.method === 'POST' ? postDiagnosis(context) : methodNotAllowed('POST');
    }
    if (pathname === '/api/metadata-suggestions') {
      return request.method === 'POST' ? postMetadataSuggestion(context) : methodNotAllowed('POST');
    }
    if (pathname === '/api/refresh') {
      return request.method === 'POST' ? postRefresh(context) : methodNotAllowed('POST');
    }
    if (pathname === '/health') {
      return request.method === 'GET'
        ? jsonResponse({ ok: true, name: 'SAKTV' })
        : methodNotAllowed('GET');
    }

    return env.ASSETS.fetch(request);
  },
};
