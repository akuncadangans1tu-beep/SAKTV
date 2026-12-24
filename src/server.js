import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiCapabilities, summarizeDiagnosis, suggestChannelMetadata } from './ai-assistant.js';
import { buildSupportReport, diagnoseChannel, sanitizeSupportInput } from '../public/diagnostics.js';
import { PUBLIC_DIR, refreshPlaylist } from './playlist.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number.parseInt(process.env.PORT || '4173', 10);
const HOST = process.env.HOST || '0.0.0.0';
const REFRESH_COOLDOWN_MS = Number.parseInt(process.env.REFRESH_COOLDOWN_MS || '120000', 10);
const REFRESH_TOKEN = process.env.REFRESH_TOKEN || '';
const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MAX = 5;
const aiRequestsByAddress = new Map();
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.m3u': 'audio/x-mpegurl; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

let lastRefreshAt = 0;
let refreshPromise = null;

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

async function sendFile(response, filePath, requestMethod = 'GET') {
  let fileStats;
  try {
    fileStats = await stat(filePath);
    if (!fileStats.isFile()) throw new Error('Not a file');
  } catch {
    sendJson(response, 404, { error: 'File tidak ditemukan.' });
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const isGeneratedData = ['channels.json', 'health-report.json', 'health-history.json', 'compatibility.json', 'indonesia.m3u'].includes(path.basename(filePath));
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
    'Content-Length': fileStats.size,
    'Cache-Control': isGeneratedData ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });

  if (requestMethod === 'HEAD') {
    response.end();
    return;
  }

  const content = await readFile(filePath);
  response.end(content);
}

async function readRequestBody(request, maxBytes = 4096) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request terlalu besar.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonBody(request, maxBytes = 8192) {
  const contentType = String(request.headers['content-type'] || '');
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    const error = new Error('Content-Type application/json diperlukan.');
    error.statusCode = 415;
    throw error;
  }
  const text = await readRequestBody(request, maxBytes);
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    const error = new Error('Body harus berupa JSON yang valid.');
    error.statusCode = 400;
    throw error;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const error = new Error('Body JSON harus berupa object.');
    error.statusCode = 400;
    throw error;
  }
  return body;
}

function aiRateLimit(request) {
  const address = request.socket?.remoteAddress || 'local';
  const now = Date.now();
  const recent = (aiRequestsByAddress.get(address) || []).filter((timestamp) => now - timestamp < AI_RATE_LIMIT_WINDOW_MS);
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

async function readHealthReport() {
  try {
    return JSON.parse(await readFile(path.join(PUBLIC_DIR, 'health-report.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Health report tidak dapat dibaca.');
  }
}

async function handleDiagnosis(request, response) {
  const body = await readJsonBody(request, 8 * 1024);
  const input = sanitizeSupportInput(body);
  if (!input.channel && !input.tvgId) {
    sendJson(response, 400, { error: 'Isi nama kanal atau tvg-id terlebih dahulu.' });
    return;
  }

  const healthReport = await readHealthReport();
  const diagnosis = diagnoseChannel(input, healthReport);
  let aiSummary = '';
  let aiStatus = input.consentToAI ? 'not-configured' : 'not-requested';
  if (input.consentToAI && aiCapabilities().enabled) {
    if (!diagnosis.aiEligible) {
      aiStatus = 'insufficient-data';
    } else {
      const retryAfterSeconds = aiRateLimit(request);
      if (retryAfterSeconds) {
        sendJson(response, 429, { error: 'Batas permintaan AI tercapai.', retryAfterSeconds, diagnosis });
        return;
      }
      try {
        aiSummary = await summarizeDiagnosis({
          profile: input,
          diagnosis,
          consentToAI: true,
        });
        aiStatus = 'generated';
      } catch {
        aiStatus = 'failed';
      }
    }
  }

  sendJson(response, 200, {
    diagnosis,
    supportReport: buildSupportReport(input, diagnosis),
    aiSummary,
    aiStatus,
  });
}

async function handleMetadataSuggestion(request, response) {
  const body = await readJsonBody(request, 4 * 1024);
  if (body.consentToAI !== true) {
    sendJson(response, 400, { error: 'Persetujuan pengiriman metadata ke AI diperlukan.' });
    return;
  }
  if (!aiCapabilities().enabled) {
    sendJson(response, 503, { error: 'Asisten AI belum dikonfigurasi pada server.' });
    return;
  }
  const retryAfterSeconds = aiRateLimit(request);
  if (retryAfterSeconds) {
    sendJson(response, 429, { error: 'Batas permintaan AI tercapai.', retryAfterSeconds });
    return;
  }
  try {
    const suggestion = await suggestChannelMetadata({ metadata: body.metadata, consentToAI: true });
    sendJson(response, 200, { suggestion, requiresHumanReview: true });
  } catch (error) {
    sendJson(response, 502, { error: error.message || 'Saran metadata gagal dibuat.' });
  }
}

async function handleRefresh(request, response) {
  if (REFRESH_TOKEN) {
    const suppliedToken = request.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
    if (suppliedToken !== REFRESH_TOKEN) {
      sendJson(response, 401, { error: 'Token sinkronisasi diperlukan.' });
      return;
    }
  }

  if (refreshPromise) {
    sendJson(response, 202, { message: 'Sinkronisasi sedang berjalan. Muat ulang sebentar lagi.' });
    return;
  }

  const waitMs = REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAt);
  if (waitMs > 0) {
    sendJson(response, 429, {
      error: 'Sumber baru saja disinkronkan.',
      retryAfterSeconds: Math.ceil(waitMs / 1000),
    });
    return;
  }

  try {
    // Set the lock before awaiting the body so concurrent requests cannot start duplicate fetches.
    refreshPromise = (async () => {
      await readRequestBody(request);
      return refreshPlaylist();
    })();
    const { catalog } = await refreshPromise;
    lastRefreshAt = Date.now();
    sendJson(response, 200, {
      message: 'Playlist berhasil diperbarui.',
      generatedAt: catalog.generatedAt,
      stats: catalog.stats,
      healthCheck: catalog.healthCheck,
      sources: catalog.sources,
    });
  } catch (error) {
    sendJson(response, 502, { error: error.message || 'Sinkronisasi gagal.' });
  } finally {
    refreshPromise = null;
  }
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url || '/', 'http://localhost');
  const pathname = decodeURIComponent(requestUrl.pathname);
  const method = request.method || 'GET';

  if (pathname === '/health') {
    sendJson(response, 200, { ok: true, name: 'SAKTV' });
    return;
  }

  if (pathname === '/api/refresh') {
    if (method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' });
      response.end('Method Not Allowed');
      return;
    }
    await handleRefresh(request, response);
    return;
  }

  if (pathname === '/api/capabilities') {
    if (method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' });
      response.end('Method Not Allowed');
      return;
    }
    sendJson(response, 200, { ai: aiCapabilities(), diagnosis: true, metadataSuggestions: aiCapabilities().enabled });
    return;
  }

  if (pathname === '/api/diagnose' || pathname === '/api/metadata-suggestions') {
    if (method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' });
      response.end('Method Not Allowed');
      return;
    }
    try {
      if (pathname === '/api/diagnose') await handleDiagnosis(request, response);
      else await handleMetadataSuggestion(request, response);
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.statusCode ? error.message : 'Permintaan diagnosis gagal.' });
    }
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD, POST' });
    response.end('Method Not Allowed');
    return;
  }

  if (pathname === '/api/data' || pathname === '/channels.json') {
    await sendFile(response, path.join(PUBLIC_DIR, 'channels.json'), method);
    return;
  }

  if (pathname === '/api/health-history') {
    await sendFile(response, path.join(PUBLIC_DIR, 'health-history.json'), method);
    return;
  }

  if (pathname === '/api/compatibility') {
    await sendFile(response, path.join(PUBLIC_DIR, 'compatibility.json'), method);
    return;
  }

  if (pathname === '/api/playlist.m3u' || pathname === '/indonesia.m3u' || pathname === '/playlist.m3u') {
    await sendFile(response, path.join(PUBLIC_DIR, 'indonesia.m3u'), method);
    return;
  }

  const requestedPath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(PUBLIC_DIR, `.${requestedPath}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(response, 403, { error: 'Path tidak diizinkan.' });
    return;
  }

  // Keep assets within the project tree if the page links to a future root-level file.
  if (filePath.startsWith(`${ROOT_DIR}${path.sep}`)) {
    await sendFile(response, filePath, method);
    return;
  }

  sendJson(response, 404, { error: 'Halaman tidak ditemukan.' });
}

export function createSaktvServer() {
  return createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error(error);
      if (!response.headersSent) sendJson(response, 500, { error: 'Terjadi kesalahan pada server.' });
      else response.destroy(error);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createSaktvServer();
  server.listen(PORT, HOST, () => {
    console.log(`SAKTV aktif di http://${HOST}:${PORT}`);
    if (REFRESH_TOKEN) console.log('Endpoint sinkronisasi dilindungi token.');
  });
}
