import { suggestChannelMetadata, aiCapabilities } from '../../src/ai-assistant.js';
import {
  aiRateLimit,
  errorResponse,
  jsonResponse,
  readJsonBody,
} from '../../src/pages-functions-shared.js';

export async function onRequestPost(context) {
  try {
    const body = await readJsonBody(context.request, 4 * 1024);
    if (body.consentToAI !== true) {
      return jsonResponse({ error: 'Persetujuan pengiriman metadata ke AI diperlukan.' }, 400);
    }
    if (!aiCapabilities(context.env).enabled) {
      return jsonResponse({ error: 'Asisten AI belum dikonfigurasi pada server.' }, 503);
    }

    const retryAfterSeconds = await aiRateLimit(context.request, context.env);
    if (retryAfterSeconds) {
      return jsonResponse({ error: 'Batas permintaan AI tercapai.', retryAfterSeconds }, 429, {
        'Retry-After': String(retryAfterSeconds),
      });
    }

    const suggestion = await suggestChannelMetadata({
      metadata: body.metadata,
      consentToAI: true,
      environment: context.env,
    });
    return jsonResponse({ suggestion, requiresHumanReview: true });
  } catch (error) {
    if (error.statusCode) return errorResponse(error, 'Saran metadata gagal dibuat.');
    return jsonResponse({ error: error.message || 'Saran metadata gagal dibuat.' }, 502);
  }
}
