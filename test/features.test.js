import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSupportReport,
  classifyFailureReason,
  diagnoseChannel,
  findChannelEvidence,
  sanitizeSupportInput,
} from '../public/diagnostics.js';
import { auditChannels } from '../public/playlist-audit.js';
import { matchesChannelQuery, searchHint } from '../public/search.js';
import { aiCapabilities, suggestChannelMetadata, summarizeDiagnosis } from '../src/ai-assistant.js';
import { appendHealthSnapshot, createHealthSnapshot } from '../src/health-history.js';

const checkedAt = '2026-12-21T10:00:00.000Z';

function healthReport() {
  return {
    checkedAt,
    method: 'HTTP GET; repeated HLS playlist progress/segment around 25 seconds',
    summary: { candidates: 1, checked: 1, available: 1, unavailable: 0 },
    available: [{
      name: 'Metro TV',
      tvgId: 'MetroTV.id',
      url: 'https://private.example.test/live.m3u8?token=stream-secret',
      sources: ['dhanytv'],
      sourceNames: ['DhanyTV'],
      status: 'available',
      reason: 'Playlist HLS maju dan segmen terbaru terjangkau.',
      checkedAt,
      method: 'hls-stability-window',
      httpStatus: 200,
    }],
    unavailable: [],
  };
}

test('input diagnosis dan laporan dukungan menyamarkan URL, bearer, cookie, token, serta angka kosong', () => {
  const profile = sanitizeSupportInput({
    channel: 'Metro TV https://private.example.test/live?token=channel-secret',
    hangAfterSeconds: '',
    symptoms: 'Authorization: Bearer auth-secret. Cookie: session=cookie-secret; token=plain-secret.',
    consentToAI: true,
  });
  assert.equal(profile.hangAfterSeconds, null);
  assert.equal(profile.consentToAI, true);
  const serializedProfile = JSON.stringify(profile);
  for (const secret of ['private.example.test', 'channel-secret', 'auth-secret', 'cookie-secret', 'plain-secret']) {
    assert.equal(serializedProfile.includes(secret), false, `${secret} tidak boleh tersisa`);
  }

  const diagnosis = diagnoseChannel(profile, healthReport());
  const report = buildSupportReport(profile, diagnosis, { createdAt: checkedAt });
  const serializedReport = JSON.stringify(report);
  assert.equal(Object.hasOwn(report.report, 'consentToAI'), false);
  assert.equal(serializedReport.includes('private.example.test'), false);
  assert.equal(serializedReport.includes('stream-secret'), false);
  assert.equal(serializedReport.includes('auth-secret'), false);
  assert.equal(serializedReport.includes('cookie-secret'), false);

  const defensiveReport = buildSupportReport({}, {
    category: 'probe https://unsafe.example.test/stream?token=report-secret',
    confidence: 'high',
    summary: 'Authorization: Bearer report-auth-secret',
    observations: ['Cookie: session=report-cookie-secret'],
    nextSteps: ['Check https://next.example.test/?api_key=report-key-secret'],
    evidence: {
      status: 'available',
      checkedAt,
      reason: 'https://evidence.example.test/live?token=evidence-secret',
      url: 'https://omitted.example.test/?token=omitted-secret',
    },
    limitation: 'https://limit.example.test/?secret=limit-secret',
  }, { createdAt: 'https://timestamp.example.test/?token=time-secret' });
  const defensiveText = JSON.stringify(defensiveReport);
  for (const secret of ['unsafe.example.test', 'report-secret', 'report-auth-secret', 'report-cookie-secret', 'next.example.test', 'report-key-secret', 'evidence.example.test', 'evidence-secret', 'omitted.example.test', 'limit.example.test', 'limit-secret', 'timestamp.example.test', 'time-secret']) {
    assert.equal(defensiveText.includes(secret), false, `${secret} harus disamarkan dari laporan dukungan`);
  }

  const plainUrls = sanitizeSupportInput({
    symptoms: 'example.test/live?token=plain-url-secret and 127.0.0.1:8080/stream?auth=ip-url-secret',
  });
  for (const secret of ['example.test', 'plain-url-secret', '127.0.0.1', 'ip-url-secret']) {
    assert.equal(JSON.stringify(plainUrls).includes(secret), false, `${secret} tidak boleh tersisa`);
  }
});

test('diagnosis memakai hasil probe yang cocok dan membatasi kesimpulan sesuai metode', () => {
  const result = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, healthReport());
  assert.equal(result.category, 'probe_progressed');
  assert.equal(result.confidence, 'sedang');
  assert.match(result.summary, /bukan bukti decoder player/i);
  assert.equal(result.evidence.httpStatus, 200);
  assert.equal(result.evidence.method, 'hls-stability-window');
  assert.equal(JSON.stringify(result).includes('private.example.test'), false);
});

test('AI diagnosis menunggu probe segmen lanjutan/stabil dan waktu pemeriksaan yang baru', () => {
  const report = healthReport();
  report.available[0].method = 'hls-first-segment';
  report.available[0].checkedAt = new Date().toISOString();
  const initialOnly = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(initialOnly.evidenceFresh, true);
  assert.equal(initialOnly.aiEligible, false);

  report.available[0].method = 'hls-stability-window';
  const sustained = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(sustained.evidenceFresh, true);
  assert.equal(sustained.aiEligible, true);

  report.available[0].checkedAt = new Date(Date.now() - 48 * 60 * 60 * 1_000).toISOString();
  const stale = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(stale.evidenceFresh, false);
  assert.equal(stale.aiEligible, false);
});

test('diagnosis membedakan segmen HLS lanjutan dari stream live yang stabil', () => {
  const report = healthReport();
  report.available[0].checkedAt = new Date().toISOString();
  report.available[0].method = 'hls-later-segment';
  report.available[0].reason = 'Segmen HLS pada sekitar 25000 ms playback terjangkau.';
  const laterSegment = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(laterSegment.category, 'hls_later_segment_reachable');
  assert.equal(laterSegment.aiEligible, true);
  assert.match(laterSegment.summary, /posisi playback sekitar 25 detik/i);

  report.available[0].method = 'hls-short-vod';
  const shortVod = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(shortVod.category, 'hls_short_vod_segment_reachable');
  assert.equal(shortVod.aiEligible, false);
  assert.match(shortVod.summary, /tidak membuktikan pemutaran berkelanjutan/i);
});

test('diagnosis menghindari bukti salah jika kecocokan teratas memiliki status bertentangan', () => {
  const report = healthReport();
  report.unavailable.push({
    ...report.available[0],
    url: 'https://another.example.test/live.m3u8',
    status: 'unavailable',
    reason: 'HTTP 403 Forbidden',
  });
  const found = findChannelEvidence('Metro TV', 'MetroTV.id', report);
  const result = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(found.ambiguous, true);
  assert.equal(found.match, null);
  assert.equal(result.category, 'ambiguous_match');
  assert.equal(result.evidence, null);
  assert.ok(result.nextSteps.some((step) => /tvg-id/i.test(step)));
});

test('klasifikasi alasan probe mengenali kegagalan HLS, stream langsung, jaringan, akses, dan HTTP 429', () => {
  assert.equal(classifyFailureReason('Playlist HLS tidak lagi maju selama 10 detik.'), 'hls_stalled');
  assert.equal(classifyFailureReason('Stream langsung macet: tidak ada byte baru.', 200), 'direct_stream_stalled');
  assert.equal(classifyFailureReason('Koneksi gagal (ECONNRESET).'), 'network_or_dns');
  assert.equal(classifyFailureReason('HTTP 403 Forbidden', 403), 'access_denied');
  assert.equal(classifyFailureReason('HTTP 429 Too Many Requests', 429), 'rate_limited');

  const report = healthReport();
  const [record] = report.available;
  report.available = [];
  report.unavailable = [{
    ...record,
    status: 'unavailable',
    reason: 'HTTP 429 Too Many Requests',
    httpStatus: 429,
    checkedAt: new Date().toISOString(),
  }];
  const result = diagnoseChannel({ channel: 'Metro TV', tvgId: 'MetroTV.id' }, report);
  assert.equal(result.category, 'rate_limited');
  assert.match(result.nextSteps.join(' '), /HTTP 429/i);
});

test('pencarian lokal memakai sinonim dan mengabaikan kata umum Bahasa Indonesia', () => {
  const kids = { name: 'Nusa Kids', group: 'Kids' };
  const news = { name: 'Metro TV', group: 'News' };
  assert.equal(matchesChannelQuery(kids, 'tolong carikan channel anak-anak'), true);
  assert.equal(matchesChannelQuery(news, 'berita'), true);
  assert.equal(matchesChannelQuery(news, 'anak'), false);
  assert.match(searchHint('olahraga'), /olahraga → sport/);
});

test('riwayat health hanya menyimpan agregat dan mempertahankan batas snapshot', () => {
  const report = {
    checkedAt,
    method: 'HTTP GET; repeated HLS progress',
    summary: { candidates: 2, checked: 2, available: 1, unavailable: 1 },
    available: [{ status: 'available', sources: ['dhanytv'] }],
    unavailable: [{
      status: 'unavailable',
      sources: ['dhanytv'],
      reason: 'HTTP 403 Forbidden',
      httpStatus: 403,
      url: 'https://private.example.test/live?token=history-secret',
    }],
  };
  const snapshot = createHealthSnapshot(report);
  assert.equal(snapshot.candidates, 2);
  assert.equal(snapshot.available, 1);
  assert.equal(snapshot.unavailable, 1);
  assert.deepEqual(snapshot.bySource, [{ id: 'dhanytv', candidates: 2, available: 1, unavailable: 1 }]);
  assert.equal(snapshot.failureKinds[0].kind, 'access_denied');
  assert.equal(JSON.stringify(snapshot).includes('history-secret'), false);
  assert.equal(JSON.stringify(snapshot).includes('private.example.test'), false);
  assert.equal(createHealthSnapshot(null).candidates, 0);
  assert.equal(createHealthSnapshot({ checkedAt, available: [null], unavailable: [42], summary: null }).checked, 0);

  const history = appendHealthSnapshot({ snapshots: [
    {
      checkedAt: '2026-12-19T10:00:00.000Z',
      url: 'https://old.example.test/live?token=old-history-secret',
      apiKey: 'old-key-secret',
      bySource: [{ id: 'dhanytv', candidates: 1, available: 1, unavailable: 0 }],
    },
    { checkedAt: '2026-12-20T10:00:00.000Z' },
  ] }, report, { limit: 2 });
  assert.equal(history.snapshots.length, 2);
  assert.equal(JSON.stringify(history).includes('old-history-secret'), false);
  assert.equal(JSON.stringify(history).includes('old-key-secret'), false);
  assert.equal(history.snapshots.at(-1).checkedAt, checkedAt);
});

test('audit M3U melaporkan risiko struktur tanpa menyimpan URL atau query kredensial', () => {
  const result = auditChannels([
    {
      name: 'News',
      url: 'http://stream.example.test/news.m3u8?token=audit-secret',
      options: ['#EXTVLCOPT:http-user-agent=VLC', '#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha', '#EXTHTTP:{"X-Test":"1"}'],
    },
    { name: 'News copy', url: 'http://stream.example.test/news.m3u8?token=audit-secret', options: [] },
    { name: 'DRM URL', url: 'https://license.example.test/manifest.m3u8?license_type=widevine', options: [] },
    { name: 'Broken', url: 'file:///tmp/private.m3u8', options: [] },
  ], { checkedAt });
  assert.equal(result.summary.channels, 4);
  assert.equal(result.summary.invalidLinks, 1);
  assert.equal(result.summary.httpLinks, 2);
  assert.equal(result.summary.duplicateLinks, 1);
  assert.equal(result.summary.linksWithCredentialLikeQuery, 2);
  assert.equal(result.summary.linksWithDrmOrDashMarkers, 2);
  assert.equal(result.summary.linksWithVlcOptions, 1);
  assert.equal(result.summary.linksWithKodiOptions, 1);
  assert.equal(JSON.stringify(result).includes('audit-secret'), false);
  assert.equal(JSON.stringify(result).includes('stream.example.test'), false);
});

test('adapter AI mewajibkan consent dan mengirim payload terbatas yang sudah disamarkan', async () => {
  const environment = {
    SAKTV_AI_ENDPOINT: 'https://assistant.example.test/v1/chat/completions',
    SAKTV_AI_MODEL: 'test-model',
    SAKTV_AI_API_KEY: 'server-api-key-secret',
  };
  assert.equal(aiCapabilities(environment).enabled, true);
  assert.equal(aiCapabilities(environment).consentRequired, true);
  assert.equal(aiCapabilities({
    ...environment,
    SAKTV_AI_ENDPOINT: 'https://openrouter.ai/api/v1/chat/completions',
    SAKTV_AI_MODEL: 'openrouter/free',
  }).enabled, true);
  assert.equal(aiCapabilities({
    ...environment,
    SAKTV_AI_ENDPOINT: 'https://openrouter.ai/api/v1/chat/completions',
    SAKTV_AI_MODEL: 'provider/paid-model',
  }).enabled, false);
  assert.equal(aiCapabilities({
    ...environment,
    SAKTV_AI_ENDPOINT: 'https://assistant.example.test/v1/chat/completions?token=url-secret',
  }).enabled, false);
  assert.equal(aiCapabilities({
    ...environment,
    SAKTV_AI_ENDPOINT: 'http://assistant.example.test/v1/chat/completions',
  }).enabled, false);
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, ...options };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Fakta probe: HTTP 200. Dugaan: kemungkinan codec.' } }] }),
    };
  };
  const diagnosis = {
    category: 'probe_progressed',
    confidence: 'sedang',
    summary: 'Probe melihat progres https://probe.example.test/?token=diagnosis-secret.',
    observations: ['Authorization: Bearer observation-secret', 'Cookie: session=cookie-secret'],
    nextSteps: ['Bandingkan player.'],
    evidenceFresh: true,
    aiEligible: true,
    evidence: {
      status: 'available',
      reason: 'HTTP 200 https://media.example.test/live?token=evidence-secret',
      method: 'hls-stability-window',
      httpStatus: 200,
      checkedAt: new Date().toISOString(),
      sourceNames: ['DhanyTV'],
    },
  };
  let calls = 0;
  const countedFetch = async (...args) => { calls += 1; return fetchImpl(...args); };
  await assert.rejects(summarizeDiagnosis({ profile: {}, diagnosis, environment, fetchImpl: countedFetch }), /persetujuan/i);
  await assert.rejects(summarizeDiagnosis({ profile: {}, diagnosis: { ...diagnosis, evidence: null }, consentToAI: true, environment, fetchImpl: countedFetch }), /probe terbaru/i);
  await assert.rejects(summarizeDiagnosis({ profile: {}, diagnosis: { ...diagnosis, aiEligible: false }, consentToAI: true, environment, fetchImpl: countedFetch }), /probe terbaru/i);
  assert.equal(calls, 0);

  const summary = await summarizeDiagnosis({
    consentToAI: true,
    profile: {
      channel: 'Metro TV https://stream.example.test/live?token=profile-secret',
      symptoms: 'Authorization: Bearer auth-secret. Cookie: session=user-cookie-secret',
      hangAfterSeconds: '',
    },
    diagnosis,
    environment,
    fetchImpl: countedFetch,
  });
  assert.match(summary, /Fakta probe/);
  assert.equal(request.url, environment.SAKTV_AI_ENDPOINT);
  assert.equal(request.headers.Authorization, 'Bearer server-api-key-secret');
  const body = JSON.parse(request.body);
  const outboundText = JSON.stringify(body);
  for (const secret of [
    'profile-secret', 'auth-secret', 'user-cookie-secret', 'diagnosis-secret',
    'observation-secret', 'cookie-secret', 'evidence-secret', 'server-api-key-secret',
  ]) {
    assert.equal(outboundText.includes(secret), false, `${secret} tidak boleh dikirim di payload`);
  }
  assert.equal(outboundText.includes('stream.example.test'), false);
  assert.match(body.messages[0].content, /Fakta probe/);
});

test('saran metadata AI memerlukan consent dan hanya meneruskan metadata tanpa URL/token', async () => {
  const environment = {
    SAKTV_AI_ENDPOINT: 'https://assistant.example.test/v1/chat/completions',
    SAKTV_AI_MODEL: 'test-model',
    SAKTV_AI_API_KEY: 'server-api-key-secret',
  };
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, ...options };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Kategori: Berita; tinjau manusia.' } }] }) };
  };
  await assert.rejects(suggestChannelMetadata({ metadata: { name: 'Metro TV' }, environment, fetchImpl }), /persetujuan/i);
  await suggestChannelMetadata({
    consentToAI: true,
    metadata: {
      name: 'Metro TV https://private.example.test/channel?token=metadata-secret',
      tvgId: 'MetroTV.id token=id-secret',
      group: 'News api_key=group-secret',
      sourceNames: ['DhanyTV', 'https://source.example.test?sig=source-secret'],
      url: 'https://ignored.example.test/?token=ignored-secret',
    },
    environment,
    fetchImpl,
  });
  const body = JSON.parse(request.body);
  const outboundText = JSON.stringify(body);
  for (const secret of ['private.example.test', 'metadata-secret', 'id-secret', 'group-secret', 'source.example.test', 'source-secret', 'ignored-secret']) {
    assert.equal(outboundText.includes(secret), false, `${secret} tidak boleh dikirim`);
  }
  assert.equal(outboundText.includes('ignored.example.test'), false);
});
