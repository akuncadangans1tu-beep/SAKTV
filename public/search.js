const QUERY_STOP_WORDS = new Set([
  'ada', 'bantu', 'carikan', 'cari', 'channel', 'dan', 'di', 'kanal', 'mana', 'mohon',
  'nonton', 'saya', 'tolong', 'tv', 'untuk', 'yang',
]);

const SEARCH_SYNONYMS = {
  agama: ['religious', 'moslem', 'faith', 'religi'],
  anak: ['kids', 'children', 'cartoon', 'kartun'],
  berita: ['news', 'informasi'],
  film: ['movie', 'movies', 'cinema'],
  internasional: ['international', 'world', 'global'],
  kartun: ['cartoon', 'animation', 'kids', 'anak'],
  lokal: ['local', 'indonesia', 'nasional'],
  makanan: ['food', 'cooking', 'travel'],
  musik: ['music', 'radio'],
  olahraga: ['sport', 'sports'],
  religi: ['religious', 'moslem', 'faith', 'agama'],
};

function normalize(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('id')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function channelSearchText(channel) {
  const fields = [channel?.name, channel?.tvgId, channel?.group, channel?.url, ...(channel?.sourceNames || [])];
  const group = normalize(channel?.group);
  if (/\bnews\b|berita/.test(group)) fields.push('berita news');
  if (/\bkids?\b|children/.test(group)) fields.push('anak kartun cartoon children');
  if (/\bsports?\b|olahraga/.test(group)) fields.push('olahraga sports');
  if (/\bmovies?\b|film|cinema/.test(group)) fields.push('film movie');
  if (/religious|religi|moslem/.test(group)) fields.push('agama religi faith');
  if (/\bfood\b|cooking/.test(group)) fields.push('makanan memasak');
  return normalize(fields.filter(Boolean).join(' '));
}

function alternativesFor(token) {
  return [token, ...(SEARCH_SYNONYMS[token] || []).map(normalize)];
}

export function matchesChannelQuery(channel, query) {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return true;
  const haystack = channelSearchText(channel);
  if (haystack.includes(normalizedQuery)) return true;
  const tokens = normalizedQuery.split(/\s+/)
    .filter((token) => token.length > 1 && !QUERY_STOP_WORDS.has(token));
  return tokens.length === 0 || tokens.every((token) => alternativesFor(token).some((alternative) => haystack.includes(alternative)));
}

export function searchHint(query) {
  const normalized = normalize(query);
  const hints = Object.entries(SEARCH_SYNONYMS)
    .filter(([term]) => normalized.split(' ').includes(term))
    .map(([term, alternatives]) => `${term} → ${alternatives[0]}`);
  return hints.length ? `Pencarian lokal memahami sinonim: ${hints.join(' · ')}` : '';
}
