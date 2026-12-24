const URL_TEXT = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+|\b(?:localhost|\[[0-9a-f:.]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5}(?:[/?#][^\s<>"']*)?|[/?#][^\s<>"']*)/gi;
const COOKIE_TEXT = /\bcookies?\s*[:=]\s*[^\r\n]+/gi;
const AUTHORIZATION_TEXT = /\b((?:proxy-)?authorization)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^\s,;]+(?:\s+[^\s,;]+)?/gi;
const BEARER_TEXT = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_TEXT = /\b(token|api[_-]?key|cookie|credential|signature|session|jwt|sig|auth|password|secret)\s*[:=]?\s*[^\s,;]+/gi;

function safeText(value, maxLength = 160) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(URL_TEXT, '[URL disembunyikan]')
    .replace(COOKIE_TEXT, 'cookie=[disembunyikan]')
    .replace(AUTHORIZATION_TEXT, '$1=[disembunyikan]')
    .replace(BEARER_TEXT, '[kredensial disembunyikan]')
    .replace(SENSITIVE_TEXT, '$1=[disembunyikan]')
    .trim()
    .slice(0, maxLength);
}

export function normalizeDiagnosticText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('id')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function sanitizeSupportInput(input = {}) {
  const values = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const secondsInput = values.hangAfterSeconds;
  const hasSeconds = secondsInput !== undefined && secondsInput !== null && String(secondsInput).trim() !== '';
  const seconds = hasSeconds ? Number(secondsInput) : Number.NaN;
  return {
    channel: safeText(values.channel, 120),
    tvgId: safeText(values.tvgId, 80),
    player: safeText(values.player, 80),
    device: safeText(values.device, 80),
    os: safeText(values.os, 80),
    network: safeText(values.network, 80),
    hangAfterSeconds: Number.isFinite(seconds) ? Math.max(0, Math.min(Math.round(seconds), 3_600)) : null,
    symptoms: safeText(values.symptoms, 400),
    multiPlayer: values.multiPlayer === true,
    consentToAI: values.consentToAI === true,
  };
}

function reportEntries(healthReport) {
  return [
    ...(Array.isArray(healthReport?.available) ? healthReport.available : []),
    ...(Array.isArray(healthReport?.unavailable) ? healthReport.unavailable : []),
  ];
}

export function findChannelEvidence(channelName, tvgId, healthReport) {
  const entries = reportEntries(healthReport);
  const wantedName = normalizeDiagnosticText(channelName);
  const wantedId = normalizeDiagnosticText(tvgId);
  if (!wantedName && !wantedId) return { match: null, matches: [] };

  const score = (entry) => {
    const entryName = normalizeDiagnosticText(entry?.name);
    const entryId = normalizeDiagnosticText(entry?.tvgId);
    if (wantedId && entryId === wantedId) return 4;
    if (wantedName && entryName === wantedName) return 3;
    if (wantedId && entryId.includes(wantedId)) return 2;
    if (wantedName && entryName.includes(wantedName)) return 1;
    return 0;
  };
  const matches = entries
    .map((entry) => ({ entry, score: score(entry) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score
      || String(right.entry.checkedAt || '').localeCompare(String(left.entry.checkedAt || '')));

  const bestScore = matches[0]?.score || 0;
  const bestMatches = bestScore >= 3 ? matches.filter((item) => item.score === bestScore) : [];
  const bestStatuses = new Set(bestMatches.map(({ entry }) => entry.status === 'available' ? 'available' : 'unavailable'));
  const ambiguous = bestStatuses.size > 1;

  return {
    match: ambiguous ? null : bestMatches[0]?.entry || null,
    ambiguous,
    matches: matches.slice(0, 5).map(({ entry }) => ({ name: safeText(entry.name, 120), tvgId: safeText(entry.tvgId, 80) })),
  };
}

export function classifyFailureReason(reason, httpStatus) {
  const text = String(reason || '').toLocaleLowerCase('id');
  const status = Number(httpStatus) || null;
  if (/tidak lagi maju|tidak maju|playlist hls tidak maju/.test(text)) return 'hls_stalled';
  if (/stream langsung macet|tidak ada data baru|tidak mengirim byte/.test(text)) return 'direct_stream_stalled';
  if (status === 401 || status === 403 || /unauthori[sz]ed|forbidden|akses ditolak/.test(text)) return 'access_denied';
  if (status === 429 || /too many requests|rate limit|terlalu banyak permintaan/.test(text)) return 'rate_limited';
  if (status === 404 || /not found|tidak ditemukan/.test(text)) return 'not_found';
  if (status >= 500 || /http 5\d\d|bad gateway|service unavailable/.test(text)) return 'upstream_server_error';
  if (/enotfound|econn|dns|koneksi gagal|ip privat|bukan ip publik/.test(text)) return 'network_or_dns';
  if (/bukan data media|html|respons hls tidak berisi/.test(text)) return 'non_media_response';
  if (/waktu tunggu|timeout|timed out/.test(text)) return 'timeout';
  if (!text && !status) return 'no_probe_result';
  return 'other';
}

function safeEvidence(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const reason = safeText(entry.reason || '', 300);
  return {
    status: entry.status === 'available' ? 'available' : 'unavailable',
    reason,
    method: safeText(entry.method, 100),
    httpStatus: Number.isInteger(entry.httpStatus) ? entry.httpStatus : null,
    checkedAt: safeText(entry.checkedAt, 40),
    sourceNames: Array.isArray(entry.sourceNames)
      ? entry.sourceNames.map((name) => safeText(name, 80)).slice(0, 8)
      : [],
  };
}

function safeList(values, { limit = 12, maxLength = 300 } = {}) {
  return Array.isArray(values)
    ? values.slice(0, limit).map((value) => safeText(value, maxLength)).filter(Boolean)
    : [];
}

function safeTimestamp(value) {
  const timestamp = Date.parse(String(value || ''));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString();
}

export function diagnoseChannel(input = {}, healthReport = {}) {
  const profile = sanitizeSupportInput(input);
  const { match, matches, ambiguous } = findChannelEvidence(profile.channel, profile.tvgId, healthReport);
  const evidence = safeEvidence(match);
  const nextSteps = [];
  let category = ambiguous ? 'ambiguous_match' : 'no_current_evidence';
  let confidence = 'rendah';
  let evidenceFresh = false;
  let aiEligible = false;
  let summary = ambiguous
    ? 'Ada beberapa hasil probe dengan kecocokan sama kuat tetapi statusnya berbeda; belum aman memilih satu sebagai bukti kanal ini.'
    : 'Belum ada hasil pemeriksaan yang cocok untuk kanal ini.';
  let observations = ambiguous ? ['Kecocokan nama/ID menghasilkan status probe yang bertentangan.'] : [];
  if (ambiguous) nextSteps.push('Masukkan tvg-id yang lebih spesifik atau periksa beberapa kandidat secara terpisah sebelum menyimpulkan.');

  if (evidence) {
    const failureKind = classifyFailureReason(evidence.reason, evidence.httpStatus);
    const method = evidence.method.toLocaleLowerCase('id');
    const probeIsLongRunning = method.includes('stability-window') || method.includes('direct-stream-stability');
    const checkedAt = Date.parse(evidence.checkedAt);
    const ageMs = Date.now() - checkedAt;
    const hasValidCheckedAt = Number.isFinite(checkedAt);
    const isStale = !hasValidCheckedAt || ageMs > 36 * 60 * 60 * 1_000 || ageMs < -5 * 60 * 1_000;
    evidenceFresh = !isStale;
    const availableProbeHasEnoughDepth = probeIsLongRunning || method === 'hls-later-segment';
    const unavailableProbeHasEvidence = evidence.status === 'unavailable' && Boolean(evidence.reason || evidence.httpStatus);
    aiEligible = evidenceFresh && (evidence.status === 'available' ? availableProbeHasEnoughDepth : unavailableProbeHasEvidence);

    if (evidence.status === 'unavailable') {
      category = failureKind;
      confidence = failureKind === 'other' ? 'rendah' : 'sedang';
      summary = `Probe terakhir menandai akses stream sebagai unavailable (${failureKind.replaceAll('_', ' ')}). Ini menunjukkan reachability gagal pada saat tes, bukan bukti tunggal bahwa kanal selalu mati.`;
      if (failureKind === 'hls_stalled') nextSteps.push('Bandingkan media sequence dan nama segmen pada dua atau lebih snapshot playlist; minta sumber memperbaiki manifest bila tidak bergerak.');
      else if (failureKind === 'direct_stream_stalled') nextSteps.push('Periksa apakah byte stream berhenti pada URL sumber yang sama, lalu bandingkan pada jaringan berbeda.');
      else if (failureKind === 'access_denied') nextSteps.push('Periksa pembatasan wilayah, masa berlaku akses, dan header yang memang diizinkan oleh pemilik sumber; jangan membagikan token/cookie.');
      else if (failureKind === 'network_or_dns') nextSteps.push('Uji DNS dan koneksi dari jaringan lain; error di checker dapat berasal dari jaringan pemeriksa, bukan player pengguna.');
      else if (failureKind === 'rate_limited') nextSteps.push('Tunggu sebelum mengulang probe dan periksa kebijakan pembatasan upstream; HTTP 429 tidak membuktikan stream rusak.');
      else if (failureKind === 'timeout') nextSteps.push('Ulangi pemeriksaan pada waktu berbeda dan bandingkan dengan respons upstream; timeout saja belum mengidentifikasi apakah penyebabnya ISP, CDN, atau sumber.');
      else nextSteps.push('Cocokkan status HTTP, alasan, dan waktu pemeriksaan dengan log player atau tes dari jaringan pengguna.');
    } else if (probeIsLongRunning) {
      category = 'probe_progressed';
      confidence = 'sedang';
      summary = 'Probe server melihat media sequence/segmen HLS maju atau byte stream terus diterima selama jendela stabilitas. Ini bukti progres di sisi checker, bukan bukti decoder player pengguna berhasil memutar.';
      nextSteps.push('Bandingkan hasil pada jaringan berbeda dan catat codec/format serta pesan log player saat berhenti.');
      nextSteps.push('Jika hanya satu perangkat/app yang gagal, periksa dukungan codec, kemampuan hardware, dan versi player.');
    } else if (method === 'hls-later-segment') {
      category = 'hls_later_segment_reachable';
      confidence = 'sedang';
      summary = 'Probe dapat mengakses segmen HLS VOD pada posisi playback sekitar 25 detik. Ini belum menguji decoder player atau kestabilan stream live.';
      nextSteps.push('Bandingkan codec/container dan log player pada titik berhenti; akses segmen dari checker belum membuktikan pemutaran di perangkat.');
    } else if (method === 'hls-short-vod') {
      category = 'hls_short_vod_segment_reachable';
      confidence = 'rendah';
      summary = 'Probe dapat mengakses segmen terakhir HLS VOD yang durasinya lebih pendek dari jendela uji. Pemeriksaan ini tidak membuktikan pemutaran berkelanjutan sampai 20–25 detik.';
      nextSteps.push('Uji playback penuh di player dan bandingkan dengan salinan VOD yang lebih panjang atau dengan log aplikasi.');
    } else {
      category = 'initial_reachability_only';
      confidence = 'rendah';
      summary = 'Pemeriksaan yang tersimpan hanya membuktikan playlist/segmen awal atau byte awal dapat diakses; belum menguji progres setelah sekitar 20–25 detik.';
      nextSteps.push('Jalankan refresh setelah probe berkelanjutan tersedia, lalu lihat apakah media sequence dan segmen terbaru bergerak.');
      nextSteps.push('Simpan waktu berhenti dan pesan error player untuk membedakan manifest macet dari masalah decoder.');
    }

    observations = [
      `Status probe: ${evidence.status}`,
      `Metode: ${evidence.method || 'tidak dicatat'}`,
      `HTTP: ${evidence.httpStatus ?? 'tidak tersedia'}`,
      `Diperiksa: ${evidence.checkedAt || 'waktu tidak tersedia'}`,
      ...(evidence.reason ? [`Alasan: ${evidence.reason}`] : []),
    ];
    if (!hasValidCheckedAt) observations.push('Waktu probe tidak tersedia; kebaruan bukti tidak dapat dipastikan.');
    else if (ageMs < -5 * 60 * 1_000) observations.push('Waktu probe terlihat berada jauh di masa depan; periksa jam/sumber data sebelum memakai hasil ini.');
    else if (isStale) observations.push('Hasil probe lebih lama dari 36 jam; gunakan sebagai petunjuk historis saja.');
  }

  if (profile.multiPlayer) {
    observations.push('Pengguna melaporkan masalah pada lebih dari satu player/perangkat.');
    nextSteps.unshift('Karena lintas player/perangkat, periksa sumber stream dan jaringan bersama lebih dulu; bandingkan juga melalui koneksi internet berbeda.');
    if (evidence?.status === 'available' && !category.includes('stalled')) {
      summary += ' Laporan lintas player membuat sumber/jaringan bersama tetap perlu diperiksa, meski checker melihat progres.';
    }
  }

  if (profile.hangAfterSeconds !== null) observations.push(`Hang dilaporkan sekitar ${profile.hangAfterSeconds} detik.`);
  if (profile.player) observations.push(`Player: ${profile.player}`);
  if (profile.device || profile.os) observations.push(`Perangkat/OS: ${[profile.device, profile.os].filter(Boolean).join(' · ')}`);
  if (profile.network) observations.push(`Jaringan: ${profile.network}`);
  if (profile.symptoms) observations.push(`Gejala: ${profile.symptoms}`);
  if (!nextSteps.length) nextSteps.push('Pastikan nama kanal cocok dengan playlist aktif, lalu jalankan probe terbaru sebelum menyimpulkan penyebab.');

  return {
    version: 1,
    channel: profile.channel || 'Kanal tidak disebutkan',
    tvgId: profile.tvgId,
    category,
    confidence,
    evidenceFresh,
    aiEligible,
    summary,
    observations,
    nextSteps,
    possibleMatches: matches,
    evidence,
    limitation: 'Asisten ini memeriksa metadata dan reachability. Ia tidak memutar video, tidak menganalisis frame/audio, dan tidak menjamin hak akses atau redistribusi.',
  };
}

export function buildSupportReport(input, diagnosis, { createdAt = new Date().toISOString() } = {}) {
  const profile = sanitizeSupportInput(input);
  const values = diagnosis && typeof diagnosis === 'object' && !Array.isArray(diagnosis) ? diagnosis : {};
  return {
    schemaVersion: 1,
    createdAt: safeTimestamp(createdAt),
    report: {
      channel: profile.channel || 'Tidak disebutkan',
      tvgId: profile.tvgId || null,
      player: profile.player || null,
      device: profile.device || null,
      os: profile.os || null,
      network: profile.network || null,
      hangAfterSeconds: profile.hangAfterSeconds,
      multiPlayer: profile.multiPlayer,
      symptoms: profile.symptoms || null,
    },
    diagnosis: {
      category: safeText(values.category, 80),
      confidence: safeText(values.confidence, 40),
      evidenceFresh: values.evidenceFresh === true,
      summary: safeText(values.summary, 400),
      observations: safeList(values.observations),
      nextSteps: safeList(values.nextSteps, { limit: 8, maxLength: 240 }),
      evidence: safeEvidence(values.evidence),
      limitation: safeText(values.limitation, 300),
    },
    privacy: 'Laporan ini tidak menyertakan URL stream, query token, cookie, atau header autentikasi.',
  };
}
