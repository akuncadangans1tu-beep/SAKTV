import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  checkStreams,
  DEFAULT_HEALTH_CHECK_CONCURRENCY,
  DEFAULT_HEALTH_CHECK_STABILITY_WINDOW_MS,
  DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
  HEALTH_CHECK_METHOD,
} from './health-check.js';
import { appendHealthSnapshot } from './health-history.js';
import { auditChannels } from '../public/playlist-audit.js';
import { mergeM3uOptions } from './m3u-options.js';

const execFile = promisify(execFileCallback);

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

export const SOURCE_CONFIG = [
  {
    id: 'dhanytv',
    name: 'DhanyTV',
    repository: 'https://github.com/dhasap/dhanytv',
    playlist: 'https://github.com/dhasap/dhanytv/blob/main/dhanytv-ott.m3u',
    apiUrl: 'https://api.github.com/repos/dhasap/dhanytv/contents/dhanytv-ott.m3u?ref=main',
    filter: 'dhanytv',
    description: 'Playlist OTT-friendly · channel Indonesia',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Daftar komunitas; izin akses dan redistribusi tiap URL belum diverifikasi SAKTV.',
  },
  {
    id: 'iptv-org',
    name: 'iptv-org',
    repository: 'https://github.com/iptv-org/iptv',
    playlist: 'https://github.com/iptv-org/iptv/blob/master/streams/id.m3u',
    apiUrl: 'https://api.github.com/repos/iptv-org/iptv/contents/streams/id.m3u?ref=master',
    filter: 'country',
    description: 'Playlist negara Indonesia · streams/id.m3u',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Metadata berasal dari repositori komunitas; verifikasi syarat dan izin per stream pada pemiliknya.',
  },
  {
    id: 'dens-tv',
    name: 'Dens.TV + komunitas',
    repository: 'https://github.com/m3ulink/m3u/blob/main/denstv.m3u',
    playlist: 'https://github.com/m3ulink/m3u/blob/main/denstv.m3u',
    filePath: path.join(PROJECT_ROOT, 'sources/dens-tv.m3u'),
    filter: 'curated',
    description: 'Kandidat Local/International komunitas + endpoint alternatif dan tangkapan browser; bukan feed resmi Dens.TV',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Bukan feed resmi Dens.TV; status gratis dan hak redistribusi per URL belum diverifikasi.',
  },
  {
    id: 'tvri-official',
    name: 'TVRI Official',
    repository: 'https://tvri.go.id/saluran',
    playlist: 'https://ott-balancer.tvri.go.id/live/eds/SportHD/hls/SportHD.m3u8',
    filePath: path.join(PROJECT_ROOT, 'sources/tvri-official.m3u'),
    filter: 'curated',
    description: 'HLS resmi · TVRI Sport HD',
    provenanceType: 'official',
    rightsStatus: 'unverified',
    rightsNote: 'Endpoint dirujuk dari situs penyiar; tetap ikuti syarat akses dan distribusi TVRI.',
    logoUrl: 'https://tvri.go.id/assets/images/tvrilogo.png',
    supersedesUrls: ['http://202.150.172.59/TVRISport/index.m3u8'],
  },
  {
    id: 'angel-tv',
    name: 'Angel TV',
    repository: 'https://www.angeltv.org/livestream/indonesia',
    playlist: 'https://janya-digimix.akamaized.net/vglive-sk-234616/indonesia/ngrp:angelindonesia_all/playlist.m3u8',
    filePath: path.join(PROJECT_ROOT, 'sources/angel-tv.m3u'),
    filter: 'curated',
    description: 'Siaran Angel TV Indonesia · 720p',
    provenanceType: 'official',
    rightsStatus: 'unverified',
    rightsNote: 'URL dirujuk dari halaman penyiar; ikuti syarat akses dan distribusi Angel TV.',
    logoUrl: 'https://www.angeltv.org/assets/css/img/logo.png',
  },
];

const INDONESIA_GROUPS = new Set([
  'indonesia channels',
  'local channels',
  'nasional',
  'indonesian entertainment & movies',
  'tvri',
  'religious',
  'moslem channel',
]);

const DRM_OPTION_PATTERN = /(?:license[_-]?type|license[_-]?key|widevine|playready|fairplay|clearkey|drm)/i;
const CHANNELS_FILE = 'channels.json';
const PLAYLIST_FILE = 'indonesia.m3u';
const HEALTH_REPORT_FILE = 'health-report.json';
const HEALTH_HISTORY_FILE = 'health-history.json';
const COMPATIBILITY_FILE = 'compatibility.json';

function splitExtinf(line) {
  const valueStart = line.indexOf(':') + 1;
  let quoted = false;
  let escaped = false;

  for (let index = valueStart; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\' && quoted) {
      escaped = true;
      continue;
    }
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (character === ',' && !quoted) {
      return {
        prefix: line.slice(0, index),
        name: line.slice(index + 1).trim(),
      };
    }
  }

  return { prefix: line, name: '' };
}

function readAttributes(extinf) {
  const { prefix } = splitExtinf(extinf);
  const attributes = {};
  const pattern = /([\w-]+)=(?:"((?:\\.|[^"])*)"|([^\s]*))/g;
  let match;

  while ((match = pattern.exec(prefix)) !== null) {
    const rawValue = match[2] ?? match[3] ?? '';
    attributes[match[1].toLowerCase()] = rawValue.replace(/\\(["\\])/g, '$1');
  }

  return attributes;
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function parseM3U(text, sourceId = 'unknown') {
  const entries = [];
  let pending = null;
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      pending = { extinf: line, options: [] };
      continue;
    }

    if (!pending) continue;

    if (line.startsWith('#')) {
      if (!line.startsWith('#EXTM3U')) pending.options.push(line);
      continue;
    }

    if (isHttpUrl(line)) {
      const { name } = splitExtinf(pending.extinf);
      const attributes = readAttributes(pending.extinf);
      entries.push({
        name: name || attributes['tvg-name'] || 'Tanpa nama',
        tvgId: attributes['tvg-id'] || '',
        logo: attributes['tvg-logo'] || '',
        group: attributes['group-title'] || '',
        attributes,
        extinf: pending.extinf,
        options: pending.options,
        url: line,
        sourceId,
      });
    }

    pending = null;
  }

  return entries;
}

function isIndonesiaScopedId(tvgId) {
  return /\.id(?:@[^.]*)?$/i.test(tvgId.trim());
}

function isAllowedTransport(entry) {
  let pathname = '';
  try {
    pathname = new URL(entry.url).pathname.toLowerCase();
  } catch {
    return false;
  }

  if (pathname.endsWith('.mpd')) return false;
  if (entry.options.some((option) => DRM_OPTION_PATTERN.test(option))) return false;
  return true;
}

function isIndonesiaDhanyEntry(entry) {
  const group = (entry.group || '').trim().toLocaleLowerCase('id');
  return isIndonesiaScopedId(entry.tvgId) || INDONESIA_GROUPS.has(group);
}

function normalizeText(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('id')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function identityFor(entry) {
  if (entry.tvgId) {
    const id = normalizeText(entry.tvgId).replace(/ id(?: [a-z0-9]+)?$/, '');
    if (id) return `id:${id}`;
  }
  return `name:${normalizeText(entry.name)}`;
}

function canonicalUrl(url) {
  // Only remove fragments; query parameters can contain tokens needed by a stream.
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url.trim();
  }
}

function uniqueValues(values) {
  return [...new Set(values)];
}

function playlistUrlFromEnvironment(environment) {
  if (environment.SAKTV_PLAYLIST_URL) return environment.SAKTV_PLAYLIST_URL;

  const repository = environment.GITHUB_REPOSITORY;
  const ref = environment.GITHUB_REF_NAME;
  if (!repository || !ref || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return null;

  return `https://raw.githubusercontent.com/${repository}/${ref}/public/${PLAYLIST_FILE}`;
}

export function buildCatalog(sourceTexts, options = {}) {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const byUrl = new Map();
  const sourceStats = [];
  const supersededUrls = new Set(
    SOURCE_CONFIG.flatMap((source) => source.supersedesUrls || []).map(canonicalUrl),
  );

  for (const source of SOURCE_CONFIG) {
    const text = sourceTexts[source.id];
    if (typeof text !== 'string') {
      throw new Error(`Konten sumber ${source.name} tidak tersedia.`);
    }

    const parsed = parseM3U(text, source.id);
    const matching = parsed.filter((entry) => {
      const urlKey = canonicalUrl(entry.url);
      if (!isAllowedTransport(entry) || supersededUrls.has(urlKey)) return false;
      return source.filter === 'country' || source.filter === 'curated' || isIndonesiaDhanyEntry(entry);
    });

    let uniqueForSource = 0;
    for (const entry of matching) {
      const urlKey = canonicalUrl(entry.url);
      const existing = byUrl.get(urlKey);
      if (existing) {
        existing.sources = uniqueValues([...existing.sources, source.id]);
        existing.options = mergeM3uOptions(existing.options, entry.options);
        continue;
      }

      byUrl.set(urlKey, {
        ...entry,
        group: entry.group || 'Indonesia',
        sources: [source.id],
      });
      uniqueForSource += 1;
    }

    sourceStats.push({
      id: source.id,
      name: source.name,
      repository: source.repository,
      playlist: source.playlist,
      description: source.description || '',
      logoUrl: source.logoUrl || '',
      provenanceType: source.provenanceType || 'unknown',
      rightsStatus: source.rightsStatus || 'unverified',
      rightsNote: source.rightsNote || 'Hak akses dan redistribusi belum diverifikasi.',
      parsed: parsed.length,
      matched: matching.length,
      added: uniqueForSource,
    });
  }

  const sourceById = Object.fromEntries(SOURCE_CONFIG.map((source) => [source.id, source]));
  const sourceNameById = Object.fromEntries(SOURCE_CONFIG.map(({ id, name }) => [id, name]));
  const channels = [...byUrl.values()]
    .map((entry) => ({
      id: canonicalUrl(entry.url),
      name: entry.name,
      tvgId: entry.tvgId,
      logo: entry.logo,
      group: entry.group,
      url: entry.url,
      sources: entry.sources,
      sourceNames: entry.sources.map((id) => sourceNameById[id] || id),
      sourceProvenance: entry.sources.map((id) => {
        const source = sourceById[id];
        return {
          id,
          name: source?.name || id,
          repository: source?.repository || '',
          type: source?.provenanceType || 'unknown',
          rightsStatus: source?.rightsStatus || 'unverified',
          rightsNote: source?.rightsNote || 'Hak akses dan redistribusi belum diverifikasi.',
        };
      }),
      options: entry.options,
      extinf: entry.extinf,
      identity: identityFor(entry),
    }))
    .sort((left, right) => {
      const groupOrder = left.group.localeCompare(right.group, 'id', { sensitivity: 'base' });
      return groupOrder || left.name.localeCompare(right.name, 'id', { sensitivity: 'base' });
    });

  const channelIdentities = new Set(channels.map((channel) => channel.identity));
  const categories = uniqueValues(channels.map((channel) => channel.group)).sort((a, b) =>
    a.localeCompare(b, 'id', { sensitivity: 'base' }),
  );

  return {
    generatedAt,
    playlistUrl: playlistUrlFromEnvironment(options.environment ?? process.env),
    sources: sourceStats,
    stats: {
      streams: channels.length,
      channels: channelIdentities.size,
      categories: categories.length,
    },
    categories,
    channels,
  };
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function setExtinfAttribute(extinf, key, value, { onlyIfMissing = false } = {}) {
  const { prefix, name } = splitExtinf(extinf);
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const attributePattern = new RegExp(`\\s${escapedKey}=(?:"[^"]*"|[^\\s]+)`, 'i');
  const hasAttribute = attributePattern.test(prefix);

  if (onlyIfMissing && hasAttribute) return extinf;
  const replacement = ` ${key}="${escapeAttribute(value)}"`;
  const updatedPrefix = hasAttribute
    ? prefix.replace(attributePattern, replacement)
    : `${prefix}${replacement}`;

  return `${updatedPrefix},${name}`;
}

export function serializeM3U(catalog) {
  const lines = ['#EXTM3U'];

  for (const channel of catalog.channels) {
    let extinf = channel.extinf;
    extinf = setExtinfAttribute(extinf, 'group-title', channel.group || 'Indonesia', { onlyIfMissing: true });
    extinf = setExtinfAttribute(extinf, 'saktv-source', channel.sourceNames.join(' + '));
    lines.push(extinf, ...channel.options, channel.url, '');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function decodeGitHubFile(file, source) {
  if (file.encoding !== 'base64' || typeof file.content !== 'string') {
    throw new Error(`Format respons GitHub untuk ${source.name} tidak dikenali.`);
  }
  return Buffer.from(file.content.replace(/\s/g, ''), 'base64').toString('utf8');
}

async function fetchGitHubFile(source, environment = process.env) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'SAKTV-playlist-builder',
  };
  const token = environment.GITHUB_TOKEN || environment.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(source.apiUrl, {
      headers,
      signal: AbortSignal.timeout(25_000),
    });
  } catch (fetchError) {
    // Some development hosts install a TLS inspection certificate for curl but not Node.
    // Falling back to curl keeps certificate verification enabled and avoids disabling TLS checks.
    const args = [
      '--fail', '--silent', '--show-error', '--location', '--max-time', '25',
      '--header', `Accept: ${headers.Accept}`,
      '--header', `X-GitHub-Api-Version: ${headers['X-GitHub-Api-Version']}`,
      '--header', `User-Agent: ${headers['User-Agent']}`,
    ];
    if (token) args.push('--header', `Authorization: Bearer ${token}`);
    args.push(source.apiUrl);

    try {
      const { stdout } = await execFile('curl', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      return decodeGitHubFile(JSON.parse(stdout), source);
    } catch (curlError) {
      throw new Error(`Gagal menghubungi GitHub untuk ${source.name}: ${curlError.message || fetchError.message}`);
    }
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const suffix = detail ? ` — ${detail.slice(0, 180)}` : '';
    throw new Error(`GitHub API ${source.name} merespons ${response.status}${suffix}`);
  }

  return decodeGitHubFile(await response.json(), source);
}

async function fetchSourceFile(source, environment = process.env) {
  if (!source.filePath) return fetchGitHubFile(source, environment);

  try {
    return await readFile(source.filePath, 'utf8');
  } catch (error) {
    throw new Error(`Gagal membaca sumber lokal ${source.name}: ${error.message}`);
  }
}

async function atomicWrite(filePath, content) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, content, 'utf8');
  await rename(temporaryPath, filePath);
}

function channelStats(channels) {
  const identities = new Set(channels.map((channel) => channel.identity));
  const categories = uniqueValues(channels.map((channel) => channel.group)).sort((a, b) =>
    a.localeCompare(b, 'id', { sensitivity: 'base' }),
  );

  return {
    stats: {
      streams: channels.length,
      channels: identities.size,
      categories: categories.length,
    },
    categories,
  };
}

function healthRecord(channel, result, status, checkedAt) {
  return {
    id: channel.id,
    name: channel.name,
    tvgId: channel.tvgId,
    group: channel.group,
    url: channel.url,
    sources: channel.sources,
    sourceNames: channel.sourceNames,
    sourceProvenance: channel.sourceProvenance || [],
    status,
    reason: result?.reason || (status === 'unavailable' ? 'Hasil pemeriksaan tidak tersedia; stream tidak dimasukkan.' : ''),
    checkedAt: result?.checkedAt || checkedAt,
    method: result?.method || '',
    httpStatus: result?.httpStatus ?? null,
    requestCount: result?.requestCount ?? 0,
  };
}

export function separateCatalogByHealth(catalog, checkResults, { checkedAt = new Date().toISOString() } = {}) {
  const results = Array.isArray(checkResults) ? checkResults : [];
  const resultsByUrl = new Map();
  for (const result of results) {
    if (typeof result?.url === 'string') resultsByUrl.set(canonicalUrl(result.url), result);
  }

  const availableChannels = [];
  const available = [];
  const unavailable = [];

  for (const channel of catalog.channels) {
    const result = resultsByUrl.get(canonicalUrl(channel.url));
    const status = result?.status === 'available' ? 'available' : 'unavailable';
    const record = healthRecord(channel, result, status, checkedAt);

    if (status === 'available') {
      availableChannels.push({
        ...channel,
        health: {
          status,
          checkedAt: record.checkedAt,
          method: record.method,
          httpStatus: record.httpStatus,
        },
      });
      available.push(record);
    } else {
      unavailable.push(record);
    }
  }

  const { stats, categories } = channelStats(availableChannels);
  const sources = catalog.sources.map((source) => ({
    ...source,
    available: availableChannels.filter((channel) => channel.sources.includes(source.id)).length,
    unavailable: unavailable.filter((channel) => channel.sources.includes(source.id)).length,
  }));
  const checkedCount = catalog.channels.filter((channel) => resultsByUrl.has(canonicalUrl(channel.url))).length;
  const healthCheck = {
    checkedAt,
    method: HEALTH_CHECK_METHOD,
    candidates: catalog.channels.length,
    checked: checkedCount,
    available: available.length,
    unavailable: unavailable.length,
  };
  const filteredCatalog = {
    ...catalog,
    sources,
    stats,
    categories,
    channels: availableChannels,
    healthCheck,
  };
  const report = {
    generatedAt: catalog.generatedAt,
    checkedAt,
    method: HEALTH_CHECK_METHOD,
    summary: {
      candidates: catalog.channels.length,
      checked: healthCheck.checked,
      available: available.length,
      unavailable: unavailable.length,
      missingResults: unavailable.filter((channel) => !resultsByUrl.has(canonicalUrl(channel.url))).length,
      availabilityPercent: catalog.channels.length
        ? Math.round((available.length / catalog.channels.length) * 100)
        : 0,
    },
    available,
    unavailable,
  };

  return { catalog: filteredCatalog, report };
}

export async function refreshPlaylist({
  outputDir = PUBLIC_DIR,
  environment = process.env,
  sourceTexts: suppliedSourceTexts,
  healthChecker = checkStreams,
  healthCheckOptions = {},
} = {}) {
  const sourceTexts = suppliedSourceTexts || Object.fromEntries(await Promise.all(
    SOURCE_CONFIG.map(async (source) => [source.id, await fetchSourceFile(source, environment)]),
  ));
  const candidateCatalog = buildCatalog(sourceTexts, { environment });
  const healthResults = await healthChecker(candidateCatalog.channels, {
    concurrency: environment.SAKTV_HEALTH_CHECK_CONCURRENCY ?? DEFAULT_HEALTH_CHECK_CONCURRENCY,
    stabilityWindowMs: environment.SAKTV_HEALTH_CHECK_STABILITY_MS ?? DEFAULT_HEALTH_CHECK_STABILITY_WINDOW_MS,
    timeoutMs: environment.SAKTV_HEALTH_CHECK_TIMEOUT_MS ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
    ...healthCheckOptions,
  });
  const checkedAt = new Date().toISOString();
  const { catalog, report } = separateCatalogByHealth(candidateCatalog, healthResults, { checkedAt });
  const m3u = serializeM3U(catalog);
  const compatibility = auditChannels(catalog.channels, { checkedAt });
  const historyPath = path.join(outputDir, HEALTH_HISTORY_FILE);
  let previousHistory = { snapshots: [] };
  try {
    previousHistory = JSON.parse(await readFile(historyPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const history = appendHealthSnapshot(previousHistory, report);
  const json = `${JSON.stringify(catalog, null, 2)}\n`;
  const healthJson = `${JSON.stringify(report, null, 2)}\n`;
  const historyJson = `${JSON.stringify(history, null, 2)}\n`;
  const compatibilityJson = `${JSON.stringify(compatibility, null, 2)}\n`;

  await mkdir(outputDir, { recursive: true });
  await Promise.all([
    atomicWrite(path.join(outputDir, CHANNELS_FILE), json),
    atomicWrite(path.join(outputDir, PLAYLIST_FILE), m3u),
    atomicWrite(path.join(outputDir, HEALTH_REPORT_FILE), healthJson),
    atomicWrite(historyPath, historyJson),
    atomicWrite(path.join(outputDir, COMPATIBILITY_FILE), compatibilityJson),
  ]);

  return { catalog, report, playlist: m3u, history, compatibility };
}
