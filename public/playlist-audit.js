const SENSITIVE_QUERY_KEY = /(?:token|secret|credential|signature|authorization|auth|session|password|(?:api|access)[_-]?key|^jwt$|^sig$)/i;
const DRM_MARKER = /(?:license[_-]?type|license[_-]?key|widevine|playready|fairplay|clearkey|drm)/i;

function optionsOf(channel) {
  return Array.isArray(channel?.options) ? channel.options.map(String) : [];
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

export function auditChannels(channels, { checkedAt = new Date().toISOString() } = {}) {
  const entries = Array.isArray(channels) ? channels : [];
  const seen = new Set();
  const summary = {
    channels: entries.length,
    validLinks: 0,
    invalidLinks: 0,
    httpLinks: 0,
    duplicateLinks: 0,
    linksWithVlcOptions: 0,
    linksWithKodiOptions: 0,
    linksWithExtHttp: 0,
    linksWithDrmOrDashMarkers: 0,
    linksWithCredentialLikeQuery: 0,
  };

  for (const channel of entries) {
    const rawUrl = typeof channel?.url === 'string' ? channel.url.trim() : '';
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
      if (!['http:', 'https:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) throw new Error('Invalid URL');
      summary.validLinks += 1;
      if (parsedUrl.protocol === 'http:') summary.httpLinks += 1;
      const hasCredentialLikeData = Boolean(parsedUrl.username || parsedUrl.password)
        || [...parsedUrl.searchParams.keys()].some((key) => SENSITIVE_QUERY_KEY.test(key));
      if (hasCredentialLikeData) summary.linksWithCredentialLikeQuery += 1;
      const key = canonicalUrl(rawUrl);
      if (seen.has(key)) summary.duplicateLinks += 1;
      else seen.add(key);
    } catch {
      summary.invalidLinks += 1;
    }

    const options = optionsOf(channel);
    if (options.some((option) => /^#EXTVLCOPT:/i.test(option))) summary.linksWithVlcOptions += 1;
    if (options.some((option) => /^#KODIPROP:/i.test(option))) summary.linksWithKodiOptions += 1;
    if (options.some((option) => /^#EXTHTTP:/i.test(option))) summary.linksWithExtHttp += 1;
    if (options.some((option) => DRM_MARKER.test(option)) || DRM_MARKER.test(rawUrl) || /\.mpd(?:$|[?#])/i.test(rawUrl)) {
      summary.linksWithDrmOrDashMarkers += 1;
    }
  }

  const warnings = [];
  if (summary.invalidLinks) warnings.push({
    code: 'invalid-url',
    severity: 'error',
    count: summary.invalidLinks,
    message: 'Ada entri yang bukan URL HTTP/HTTPS valid.',
  });
  if (summary.httpLinks) warnings.push({
    code: 'unencrypted-http',
    severity: 'warning',
    count: summary.httpLinks,
    message: 'Sebagian link memakai HTTP tanpa enkripsi; player atau jaringan dapat menolaknya.',
  });
  if (summary.duplicateLinks) warnings.push({
    code: 'duplicate-url',
    severity: 'info',
    count: summary.duplicateLinks,
    message: 'Ada URL duplikat setelah fragment diabaikan; parameter query tetap dipertahankan.',
  });
  if (summary.linksWithVlcOptions || summary.linksWithKodiOptions || summary.linksWithExtHttp) warnings.push({
    code: 'player-specific-options',
    severity: 'info',
    count: Math.max(summary.linksWithVlcOptions, summary.linksWithKodiOptions, summary.linksWithExtHttp),
    message: 'Sebagian opsi playlist bergantung pada dukungan player dan versi aplikasi.',
  });
  if (summary.linksWithCredentialLikeQuery) warnings.push({
    code: 'credential-like-query',
    severity: 'warning',
    count: summary.linksWithCredentialLikeQuery,
    message: 'Ada URL dengan parameter mirip kredensial; audit tidak menyimpan atau menampilkan nilainya.',
  });
  if (summary.linksWithDrmOrDashMarkers) warnings.push({
    code: 'drm-or-dash',
    severity: 'warning',
    count: summary.linksWithDrmOrDashMarkers,
    message: 'Ada marker DASH/DRM yang umumnya tidak cocok untuk M3U HLS umum.',
  });

  return {
    version: 1,
    checkedAt,
    summary,
    warnings,
    playerNotes: [
      { player: 'VLC', note: 'Opsi #EXTVLCOPT dapat berlaku di VLC; aplikasi lain mungkin mengabaikannya.' },
      { player: 'Kodi', note: '#KODIPROP bergantung pada Kodi dan add-on InputStream yang sesuai.' },
      { player: 'Player IPTV lain', note: 'Dukungan #EXTHTTP, header, dan opsi M3U berbeda menurut aplikasi dan versi.' },
    ],
    limitation: 'Audit ini memeriksa struktur dan marker playlist, bukan menjalankan decoder atau menguji pemutaran pada player tertentu.',
  };
}
