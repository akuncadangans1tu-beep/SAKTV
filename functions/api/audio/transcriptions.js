import { transcribeAudio } from '../../../src/audio-assistant.js';
import {
  aiRateLimit,
  errorResponse,
  jsonResponse,
} from '../../../src/pages-functions-shared.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024;

function requestError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function readMultipartForm(request) {
  if (!request.body) throw requestError('Rekaman audio tidak ditemukan.', 400);
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw requestError('Ukuran rekaman terlalu besar (maksimal 5 MB).', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const headers = new Headers(request.headers);
  headers.delete('Content-Length');
  const bufferedRequest = new Request(request.url, { method: 'POST', headers, body });
  try {
    return await bufferedRequest.formData();
  } catch {
    throw requestError('Form rekaman tidak valid.', 400);
  }
}

export async function onRequestPost(context) {
  try {
    const contentType = String(context.request.headers.get('content-type') || '');
    if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
      return jsonResponse({ error: 'Kirim rekaman sebagai multipart/form-data.' }, 415);
    }
    const contentLength = Number(context.request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: 'Ukuran rekaman terlalu besar (maksimal 5 MB).' }, 413);
    }

    const retryAfterSeconds = await aiRateLimit(context.request, context.env);
    if (retryAfterSeconds) {
      return jsonResponse({ error: 'Batas permintaan AI tercapai.', retryAfterSeconds }, 429, {
        'Retry-After': String(retryAfterSeconds),
      });
    }

    const form = await readMultipartForm(context.request);
    if (form.get('consentToAI') !== 'true') {
      return jsonResponse({ error: 'Persetujuan pengiriman rekaman ke layanan transkripsi diperlukan.' }, 400);
    }
    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') {
      return jsonResponse({ error: 'Rekaman audio tidak ditemukan.' }, 400);
    }
    if (file.size > MAX_FILE_BYTES) {
      return jsonResponse({ error: 'Ukuran rekaman terlalu besar (maksimal 5 MB).' }, 413);
    }

    const result = await transcribeAudio({ file, consentToAI: true, environment: context.env });
    return jsonResponse(result);
  } catch (error) {
    if (error.statusCode) return errorResponse(error, 'Transkripsi gagal dibuat.');
    return jsonResponse({ error: 'Transkripsi gagal dibuat.' }, 502);
  }
}
