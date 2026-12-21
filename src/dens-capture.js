import { mergeM3uOptions } from './m3u-options.js';
import { parseM3U } from './playlist.js';

const DENS_PLAYLIST_PATH = /\.m3u8$/i;
const SENSITIVE_QUERY_NAME_PATTERN = /(?:token|secret|credential|signature|authorization|auth|session|password|(?:api|access)[_-]?key|^key$|^jwt$|^sig$)/i;
const KNOWN_CHANNEL_NAMES = new Map([
  ['densplay', 'DensPlay'],
  ['denslifestyle', 'Dens Life & Style'],
  ['denslifestyl', 'Dens Life & Style'],
  ['denslifesyle', 'Dens Life & Style'],
  ['densfoodchannel', 'Dens Food Channel'],
  ['densshowbiz', 'DensShowBiz'],
  ['densknowledge', 'DensKnowledge'],
]);

function isDensHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'dens.tv' || host.endsWith('.dens.tv');
}

function valueFromHeaders(headers, requestedName) {
  const target = requestedName.toLowerCase();
  if (Array.isArray(headers)) {
    for (let index = headers.length - 1; index >= 0; index -= 1) {
      const header = headers[index];
      if (String(header?.name || '').toLowerCase() === target && typeof header.value === 'string') {
        return header.value.trim();
      }
    }
    return '';
  }

  if (headers && typeof headers === 'object') {
    const key = Object.keys(headers).find((name) => name.toLowerCase() === target);
    const value = key ? headers[key] : '';
    return typeof value === 'string' ? value.trim() : '';
  }

  return '';
}

function safeUserAgent(value) {
  const userAgent = String(value || '').trim();
  if (!userAgent || userAgent.length > 512 || /[\u0000-\u001f\u007f]/.test(userAgent)) return '';
  return userAgent;
}

function safeDensReferrer(value) {
  try {
    const referrer = new URL(value);
    if (referrer.protocol !== 'https:' || !isDensHost(referrer.hostname) || referrer.username || referrer.password) return '';
    // Do not carry page query strings or fragments into the shared source file.
    referrer.search = '';
    referrer.hash = '';
    return referrer.href;
  } catch {
    return '';
  }
}

function hasSensitiveQuery(url) {
  for (const [name, value] of url.searchParams) {
    const normalizedName = name.toLowerCase();
    if (SENSITIVE_QUERY_NAME_PATTERN.test(normalizedName)) return true;
    if (['userid', 'user_id', 'user-id'].includes(normalizedName) && !['lite', 'web'].includes(value.toLowerCase())) return true;
  }
  return false;
}

function normalizeLabel(value) {
  return String(value || '')
    .replace(/[\r\n\0]/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function knownChannelName(value) {
  const normalized = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return KNOWN_CHANNEL_NAMES.get(normalized) || '';
}

function channelNameFromUrl(url) {
  for (const key of ['chname', 'channel', 'name']) {
    const value = url.searchParams.get(key);
    if (!value) continue;
    const known = knownChannelName(value);
    if (known) return known;
    const label = normalizeLabel(value.replace(/[_-]+/g, ' '));
    if (label && !/^live streaming$/i.test(label)) return label;
  }
  return '';
}

function channelNameFromPageTitle(value) {
  let title = normalizeLabel(value);
  if (!title) return '';
  title = title
    .replace(/\s*\|\s*(?:TV Online\s*\|\s*)?Dens\.TV.*$/i, '')
    .replace(/\s*[-–—]\s*Dens\.TV.*$/i, '')
    .replace(/^\s*(?:live\s+streaming|watch\s+live)\s+/i, '')
    .replace(/\s+(?:live\s+streaming|tv\s+online)$/i, '')
    .trim();
  if (!title || /^(?:dens\.tv|home|loading)$/i.test(title)) return '';
  return knownChannelName(title) || title;
}

function channelNameFromPath(url) {
  const parts = url.pathname.split('/').filter(Boolean);
  const channelSegment = [...parts].reverse().find((part) => !/^(?:index\d*|live|playlist)\.(?:m3u8?|mpd)$/i.test(part)) || '';
  const label = normalizeLabel(channelSegment.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' '));
  return label ? `Dens.TV candidate ${label}` : 'Dens.TV candidate';
}

function normalizeCandidateUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' || !isDensHost(url.hostname) || url.username || url.password) return null;
    if (!DENS_PLAYLIST_PATH.test(url.pathname) || hasSensitiveQuery(url)) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function extinfFor(name) {
  return `#EXTINF:-1 group-title="Dens.TV",${name}`;
}

export function captureDensEntriesFromHar(harInput) {
  let har;
  try {
    har = typeof harInput === 'string' ? JSON.parse(harInput) : harInput;
  } catch {
    throw new Error('File HAR bukan JSON yang valid.');
  }

  const rawEntries = har?.log?.entries;
  if (!Array.isArray(rawEntries)) throw new Error('Struktur HAR tidak memiliki log.entries.');

  const pageTitles = new Map(
    (Array.isArray(har.log.pages) ? har.log.pages : [])
      .filter((page) => typeof page?.id === 'string')
      .map((page) => [page.id, page.title || '']),
  );
  const stats = {
    manifestRequests: 0,
    captured: 0,
    skippedMissingHeaders: 0,
    skippedInvalidHeaders: 0,
    skippedSensitiveUrl: 0,
  };
  const candidatesByUrl = new Map();

  for (const entry of rawEntries) {
    const request = entry?.request;
    if (String(request?.method || 'GET').toUpperCase() !== 'GET') continue;
    const url = normalizeCandidateUrl(request?.url);
    if (!url) {
      try {
        const rawUrl = new URL(request?.url);
        if (
          rawUrl.protocol === 'https:'
          && isDensHost(rawUrl.hostname)
          && DENS_PLAYLIST_PATH.test(rawUrl.pathname)
          && hasSensitiveQuery(rawUrl)
        ) stats.skippedSensitiveUrl += 1;
      } catch {
        // Ignore malformed or unrelated HAR requests.
      }
      continue;
    }

    stats.manifestRequests += 1;
    const rawReferrer = valueFromHeaders(request.headers, 'referer')
      || valueFromHeaders(request.headers, 'referrer');
    const rawUserAgent = valueFromHeaders(request.headers, 'user-agent');
    if (!rawReferrer || !rawUserAgent) {
      stats.skippedMissingHeaders += 1;
      continue;
    }

    const referrer = safeDensReferrer(rawReferrer);
    const userAgent = safeUserAgent(rawUserAgent);
    if (!referrer || !userAgent) {
      stats.skippedInvalidHeaders += 1;
      continue;
    }

    const title = pageTitles.get(entry.pageref) || '';
    const name = channelNameFromUrl(url)
      || channelNameFromPageTitle(title)
      || channelNameFromPath(url);
    const candidate = {
      name,
      group: 'Dens.TV',
      extinf: extinfFor(name),
      options: [
        `#EXTVLCOPT:http-referrer=${referrer}`,
        `#EXTVLCOPT:http-user-agent=${userAgent}`,
      ],
      url: url.href,
    };
    candidatesByUrl.set(url.href, candidate);
  }

  const entries = [...candidatesByUrl.values()];
  stats.captured = entries.length;
  return { entries, stats };
}

function canonicalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    url.hash = '';
    return url.href;
  } catch {
    return String(rawUrl || '').trim();
  }
}

function serializeEntries(entries) {
  const lines = [
    '#EXTM3U',
    '# Candidate snapshot from a community playlist plus browser HAR captures.',
    '# Not an official Dens.TV feed; no redistribution permission is implied.',
    '# Community reference: https://github.com/m3ulink/m3u/blob/main/denstv.m3u',
    '# HAR imports only Dens.TV Referer and User-Agent; community header hints are not independently verified.',
    '# Cookies and authorization are never copied from HAR files.',
    '# Review query parameters before committing. Availability checks are point-in-time only.',
    '',
  ];

  for (const entry of entries) {
    lines.push(entry.extinf, ...entry.options, entry.url, '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function mergeDensCandidates(existingM3u, capturedEntries) {
  const existingEntries = parseM3U(existingM3u || '', 'dens-tv');
  const entriesByUrl = new Map();
  const order = [];

  for (const entry of existingEntries) {
    const key = canonicalUrl(entry.url);
    if (!entriesByUrl.has(key)) order.push(key);
    entriesByUrl.set(key, { ...entry, options: [...entry.options] });
  }

  let added = 0;
  let updated = 0;
  for (const capture of Array.isArray(capturedEntries) ? capturedEntries : []) {
    const key = canonicalUrl(capture?.url);
    if (!key || !capture?.extinf || !Array.isArray(capture.options)) continue;
    const existing = entriesByUrl.get(key);
    if (!existing) {
      entriesByUrl.set(key, { ...capture, options: [...capture.options], url: key });
      order.push(key);
      added += 1;
      continue;
    }

    const mergedOptions = mergeM3uOptions(existing.options || [], capture.options);
    if (JSON.stringify(mergedOptions) !== JSON.stringify(existing.options || [])) updated += 1;
    entriesByUrl.set(key, { ...existing, options: mergedOptions });
  }

  const entries = order.map((key) => entriesByUrl.get(key)).filter(Boolean);
  return {
    text: serializeEntries(entries),
    added,
    updated,
    total: entries.length,
  };
}
