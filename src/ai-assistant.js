const DEFAULT_AI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const AI_TIMEOUT_MS = 15_000;
const MAX_AI_RESPONSE_CHARS = 4_000;
const URL_TEXT = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+|\b(?:localhost|\[[0-9a-f:.]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5}(?:[/?#][^\s<>"']*)?|[/?#][^\s<>"']*)/gi;
const AUTHORIZATION_TEXT = /\b((?:proxy-)?authorization)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^\s,;]+(?:\s+[^\s,;]+)?/gi;
const COOKIE_TEXT = /\bcookies?\s*[:=]\s*[^\r\n]+/gi;
const BEARER_TEXT = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_TEXT = /\b(access[_-]?token|refresh[_-]?token|token|api[_-]?(?:key|token)|credential|signature|session|jwt|sig|auth|cookie|password|secret)\s*[:=]\s*[^\s,;]+/gi;
const SENSITIVE_ENDPOINT_QUERY = /(?:token|secret|credential|signature|authorization|auth|session|password|api[_-]?key|^jwt$|^sig$)/i;

function safeText(value, maxLength = 240) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(URL_TEXT, '[URL disembunyikan]')
    .replace(AUTHORIZATION_TEXT, '$1=[disembunyikan]')
    .replace(COOKIE_TEXT, 'cookie=[disembunyikan]')
    .replace(BEARER_TEXT, '[kredensial disembunyikan]')
    .replace(SENSITIVE_TEXT, '$1=[disembunyikan]')
    .trim()
    .slice(0, maxLength);
}

function safeList(values, { limit = 8, maxLength = 240 } = {}) {
  return Array.isArray(values)
    ? values.slice(0, limit).map((value) => safeText(value, maxLength)).filter(Boolean)
    : [];
}

function safeProfile(profile = {}) {
  const values = profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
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
  };
}

function safeEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object') return null;
  return {
    status: ['available', 'unavailable'].includes(evidence.status) ? evidence.status : 'unknown',
    reason: safeText(evidence.reason, 300),
    method: safeText(evidence.method, 100),
    httpStatus: Number.isInteger(evidence.httpStatus) ? evidence.httpStatus : null,
    checkedAt: safeText(evidence.checkedAt, 40),
    sourceNames: safeList(evidence.sourceNames, { limit: 8, maxLength: 80 }),
  };
}

function safeDiagnosis(diagnosis = {}) {
  const values = diagnosis && typeof diagnosis === 'object' && !Array.isArray(diagnosis) ? diagnosis : {};
  return {
    category: safeText(values.category, 80),
    confidence: safeText(values.confidence, 40),
    evidenceFresh: values.evidenceFresh === true,
    aiEligible: values.aiEligible === true,
    summary: safeText(values.summary, 400),
    observations: safeList(values.observations, { limit: 12, maxLength: 240 }),
    nextSteps: safeList(values.nextSteps, { limit: 8, maxLength: 240 }),
    evidence: safeEvidence(values.evidence),
    limitation: safeText(values.limitation, 300),
  };
}

function configuredEndpoint(environment) {
  const raw = environment.SAKTV_AI_ENDPOINT || DEFAULT_AI_ENDPOINT;
  try {
    const endpoint = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(endpoint.hostname.toLowerCase());
    if (endpoint.username || endpoint.password) return null;
    if ([...endpoint.searchParams.keys()].some((key) => SENSITIVE_ENDPOINT_QUERY.test(key))) return null;
    endpoint.hash = '';
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) return null;
    return { url: endpoint.href, loopback };
  } catch {
    return null;
  }
}

function modelAllowedForEndpoint(endpoint, model) {
  if (!endpoint || !model) return false;
  const hostname = new URL(endpoint.url).hostname.toLowerCase();
  const isOpenRouter = hostname === 'openrouter.ai' || hostname.endsWith('.openrouter.ai');
  return !isOpenRouter || model === 'openrouter/free' || model.endsWith(':free');
}

function assistantConfig(environment = process.env) {
  const endpoint = configuredEndpoint(environment);
  const model = String(environment.SAKTV_AI_MODEL || '').trim().slice(0, 120);
  const apiKey = String(environment.SAKTV_AI_API_KEY || '').trim();
  const enabled = Boolean(endpoint && model && modelAllowedForEndpoint(endpoint, model) && (apiKey || endpoint.loopback));
  return { endpoint, model, apiKey, enabled };
}

export function aiCapabilities(environment = process.env) {
  const config = assistantConfig(environment);
  return {
    enabled: config.enabled,
    consentRequired: true,
    mode: config.enabled ? (config.endpoint.loopback ? 'local-compatible' : 'remote-compatible') : 'disabled',
  };
}

function responseText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim().slice(0, MAX_AI_RESPONSE_CHARS);
  if (Array.isArray(content)) {
    return content.map((part) => typeof part?.text === 'string' ? part.text : '')
      .join('\n').trim().slice(0, MAX_AI_RESPONSE_CHARS);
  }
  return '';
}

async function callAssistant({ systemPrompt, userPayload, environment = process.env, fetchImpl = globalThis.fetch }) {
  const config = assistantConfig(environment);
  if (!config.enabled) throw new Error('Asisten AI belum dikonfigurasi pada server.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch API tidak tersedia untuk asisten AI.');

  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  let response;
  try {
    response = await fetchImpl(config.endpoint.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(userPayload) },
        ],
      }),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Tidak dapat menghubungi penyedia AI atau permintaan melewati batas waktu.');
  }

  if (!response.ok) throw new Error(`Penyedia AI merespons HTTP ${response.status}.`);
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Respons penyedia AI bukan JSON yang valid.');
  }
  const text = responseText(payload);
  if (!text) throw new Error('Penyedia AI tidak mengembalikan teks diagnosis.');
  return text;
}

export async function summarizeDiagnosis({ profile, diagnosis, consentToAI = false, environment, fetchImpl } = {}) {
  if (consentToAI !== true) throw new Error('Persetujuan eksplisit untuk AI diperlukan.');
  const safe = safeDiagnosis(diagnosis);
  if (!safe.evidence || safe.evidence.status === 'unknown' || !safe.evidenceFresh || !safe.aiEligible) {
    throw new Error('Ringkasan AI menunggu hasil probe terbaru yang cukup.');
  }

  return callAssistant({
    environment,
    fetchImpl,
    systemPrompt: [
      'Anda asisten troubleshooting IPTV yang berhati-hati.',
      'Gunakan hanya data yang diberikan; jangan menganggap gejala pengguna sebagai fakta probe.',
      'Pisahkan jawaban menjadi: Fakta probe (hanya status/metode/waktu/HTTP/alasan yang tercatat), Laporan pengguna, Dugaan (beri label hipotesis), dan Langkah berikutnya.',
      'Jika hasil probe tidak membuktikan pemutaran decoder atau penyebab, katakan dengan jelas.',
      'Jangan mengklaim sudah memutar video atau melihat log yang tidak tersedia.',
      'Jangan meminta password, cookie, bearer token, API key, atau URL stream.',
      'Jawab ringkas dalam Bahasa Indonesia.',
    ].join(' '),
    userPayload: { profile: safeProfile(profile), diagnosis: safe },
  });
}

export async function suggestChannelMetadata({ metadata, consentToAI = false, environment, fetchImpl } = {}) {
  if (consentToAI !== true) throw new Error('Persetujuan eksplisit untuk AI diperlukan.');
  const safeMetadata = {
    name: safeText(metadata?.name, 120),
    currentTvgId: safeText(metadata?.tvgId, 80),
    currentCategory: safeText(metadata?.group, 80),
    sourceNames: safeList(metadata?.sourceNames, { limit: 8, maxLength: 80 }),
  };
  if (!safeMetadata.name) throw new Error('Pilih kanal sebelum meminta saran metadata.');

  return callAssistant({
    environment,
    fetchImpl,
    systemPrompt: [
      'Anda membantu meninjau metadata katalog siaran publik.',
      'Berikan saran saja, jangan menganggap identitas, kategori, hak siar, atau sumber telah terverifikasi.',
      'Jangan membuat URL, ID resmi, atau klaim hak cipta yang tidak ada pada data.',
      'Jawab dalam Bahasa Indonesia dan selalu tandai bagian yang perlu diverifikasi manusia.',
      'Jangan pernah menyarankan perubahan otomatis; hasil harus ditinjau manusia.',
    ].join(' '),
    userPayload: safeMetadata,
  });
}
