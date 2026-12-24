import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const HEALTH_CHECK_METHOD = 'HTTP GET; repeated HLS playlist progress/segment around 25 seconds, or sustained direct-stream bytes';
export const DEFAULT_HEALTH_CHECK_CONCURRENCY = 16;
export const DEFAULT_HEALTH_CHECK_PER_HOST_CONCURRENCY = 2;
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 40_000;
export const DEFAULT_HEALTH_CHECK_STABILITY_WINDOW_MS = 25_000;

const MAX_REDIRECTS = 5;
const MAX_HLS_DEPTH = 3;
const MAX_PLAYLIST_BYTES = 512 * 1024;
const MAX_DIRECT_BYTES = 16 * 1024;
const MAX_SEGMENT_BYTES = 1_024;
const MAX_DIRECT_IDLE_MS = 5_000;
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

function hlsLines(text) {
  return String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim());
}

function nextHlsUri(lines, start) {
  for (let index = start; index < lines.length; index += 1) {
    if (!lines[index] || lines[index].startsWith('#')) continue;
    return lines[index];
  }
  return '';
}

function parseHlsUri(text) {
  const lines = hlsLines(text);
  if (!lines.some((line) => line === '#EXTM3U')) return null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const uri = nextHlsUri(lines, index + 1);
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
      const uri = nextHlsUri(lines, index + 1);
      if (uri) return { uri, kind: 'segment' };
    }
  }

  return null;
}

function parseHlsDetails(text) {
  const lines = hlsLines(text);
  if (!lines.some((line) => line === '#EXTM3U')) return null;
  const next = parseHlsUri(text);
  if (!next) return null;
  if (next.kind === 'playlist') return { next, isLive: false, segments: [] };

  const sequenceLine = lines.find((line) => line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) || '';
  const targetLine = lines.find((line) => line.startsWith('#EXT-X-TARGETDURATION:')) || '';
  const mediaSequence = sequenceLine ? Number(sequenceLine.split(':', 2)[1]) : null;
  const targetDuration = Number(targetLine.split(':', 2)[1]);
  const segments = [];
  const parts = [];
  let pendingDuration = null;
  let elapsedSeconds = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-PART:')) {
      const uri = line.match(/\bURI="([^"]+)"/i)?.[1];
      const duration = Number(line.match(/\bDURATION=([0-9.]+)/i)?.[1]);
      if (uri) parts.push({ uri, duration: Number.isFinite(duration) ? duration : 0 });
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const rawDuration = line.slice('#EXTINF:'.length).split(',', 1)[0];
      const duration = Number(rawDuration);
      pendingDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
      continue;
    }
    if (pendingDuration !== null && line && !line.startsWith('#')) {
      segments.push({ uri: line, duration: pendingDuration, startSeconds: elapsedSeconds });
      elapsedSeconds += pendingDuration;
      pendingDuration = null;
    }
  }

  const firstMedia = segments[0] || parts[0];
  const latestMedia = parts.at(-1) || segments.at(-1);
  if (!firstMedia) return null;
  return {
    next: { uri: firstMedia.uri, kind: 'segment' },
    isLive: !lines.includes('#EXT-X-ENDLIST'),
    mediaSequence: Number.isSafeInteger(mediaSequence) ? mediaSequence : null,
    targetDuration: Number.isFinite(targetDuration) && targetDuration > 0 ? targetDuration : null,
    latestUri: latestMedia?.uri || firstMedia.uri,
    segments,
  };
}

async function readResponseBytes(response, limit, context, { firstChunkOnly = false } = {}) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let complete = false;

  try {
    while (total < limit) {
      let result;
      try {
        result = await readWithIdleTimeout(reader, context.directIdleTimeoutMs, context);
      } catch (error) {
        if (firstChunkOnly && total > 0 && !context.signal.aborted && Date.now() < context.deadline) break;
        throw error;
      }
      const { done, value } = result;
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
      if (accepted.length < chunk.length || total >= limit || (firstChunkOnly && total > 0)) break;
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

async function inspectUrl(
  rawUrl,
  headers,
  context,
  { depth = 0, expectedSegment = false, seen = new Set(), manifestOnly = false } = {},
) {
  if (depth > MAX_HLS_DEPTH) throw new ProbeError('Playlist HLS terlalu dalam untuk diperiksa.');
  const { response, finalUrl, requestHeaders } = await fetchWithRedirects(rawUrl, headers, context, { range: expectedSegment });

  if (!response.ok) {
    await cancelBody(response);
    throw new ProbeError(statusReason(response), { httpStatus: response.status });
  }

  const contentType = response.headers.get('content-type') || '';
  const playlistHint = isPlaylistUrl(finalUrl) || isPlaylistContentType(contentType);
  const bytes = await readResponseBytes(
    response,
    playlistHint ? MAX_PLAYLIST_BYTES : expectedSegment ? MAX_SEGMENT_BYTES : MAX_DIRECT_BYTES,
    context,
    { firstChunkOnly: !playlistHint && !expectedSegment },
  );
  if (!bytes.length) throw new ProbeError('Respons stream kosong.', { httpStatus: response.status });

  const playlistBody = beginsWithPlaylist(bytes);
  if (playlistHint || playlistBody) {
    if (!playlistBody) throw new ProbeError('Respons HLS tidak berisi playlist #EXTM3U.', { httpStatus: response.status });
    const finalKey = new URL(finalUrl).href;
    if (seen.has(finalKey)) throw new ProbeError('Terjadi loop playlist HLS.', { httpStatus: response.status });
    const nextSeen = new Set(seen).add(finalKey);
    const manifest = parseHlsDetails(bytes.toString('utf8'));
    const next = manifest?.next;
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
    if (next.kind === 'playlist') {
      return inspectUrl(childUrl, childHeaders, context, {
        depth: depth + 1,
        seen: nextSeen,
        manifestOnly,
      });
    }

    let latestSegmentUrl = childUrl;
    const segments = [];
    try {
      if (manifest.latestUri) latestSegmentUrl = new URL(manifest.latestUri, finalUrl).href;
      for (const segment of manifest.segments) {
        segments.push({
          url: new URL(segment.uri, finalUrl).href,
          duration: segment.duration,
          startSeconds: segment.startSeconds,
        });
      }
    } catch {
      throw new ProbeError('URI media di dalam playlist HLS tidak valid.', { httpStatus: response.status });
    }

    const hls = {
      playlistUrl: finalUrl,
      firstSegmentUrl: childUrl,
      isLive: manifest.isLive,
      mediaSequence: manifest.mediaSequence,
      targetDuration: manifest.targetDuration,
      latestSegmentUrl,
      segments,
      playlistHeaders: new Headers(requestHeaders),
    };
    if (manifestOnly) {
      return { method: 'hls-manifest', httpStatus: response.status, finalUrl, hls };
    }

    const childResult = await inspectUrl(childUrl, childHeaders, context, {
      depth: depth + 1,
      expectedSegment: true,
      seen: nextSeen,
    });
    return { ...childResult, method: 'hls-first-segment', hls };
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

async function waitForStabilityWindow(durationMs, context) {
  if (durationMs <= 0) return;
  const remainingMs = Math.ceil(context.deadline - Date.now());
  if (remainingMs < durationMs || context.signal.aborted) {
    throw new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' });
  }

  await new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' }));
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, durationMs);
    context.signal.addEventListener('abort', onAbort, { once: true });
  });
}

function safeMediaHeaders(playlistInfo, mediaUrl) {
  const headers = new Headers(playlistInfo.playlistHeaders);
  if (new URL(playlistInfo.playlistUrl).origin !== new URL(mediaUrl).origin) {
    for (const header of SENSITIVE_REDIRECT_HEADERS) headers.delete(header);
  }
  return headers;
}

function safeHlsPollInterval(value) {
  if (value === undefined || value === null) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(1, Math.min(Math.floor(number), 10_000));
}

function hlsPollInterval(targetDurationSeconds, configuredIntervalMs) {
  if (configuredIntervalMs !== null) return configuredIntervalMs;
  if (!Number.isFinite(targetDurationSeconds) || targetDurationSeconds <= 0) return 5_000;
  return Math.max(1_000, Math.min(Math.round(targetDurationSeconds * 500), 5_000));
}

function didHlsAdvance(previous, current) {
  if (previous.mediaSequence !== null && current.mediaSequence !== null
    && current.mediaSequence > previous.mediaSequence) return true;
  return current.latestSegmentUrl !== previous.latestSegmentUrl;
}

async function verifyHlsStability(rawUrl, headers, initialResult, context, stabilityWindowMs) {
  const initial = initialResult.hls;
  if (stabilityWindowMs <= 0 || !initial) return initialResult;

  if (!initial.isLive) {
    const targetSeconds = stabilityWindowMs / 1_000;
    const laterSegment = initial.segments.find((segment) => segment.startSeconds + segment.duration >= targetSeconds)
      || initial.segments.at(-1);
    if (!laterSegment) {
      throw new ProbeError(`Playlist HLS VOD tidak memuat segmen sampai sekitar ${Math.ceil(targetSeconds)} detik.`);
    }
    const laterResult = laterSegment.url === initial.firstSegmentUrl
      ? initialResult
      : await inspectUrl(
        laterSegment.url,
        safeMediaHeaders(initial, laterSegment.url),
        context,
        { expectedSegment: true },
      );
    const reachesWindow = laterSegment.startSeconds + laterSegment.duration >= targetSeconds;
    return {
      ...laterResult,
      method: reachesWindow ? 'hls-later-segment' : 'hls-short-vod',
      hls: initial,
    };
  }

  const startedAt = Date.now();
  const pollIntervalMs = hlsPollInterval(initial.targetDuration, context.hlsPollIntervalMs);
  let latest = initialResult;
  let lastProgressAt = startedAt;
  let sawProgress = false;
  const targetDurationMs = Number.isFinite(initial.targetDuration)
    ? Math.ceil(initial.targetDuration * 1_000)
    : 10_000;
  const stagnantLimitMs = Math.max(targetDurationMs, pollIntervalMs * 2);

  while (Date.now() - startedAt < stabilityWindowMs) {
    const remainingMs = stabilityWindowMs - (Date.now() - startedAt);
    await waitForStabilityWindow(Math.min(pollIntervalMs, remainingMs), context);
    const sample = await inspectUrl(rawUrl, new Headers(headers), context, { manifestOnly: true });
    if (!sample.hls?.isLive) {
      throw new ProbeError(`Playlist HLS live tidak dapat diperiksa ulang setelah ${stabilityWindowMs} ms.`);
    }

    const progressed = didHlsAdvance(latest.hls, sample.hls);
    latest = sample;
    if (progressed) {
      sawProgress = true;
      lastProgressAt = Date.now();
    } else if (Date.now() - lastProgressAt >= stagnantLimitMs) {
      throw new ProbeError(`Playlist HLS tidak lagi maju selama sekitar ${stagnantLimitMs} ms.`);
    }
  }

  if (!sawProgress) {
    throw new ProbeError(`Playlist HLS tidak maju selama probe ${stabilityWindowMs} ms.`);
  }
  if (Date.now() - lastProgressAt >= stagnantLimitMs) {
    throw new ProbeError(`Playlist HLS tidak lagi maju selama sekitar ${stagnantLimitMs} ms.`);
  }

  const latestInfo = latest.hls;
  const latestResult = await inspectUrl(
    latestInfo.latestSegmentUrl,
    safeMediaHeaders(latestInfo, latestInfo.latestSegmentUrl),
    context,
    { expectedSegment: true },
  );
  return { ...latestResult, method: 'hls-stability-window', hls: latestInfo };
}

function readWithIdleTimeout(reader, idleTimeoutMs, context) {
  const remainingMs = Math.ceil(context.deadline - Date.now());
  if (remainingMs <= 0 || context.signal.aborted) {
    return Promise.reject(new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' }));
  }

  const reachesDeadline = remainingMs <= idleTimeoutMs;
  const timeoutMs = Math.min(idleTimeoutMs, remainingMs);
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => clearTimeout(timer);
    timer = setTimeout(() => {
      cleanup();
      if (reachesDeadline || context.signal.aborted || Date.now() >= context.deadline) {
        reject(new ProbeError(`Waktu tunggu ${context.timeoutMs} ms habis.`, { code: 'TIMEOUT' }));
      } else {
        reject(new ProbeError(`Tidak ada data baru selama ${timeoutMs} ms.`));
      }
    }, timeoutMs);
    reader.read().then(
      (result) => {
        cleanup();
        resolve(result);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function safeDirectIdleTimeout(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return MAX_DIRECT_IDLE_MS;
  return Math.max(100, Math.min(Math.floor(number), 15_000));
}

async function readContinuousMedia(response, contentType, context, durationMs) {
  if (!response.body) throw new ProbeError('Respons stream tidak memiliki body media.', { httpStatus: response.status });
  const reader = response.body.getReader();
  const sample = [];
  let sampleBytes = 0;
  let totalBytes = 0;
  let complete = false;
  const startedAt = Date.now();
  let lastProgressAt = startedAt;

  try {
    while (true) {
      const now = Date.now();
      const elapsedMs = now - startedAt;
      const remainingWindowMs = durationMs - elapsedMs;
      const idleMs = now - lastProgressAt;
      if (remainingWindowMs <= 0 && idleMs >= context.directIdleTimeoutMs) {
        throw new ProbeError(`Stream langsung macet: tidak ada byte baru selama ${context.directIdleTimeoutMs} ms.`, {
          httpStatus: response.status,
        });
      }

      const idleRemainingMs = context.directIdleTimeoutMs - idleMs;
      const waitMs = Math.max(1, Math.min(idleRemainingMs, remainingWindowMs > 0 ? remainingWindowMs : idleRemainingMs));
      let result;
      try {
        result = await readWithIdleTimeout(reader, waitMs, context);
      } catch (error) {
        const afterReadIdle = Date.now() - lastProgressAt;
        if (context.signal.aborted || Date.now() >= context.deadline) throw error;
        const isIdleReadTimeout = error instanceof ProbeError && /^Tidak ada data baru selama \d+ ms\.$/.test(error.message);
        if (isIdleReadTimeout && afterReadIdle < context.directIdleTimeoutMs) continue;
        if (afterReadIdle >= context.directIdleTimeoutMs) {
          throw new ProbeError(`Stream langsung macet: tidak ada byte baru selama ${context.directIdleTimeoutMs} ms.`, {
            httpStatus: response.status,
          });
        }
        throw error;
      }

      if (result.done) {
        complete = true;
        if (Date.now() - startedAt < durationMs) {
          throw new ProbeError(`Stream langsung selesai sebelum probe ${durationMs} ms.`, { httpStatus: response.status });
        }
        break;
      }

      const chunk = Buffer.from(result.value);
      if (!chunk.length) continue;
      lastProgressAt = Date.now();
      totalBytes += chunk.length;
      if (sampleBytes < MAX_DIRECT_BYTES) {
        const accepted = chunk.subarray(0, MAX_DIRECT_BYTES - sampleBytes);
        sample.push(accepted);
        sampleBytes += accepted.length;
      }
      if (Date.now() - startedAt >= durationMs) break;
    }
  } finally {
    if (!complete) {
      try {
        await reader.cancel();
      } catch {
        // Closing a long-running response is best effort after the stability window.
      }
    }
    reader.releaseLock();
  }

  const sampleBytesBuffer = Buffer.concat(sample, sampleBytes);
  if (!totalBytes || !isLikelyMedia(contentType, sampleBytesBuffer)) {
    const detail = contentType ? ` (${contentType.split(';')[0]})` : '';
    throw new ProbeError(`Respons bukan data media${detail}.`, { httpStatus: response.status });
  }
  return totalBytes;
}

async function verifyDirectStability(rawUrl, headers, context, stabilityWindowMs) {
  const { response, finalUrl } = await fetchWithRedirects(rawUrl, headers, context);
  if (!response.ok) {
    await cancelBody(response);
    throw new ProbeError(statusReason(response), { httpStatus: response.status });
  }
  const contentType = response.headers.get('content-type') || '';
  const receivedBytes = await readContinuousMedia(response, contentType, context, stabilityWindowMs);
  return {
    method: 'direct-stream-stability',
    httpStatus: response.status,
    finalUrl,
    receivedBytes,
  };
}

function safeStabilityWindow(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_HEALTH_CHECK_STABILITY_WINDOW_MS;
  return Math.max(0, Math.min(Math.floor(number), 50_000));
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
  const stabilityWindowMs = safeStabilityWindow(
    options.stabilityWindowMs ?? DEFAULT_HEALTH_CHECK_STABILITY_WINDOW_MS,
  );
  const directIdleTimeoutMs = safeDirectIdleTimeout(options.directIdleTimeoutMs);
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
    stabilityWindowMs,
    directIdleTimeoutMs,
    hlsPollIntervalMs: safeHlsPollInterval(options.hlsPollIntervalMs),
    deadline: Date.now() + timeoutMs,
    signal: AbortSignal.timeout(timeoutMs),
    httpStatuses: [],
  };

  try {
    const requestHeaders = headersForChannel(channel?.options);
    const initialResult = await inspectUrl(url, requestHeaders, context);
    let result = initialResult;
    if (stabilityWindowMs > 0) {
      if (initialResult.hls) {
        result = await verifyHlsStability(url, requestHeaders, initialResult, context, stabilityWindowMs);
      } else if (initialResult.method === 'direct-stream-bytes') {
        result = await verifyDirectStability(url, requestHeaders, context, stabilityWindowMs);
      }
    }

    let reason;
    if (result.method === 'hls-stability-window') {
      reason = `Playlist HLS maju dan segmen terbaru terjangkau setelah ${stabilityWindowMs} ms.`;
    } else if (result.method === 'hls-later-segment') {
      reason = `Segmen HLS pada sekitar ${stabilityWindowMs} ms playback terjangkau.`;
    } else if (result.method === 'hls-short-vod') {
      reason = 'Segmen terakhir HLS VOD yang lebih pendek dari jendela probe terjangkau.';
    } else if (result.method === 'direct-stream-stability') {
      reason = `Byte media terus diterima selama ${stabilityWindowMs} ms.`;
    } else if (result.method === 'hls-first-segment') {
      reason = 'Playlist HLS dan segmen pertama terjangkau.';
    } else {
      reason = 'Byte awal stream langsung terjangkau.';
    }
    return {
      ...baseResult,
      status: 'available',
      reason,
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
