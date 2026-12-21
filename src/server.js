import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_DIR, refreshPlaylist } from './playlist.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number.parseInt(process.env.PORT || '4173', 10);
const HOST = process.env.HOST || '0.0.0.0';
const REFRESH_COOLDOWN_MS = Number.parseInt(process.env.REFRESH_COOLDOWN_MS || '120000', 10);
const REFRESH_TOKEN = process.env.REFRESH_TOKEN || '';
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
  const isGeneratedData = ['channels.json', 'health-report.json', 'indonesia.m3u'].includes(path.basename(filePath));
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
    if (size > maxBytes) throw new Error('Request terlalu besar.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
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

  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD, POST' });
    response.end('Method Not Allowed');
    return;
  }

  if (pathname === '/api/data' || pathname === '/channels.json') {
    await sendFile(response, path.join(PUBLIC_DIR, 'channels.json'), method);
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

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent) sendJson(response, 500, { error: 'Terjadi kesalahan pada server.' });
    else response.destroy(error);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`SAKTV aktif di http://${HOST}:${PORT}`);
  if (REFRESH_TOKEN) console.log('Endpoint sinkronisasi dilindungi token.');
});
