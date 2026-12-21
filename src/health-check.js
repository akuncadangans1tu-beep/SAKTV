import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const HEALTH_CHECK_METHOD = 'HTTP GET; HLS playlist and first media segment, or first bytes for direct streams';
export const DEFAULT_HEALTH_CHECK_CONCURRENCY = 8;
export const DEFAULT_HEALTH_CHECK_PER_HOST_CONCURRENCY = 2;
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 8_000;

const MAX_REDIRECTS = 5;
const MAX_HLS_DEPTH = 3;
const MAX_PLAYLIST_BYTES = 512 * 1024;
const MAX_DIRECT_BYTES = 16 * 1024;
const MAX_SEGMENT_BYTES = 1_024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);
const BLOCKED_REQUEST_HEADERS = new Set([
  'accept-encoding',
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const IPV4_BLOCKED_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([network, prefix]) => [ipv4ToNumber(network), prefix]);

class ProbeError extends Error {
  constructor(reason, { httpStatus, code } = {}) {
    super(reason);
    this.name = 'ProbeError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

function ipv4ToNumber(address) {
  return address.split('.').reduce((value, octet) => ((value << 8) | Number(octet)) >>> 0, 0);
}

function isPublicIpv4(address) {
  const value = ipv4ToNumber(address);
  return !IPV4_BLOCKED_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (network & mask);
  });
}

function ipv6Groups(address) {
  let value = address.toLowerCase().split('%')[0];
  const dottedTail = value.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedTail) {
    const octets = dottedTail[1].split('.').map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, value.length - dottedTail[1].length)}${high}:${low}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const gap = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (gap < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array(gap).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => Number.parseInt(group, 16));
}

function isPublicIpv6(address) {
  const groups = ipv6Groups(address);
  if (!groups) return false;

  // Only global-unicast IPv6 is accepted. This excludes loopback, link-local,
  // unique-local, multicast, IPv4-mapped, and other non-routable address space.
  if ((groups[0] & 0xe000) !== 0x2000) return false;
  if (groups[0] === 0x2001 && groups[1] <= 0x01ff) return false; // IETF special-purpose space.
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false; // Documentation range.
  if (groups[0] === 0x2002) return false; // 6to4 embeds an IPv4 destination.
  return true;
}

function isPublicAddress(address) {
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version === 6) return isPublicIpv6(address);
  return false;
}

function normalizedHostname(url) {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
}

async function lookupWithAbort(hostname, lookupFn, context) {
  const remainingMs = Math.ceil(context.deadline - Date.now());
  if (remainingMs <= 0 || context.signal.aborted) {
    throw new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' });
  }

  let onAbort;
  let timer;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' }));
    context.signal.addEventListener('abort', onAbort, { once: true });
  });
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' })), remainingMs);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => lookupFn(hostname, { all: true, verbatim: true })),
      aborted,
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener('abort', onAbort);
  }
}

async function assertPublicHttpUrl(rawUrl, context) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ProbeError('URL tidak valid.');
  }

  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new ProbeError('Hanya URL HTTP/HTTPS publik yang dapat diperiksa.');
  }

  const hostname = normalizedHostname(url);
  if (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
  ) {
    throw new ProbeError('Host lokal atau privat tidak diperiksa.');
  }

  const literalVersion = isIP(hostname);
  if (literalVersion) {
    if (!isPublicAddress(hostname)) throw new ProbeError('Alamat tujuan bukan IP publik.');
    return url;
  }

  let addresses;
  try {
    addresses = await lookupWithAbort(hostname, context.lookupFn, context);
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    const code = error?.code;
    throw new ProbeError(code ? `DNS gagal (${code}).` : 'DNS gagal.');
  }

  if (!Array.isArray(addresses) || addresses.length === 0) throw new ProbeError('DNS tidak mengembalikan alamat IP.');
  if (addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new ProbeError('Host mengarah ke alamat IP privat atau khusus.');
  }

  return url;
}

function safeHeaderName(value) {
  const name = String(value || '').trim().toLowerCase();
  if (!name || BLOCKED_REQUEST_HEADERS.has(name) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) return '';
  return name;
}

function setRequestHeader(headers, name, value) {
  const safeName = safeHeaderName(name);
  if (!safeName || value === undefined || value === null) return;
  try {
    headers.set(safeName, String(value));
  } catch {
    // Ignore malformed upstream header values; they must not prevent other probes.
  }
}

function headersForChannel(options = []) {
  const headers = new Headers({
    'user-agent': 'Mozilla/5.0 (compatible; SAKTV-health-check/1.0)',
  });

  for (const option of options) {
    if (typeof option !== 'string') continue;
    if (option.startsWith('#EXTVLCOPT:')) {
      const value = option.slice('#EXTVLCOPT:'.length);
      const separator = value.indexOf('=');
      if (separator < 1) continue;
      const optionName = value.slice(0, separator).trim().toLowerCase();
      const headerName = optionName.startsWith('http-') ? optionName.slice(5) : optionName;
      const normalizedName = headerName === 'referrer' ? 'referer' : headerName;
      setRequestHeader(headers, normalizedName, value.slice(separator + 1));
      continue;
    }

    if (!option.startsWith('#EXTHTTP:')) continue;
    try {
      const extraHeaders = JSON.parse(option.slice('#EXTHTTP:'.length));
      if (!extraHeaders || typeof extraHeaders !== 'object' || Array.isArray(extraHeaders)) continue;
      for (const [name, value] of Object.entries(extraHeaders)) {
        const normalizedName = name.toLowerCase() === 'referrer' ? 'referer' : name;
        if (typeof value === 'string' || typeof value === 'number') {
          setRequestHeader(headers, normalizedName, value);
        }
      }
    } catch {
      // A malformed optional header must not stop availability checks.
    }
  }

  return headers;
}

function isPlaylistUrl(rawUrl) {
  try {
    return /\.(?:m3u8?|m3u)(?:$|\/)/i.test(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

function isPlaylistContentType(contentType) {
  return /(?:mpegurl|mpeg-url|vnd\.apple\.mpegurl)/i.test(contentType || '');
}

function isHtmlResponse(contentType, bytes) {
  if (/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType || '')) return true;
  const preview = bytes.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return preview.startsWith('<!doctype html') || preview.startsWith('<html') || preview.startsWith('<head') || preview.startsWith('<body');
}

function beginsWithPlaylist(bytes) {
  return bytes.subarray(0, 256).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U');
}

function isTextPayload(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 512));
  if (!sample.length || sample.includes(0)) return false;
  let printable = 0;
  for (const byte of sample) {
    if ((byte >= 0x20 && byte <= 0x7e) || byte === 0x09 || byte === 0x0a || byte === 0x0d) printable += 1;
  }
  return printable / sample.length > 0.9;
}

function hasTransportStreamSync(bytes) {
  if (bytes[0] !== 0x47 || bytes.length < 188) return false;
  return bytes.length < 376 || bytes[188] === 0x47;
}

function parseHlsUri(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim());
  if (!lines.some((line) => line === '#EXTM3U')) return null;

  const nextUri = (start) => {
    for (let index = start; index < lines.length; index += 1) {
      if (!lines[index] || lines[index].startsWith('#')) continue;
      return lines[index];
    }
    return '';
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const uri = nextUri(index + 1);
      if (uri) return { uri, kind: 'playlist' };
    }
    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      const match = line.match(/\bURI="([^"]+)"/i);
      if (match) return { uri: match[1], kind: 'playlist' };
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-PART:') || line.startsWith('#EXT-X-PRELOAD-HINT:TYPE=PART')) {
      const match = line.match(/\bURI="([^"]+)"/i);
      if (match) return { uri: match[1], kind: 'segment' };
    }
    if (line.startsWith('#EXTINF:')) {
      const uri = nextUri(index + 1);
      if (uri) return { uri, kind: 'segment' };
    }
  }

  return null;
}

async function readResponseBytes(response, limit) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let complete = false;

  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      const chunk = Buffer.from(value);
      const remaining = limit - total;
      const accepted = chunk.subarray(0, remaining);
      if (accepted.length) {
        chunks.push(accepted);
        total += accepted.length;
      }
      if (accepted.length < chunk.length || total >= limit) break;
    }
  } finally {
    if (!complete) {
      try {
        await reader.cancel();
      } catch {
        // Closing a stream is best effort after the probe has enough bytes.
      }
    }
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

async function cancelBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Redirect/error responses are discarded; cancellation is best effort.
  }
}

function makeFetchHeaders(headers, { range = false } = {}) {
  const output = new Headers(headers);
  if (range) output.set('range', 'bytes=0-1023');
  return output;
}

async function fetchWithRedirects(rawUrl, headers, context, { range = false } = {}) {
  let currentUrl = rawUrl;
  let currentHeaders = new Headers(headers);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const parsedUrl = await assertPublicHttpUrl(currentUrl, context);
    let response;
    try {
      response = await context.fetchImpl(parsedUrl.href, {
        method: 'GET',
        headers: makeFetchHeaders(currentHeaders, { range }),
        redirect: 'manual',
        signal: context.signal,
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /TIMEOUT/i.test(error?.code || '')) {
        throw new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' });
      }
      const code = error?.cause?.code || error?.code;
      throw new ProbeError(code ? `Koneksi gagal (${code}).` : 'Koneksi gagal.');
    }

    context.httpStatuses.push(response.status);
    if (!REDIRECT_STATUSES.has(response.status)) {
      return {
        response,
        finalUrl: response.url || parsedUrl.href,
        requestHeaders: currentHeaders,
      };
    }

    const location = response.headers.get('location');
    await cancelBody(response);
    if (!location) throw new ProbeError(`Redirect HTTP ${response.status} tidak memiliki tujuan.`, { httpStatus: response.status });
    if (redirects === MAX_REDIRECTS) throw new ProbeError('Terlalu banyak redirect.', { httpStatus: response.status });

    let nextUrl;
    try {
      nextUrl = new URL(location, parsedUrl);
    } catch {
      throw new ProbeError('Tujuan redirect tidak valid.', { httpStatus: response.status });
    }
    if (parsedUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
      throw new ProbeError('Redirect menurunkan koneksi HTTPS ke HTTP.', { httpStatus: response.status });
    }
    if (parsedUrl.origin !== nextUrl.origin) {
      for (const header of SENSITIVE_REDIRECT_HEADERS) currentHeaders.delete(header);
    }
    currentUrl = nextUrl.href;
  }

  throw new ProbeError('Terlalu banyak redirect.');
}

function isLikelyMedia(contentType, bytes) {
  if (!bytes.length || isHtmlResponse(contentType, bytes) || isTextPayload(bytes)) return false;
  if (/^(?:video|audio)\//i.test(contentType)) return true;
  if (/^(?:application\/(?:octet-stream|x-octet-stream|mp2t|mp4|vnd\.apple\.mpegurl)|binary\/octet-stream)$/i.test(contentType)) return true;
  if (hasTransportStreamSync(bytes)) return true;
  if (bytes.length >= 8 && ['ftyp', 'styp'].includes(bytes.subarray(4, 8).toString('ascii'))) return true;
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3' || bytes.subarray(0, 4).toString('ascii') === 'OggS') return true;
  if (/^(?:text\/|application\/(?:json|xml|javascript)|image\/)/i.test(contentType)) return false;
  if (!contentType && bytes.some((byte) => byte === 0)) return true;
  return false;
}

function statusReason(response) {
  const label = response.statusText ? ` ${response.statusText}` : '';
  return `HTTP ${response.status}${label}`;
}

async function inspectUrl(rawUrl, headers, context, { depth = 0, expectedSegment = false, seen = new Set() } = {}) {
  if (depth > MAX_HLS_DEPTH) throw new ProbeError('Playlist HLS terlalu dalam untuk diperiksa.');
  const { response, finalUrl, requestHeaders } = await fetchWithRedirects(rawUrl, headers, context, { range: expectedSegment });

  if (!response.ok) {
    await cancelBody(response);
    throw new ProbeError(statusReason(response), { httpStatus: response.status });
  }

  const contentType = response.headers.get('content-type') || '';
  const playlistHint = isPlaylistUrl(finalUrl) || isPlaylistContentType(contentType);
  const bytes = await readResponseBytes(response, playlistHint ? MAX_PLAYLIST_BYTES : expectedSegment ? MAX_SEGMENT_BYTES : MAX_DIRECT_BYTES);
  if (!bytes.length) throw new ProbeError('Respons stream kosong.', { httpStatus: response.status });

  const playlistBody = beginsWithPlaylist(bytes);
  if (playlistHint || playlistBody) {
    if (!playlistBody) throw new ProbeError('Respons HLS tidak berisi playlist #EXTM3U.', { httpStatus: response.status });
    const finalKey = new URL(finalUrl).href;
    if (seen.has(finalKey)) throw new ProbeError('Terjadi loop playlist HLS.', { httpStatus: response.status });
    const nextSeen = new Set(seen).add(finalKey);
    const next = parseHlsUri(bytes.toString('utf8'));
    if (!next) throw new ProbeError('Playlist HLS tidak memiliki varian atau segmen media.', { httpStatus: response.status });

    let childUrl;
    try {
      childUrl = new URL(next.uri, finalUrl).href;
    } catch {
      throw new ProbeError('URI di dalam playlist HLS tidak valid.', { httpStatus: response.status });
    }

    const childHeaders = new Headers(requestHeaders);
    if (new URL(finalUrl).origin !== new URL(childUrl).origin) {
      for (const header of SENSITIVE_REDIRECT_HEADERS) childHeaders.delete(header);
    }
    const childResult = await inspectUrl(childUrl, childHeaders, context, {
      depth: depth + 1,
      expectedSegment: next.kind === 'segment',
      seen: nextSeen,
    });
    return {
      method: 'hls-first-segment',
      httpStatus: childResult.httpStatus,
      finalUrl: childResult.finalUrl,
    };
  }

  if (!isLikelyMedia(contentType, bytes)) {
    const detail = contentType ? ` (${contentType.split(';')[0]})` : '';
    throw new ProbeError(`Respons bukan data media${detail}.`, { httpStatus: response.status });
  }

  return {
    method: expectedSegment ? 'hls-first-segment' : 'direct-stream-bytes',
    httpStatus: response.status,
    finalUrl,
  };
}

function failureReason(error) {
  if (error instanceof ProbeError) return error.message;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'Waktu tunggu pemeriksaan habis.';
  const code = error?.cause?.code || error?.code;
  return code ? `Pemeriksaan gagal (${code}).` : 'Pemeriksaan gagal.';
}

function safeTimeout(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
  return Math.max(500, Math.min(Math.floor(number), 60_000));
}

function safeConcurrency(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_HEALTH_CHECK_CONCURRENCY;
  return Math.max(1, Math.min(Math.floor(number), 32));
}

export async function checkStream(channel, options = {}) {
  const checkedAt = options.checkedAt || new Date().toISOString();
  const timeoutMs = safeTimeout(options.timeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const lookupFn = options.lookupFn || dnsLookup;
  const url = typeof channel?.url === 'string' ? channel.url : '';
  const baseResult = {
    id: channel?.id || url,
    name: channel?.name || 'Tanpa nama',
    url,
    checkedAt,
    method: '',
    httpStatus: null,
    requestCount: 0,
  };

  if (typeof fetchImpl !== 'function') {
    return { ...baseResult, status: 'unavailable', reason: 'Fetch API tidak tersedia.' };
  }

  const context = {
    fetchImpl,
    lookupFn,
    timeoutMs,
    deadline: Date.now() + timeoutMs,
    signal: AbortSignal.timeout(timeoutMs),
    httpStatuses: [],
  };

  try {
    const result = await inspectUrl(url, headersForChannel(channel?.options), context);
    return {
      ...baseResult,
      status: 'available',
      reason: result.method === 'hls-first-segment'
        ? 'Playlist HLS dan segmen pertama terjangkau.'
        : 'Byte awal stream langsung terjangkau.',
      method: result.method,
      httpStatus: result.httpStatus,
      requestCount: context.httpStatuses.length,
    };
  } catch (error) {
    return {
      ...baseResult,
      status: 'unavailable',
      reason: failureReason(error),
      httpStatus: error?.httpStatus ?? context.httpStatuses.at(-1) ?? null,
      requestCount: context.httpStatuses.length,
    };
  }
}

export async function checkStreams(channels, options = {}) {
  const entries = Array.isArray(channels) ? channels : [];
  if (!entries.length) return [];

  const concurrency = safeConcurrency(options.concurrency ?? DEFAULT_HEALTH_CHECK_CONCURRENCY);
  const perHostConcurrency = safeConcurrency(
    options.perHostConcurrency ?? DEFAULT_HEALTH_CHECK_PER_HOST_CONCURRENCY,
  );
  const results = new Array(entries.length);
  const pending = entries.map((channel, index) => {
    let host = '';
    try {
      host = new URL(channel?.url).hostname.toLowerCase();
    } catch {
      host = `invalid-url-${index}`;
    }
    return { channel, index, host };
  });
  const active = new Set();
  const activeByHost = new Map();

  while (pending.length || active.size) {
    while (active.size < concurrency) {
      const taskIndex = pending.findIndex((task) => (activeByHost.get(task.host) || 0) < perHostConcurrency);
      if (taskIndex < 0) break;
      const [{ channel, index, host }] = pending.splice(taskIndex, 1);
      activeByHost.set(host, (activeByHost.get(host) || 0) + 1);

      let taskPromise;
      taskPromise = checkStream(channel, options)
        .then((result) => {
          results[index] = result;
        }, () => {
          results[index] = {
            id: channel?.id || channel?.url || '',
            name: channel?.name || 'Tanpa nama',
            url: channel?.url || '',
            checkedAt: options.checkedAt || new Date().toISOString(),
            status: 'unavailable',
            reason: 'Pemeriksaan gagal.',
            method: '',
            httpStatus: null,
            requestCount: 0,
          };
        })
        .finally(() => {
          active.delete(taskPromise);
          const hostCount = activeByHost.get(host) || 1;
          if (hostCount <= 1) activeByHost.delete(host);
          else activeByHost.set(host, hostCount - 1);
        });
      active.add(taskPromise);
    }

    if (active.size) await Promise.race(active);
  }

  return results;
}
