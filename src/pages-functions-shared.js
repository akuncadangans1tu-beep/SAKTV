const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MAX = 5;
const aiRequestsByAddress = new Map();

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function readTextLimited(request, maxBytes) {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw httpError('Request terlalu besar.', 413);
  }
  if (!request.body) return '';

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw httpError('Request terlalu besar.', 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export async function readJsonBody(request, maxBytes = 8 * 1024) {
  const contentType = String(request.headers.get('content-type') || '');
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw httpError('Content-Type application/json diperlukan.', 415);
  }

  let body;
  try {
    body = JSON.parse(await readTextLimited(request, maxBytes) || '{}');
  } catch (error) {
    if (error.statusCode) throw error;
    throw httpError('Body harus berupa JSON yang valid.', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError('Body JSON harus berupa object.', 400);
  }
  return body;
}

function localAiRateLimit(request) {
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();
  const recent = (aiRequestsByAddress.get(address) || [])
    .filter((timestamp) => now - timestamp < AI_RATE_LIMIT_WINDOW_MS);
  if (recent.length >= AI_RATE_LIMIT_MAX) {
    return Math.max(1, Math.ceil((AI_RATE_LIMIT_WINDOW_MS - (now - recent[0])) / 1_000));
  }

  recent.push(now);
  aiRequestsByAddress.set(address, recent);
  if (aiRequestsByAddress.size > 1_000) {
    for (const [key, timestamps] of aiRequestsByAddress) {
      if (!timestamps.some((timestamp) => now - timestamp < AI_RATE_LIMIT_WINDOW_MS)) aiRequestsByAddress.delete(key);
    }
  }
  return 0;
}

export async function aiRateLimit(request, environment = {}) {
  const limiter = environment?.SAKTV_AI_RATE_LIMITER;
  if (typeof limiter?.limit !== 'function') return localAiRateLimit(request);

  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  let result;
  try {
    result = await limiter.limit({ key: address });
  } catch {
    throw httpError('Pembatasan permintaan AI sedang tidak tersedia.', 503);
  }
  if (typeof result?.success !== 'boolean') {
    throw httpError('Pembatasan permintaan AI sedang tidak tersedia.', 503);
  }
  return result.success ? 0 : Math.ceil(AI_RATE_LIMIT_WINDOW_MS / 1_000);
}

export async function readHealthReport(context) {
  const url = new URL('/health-report.json', context.request.url);
  const assetRequest = new Request(url, { method: 'GET', headers: { Accept: 'application/json' } });
  let response;

  try {
    if (typeof context.env?.ASSETS?.fetch === 'function') {
      response = await context.env.ASSETS.fetch(assetRequest);
    } else {
      // In Pages, this path is a static asset and does not match an /api/* Function.
      response = await fetch(assetRequest);
    }
  } catch {
    throw new Error('Health report tidak dapat dibaca.');
  }

  if (!response.ok) {
    if (response.status === 404) return {};
    throw new Error('Health report tidak dapat dibaca.');
  }

  try {
    const report = await response.json();
    return report && typeof report === 'object' && !Array.isArray(report) ? report : {};
  } catch {
    throw new Error('Health report bukan JSON yang valid.');
  }
}

export function errorResponse(error, fallbackMessage) {
  const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
  const message = status < 500 ? error.message : fallbackMessage;
  return jsonResponse({ error: message }, status);
}
