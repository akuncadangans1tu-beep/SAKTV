import { synthesizeSpeech } from '../../../src/audio-assistant.js';
import {
  aiRateLimit,
  errorResponse,
  jsonResponse,
  readJsonBody,
} from '../../../src/pages-functions-shared.js';

export async function onRequestPost(context) {
  try {
    const body = await readJsonBody(context.request, 8 * 1024);
    if (body.consentToAI !== true) {
      return jsonResponse({ error: 'Persetujuan untuk mengirim teks ke layanan suara diperlukan.' }, 400);
    }
    if (typeof body.text !== 'string') {
      return jsonResponse({ error: 'Teks untuk dibacakan tidak valid.' }, 400);
    }
    const retryAfterSeconds = await aiRateLimit(context.request, context.env);
    if (retryAfterSeconds) {
      return jsonResponse({ error: 'Batas permintaan AI tercapai.', retryAfterSeconds }, 429, {
        'Retry-After': String(retryAfterSeconds),
      });
    }

    const result = await synthesizeSpeech({
      text: body.text,
      consentToAI: true,
      environment: context.env,
    });
    return new Response(result.audio, {
      status: 200,
      headers: {
        'Content-Type': result.contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline; filename="saktv-speech.mp3"',
      },
    });
  } catch (error) {
    if (error.statusCode) return errorResponse(error, 'Sintesis suara gagal.');
    return jsonResponse({ error: 'Sintesis suara gagal.' }, 502);
  }
}
