function headerNameFromOption(option) {
  if (typeof option !== 'string' || !option.startsWith('#EXTVLCOPT:')) return '';
  const value = option.slice('#EXTVLCOPT:'.length);
  const separator = value.indexOf('=');
  if (separator < 1) return '';
  let name = value.slice(0, separator).trim().toLowerCase();
  if (name.startsWith('http-')) name = name.slice(5);
  return name === 'referrer' ? 'referer' : name;
}

const KODI_STREAM_HEADERS_PREFIX = '#KODIPROP:inputstream.adaptive.stream_headers=';

function normalizeHeaderName(name) {
  const normalized = String(name || '').trim().toLowerCase();
  return normalized === 'referrer' ? 'referer' : normalized;
}

function kodiStreamHeaderPairs(option) {
  if (typeof option !== 'string' || !option.startsWith(KODI_STREAM_HEADERS_PREFIX)) return null;
  return option.slice(KODI_STREAM_HEADERS_PREFIX.length).split('|').map((pair) => {
    const separator = pair.indexOf('=');
    return separator < 1 ? null : [pair.slice(0, separator).trim(), pair.slice(separator + 1)];
  }).filter(Boolean);
}

function headerNamesFromOption(option) {
  const vlcHeader = headerNameFromOption(option);
  if (vlcHeader) return [vlcHeader];
  const kodiHeaders = kodiStreamHeaderPairs(option);
  if (kodiHeaders) return kodiHeaders.map(([name]) => normalizeHeaderName(name));
  if (typeof option !== 'string' || !option.startsWith('#EXTHTTP:')) return [];
  try {
    const headers = JSON.parse(option.slice('#EXTHTTP:'.length));
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return [];
    return Object.keys(headers).map(normalizeHeaderName);
  } catch {
    return [];
  }
}

function removeOverriddenKodiHeaders(option, overriddenNames) {
  const headers = kodiStreamHeaderPairs(option);
  if (!headers) return [option];
  const retained = headers.filter(([name]) => !overriddenNames.has(normalizeHeaderName(name)));
  return retained.length
    ? [`${KODI_STREAM_HEADERS_PREFIX}${retained.map(([name, value]) => `${name}=${value}`).join('|')}`]
    : [];
}

function removeOverriddenExtHttpHeaders(option, overriddenNames) {
  try {
    const headers = JSON.parse(option.slice('#EXTHTTP:'.length));
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return [option];
    const retained = Object.fromEntries(Object.entries(headers).filter(([name]) => {
      const normalized = name.toLowerCase();
      const key = normalized === 'referrer' ? 'referer' : normalized;
      return !overriddenNames.has(key);
    }));
    return Object.keys(retained).length ? [`#EXTHTTP:${JSON.stringify(retained)}`] : [];
  } catch {
    return [option];
  }
}

export function mergeM3uOptions(existingOptions = [], incomingOptions = []) {
  const incoming = Array.isArray(incomingOptions) ? incomingOptions.filter((option) => typeof option === 'string') : [];
  const existing = Array.isArray(existingOptions) ? existingOptions.filter((option) => typeof option === 'string') : [];
  const overriddenNames = new Set(incoming.flatMap(headerNamesFromOption));
  const retained = [];

  for (const option of existing) {
    if (option.startsWith(KODI_STREAM_HEADERS_PREFIX)) {
      retained.push(...removeOverriddenKodiHeaders(option, overriddenNames));
      continue;
    }
    if (option.startsWith('#EXTHTTP:')) {
      retained.push(...removeOverriddenExtHttpHeaders(option, overriddenNames));
      continue;
    }
    if (headerNamesFromOption(option).some((name) => overriddenNames.has(name))) continue;
    retained.push(option);
  }

  return [...new Set([...retained, ...incoming])];
}
