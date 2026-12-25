const TRANSCRIPTION_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions';
const SPEECH_ENDPOINT = 'https://openrouter.ai/api/v1/audio/speech';
const DEFAULT_TRANSCRIPTION_MODEL = 'fish-audio/transcribe-2-pro:free';
const DEFAULT_SPEECH_MODEL = 'fish-audio/s3-pro:free';
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_SPEECH_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_SPEECH_TEXT_CHARS = 2_000;
const AUDIO_TIMEOUT_MS = 55_000;
const SUPPORTED_AUDIO_FORMATS = new Map([
  ['audio/webm', 'webm'],
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/aac', 'aac'],
  ['audio/flac', 'flac'],
]);

function serviceError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function configuredAudio(environment = {}) {
  return {
    apiKey: String(environment.SAKTV_AI_API_KEY || '').trim(),
    transcriptionModel: String(environment.SAKTV_STT_MODEL || DEFAULT_TRANSCRIPTION_MODEL).trim().slice(0, 120),
    speechModel: String(environment.SAKTV_TTS_MODEL || DEFAULT_SPEECH_MODEL).trim().slice(0, 120),
  };
}

function isFreeAudioModel(model) {
  return model.endsWith(':free');
}

export function audioCapabilities(environment = {}) {
  const configured = configuredAudio(environment);
  return {
    transcription: Boolean(configured.apiKey && isFreeAudioModel(configured.transcriptionModel)),
    speech: Boolean(configured.apiKey && isFreeAudioModel(configured.speechModel)),
    consentRequired: true,
  };
}

function assertConsentAndKey(consentToAI, apiKey) {
  if (consentToAI !== true) throw serviceError('Persetujuan untuk menggunakan layanan audio diperlukan.', 400);
  if (!apiKey) throw serviceError('Layanan audio belum dikonfigurasi pada server.', 503);
}

function assertFreeAudioModel(model, label) {
  if (!isFreeAudioModel(model)) {
    throw serviceError(`${label} dinonaktifkan: hanya slug model OpenRouter berakhiran :free yang diizinkan.`, 503);
  }
}

async function upstreamError(response, label) {
  if (response.status === 429) {
    throw serviceError(`${label} sedang dibatasi (HTTP 429). Coba lagi nanti.`, 429);
  }
  if (response.status === 401 || response.status === 403) {
    throw serviceError(`${label} menolak kunci API (HTTP ${response.status}).`, 502);
  }
  throw serviceError(`${label} gagal (HTTP ${response.status}).`, 502);
}

async function readAudioResponse(response) {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_SPEECH_AUDIO_BYTES) {
    throw serviceError('Audio hasil terlalu besar (maksimal 10 MB).', 502);
  }
  if (!response.body) return new ArrayBuffer(0);

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_SPEECH_AUDIO_BYTES) {
        await reader.cancel();
        throw serviceError('Audio hasil terlalu besar (maksimal 10 MB).', 502);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const audio = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return audio.buffer;
}

export async function transcribeAudio({ file, consentToAI = false, environment = {}, fetchImpl = globalThis.fetch } = {}) {
  const configured = configuredAudio(environment);
  assertConsentAndKey(consentToAI, configured.apiKey);
  assertFreeAudioModel(configured.transcriptionModel, 'Transkripsi');
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size) || file.size <= 0) {
    throw serviceError('Rekaman audio kosong atau tidak valid.', 400);
  }
  if (file.size > MAX_AUDIO_BYTES) throw serviceError('Ukuran rekaman terlalu besar (maksimal 5 MB).', 413);
  if (typeof fetchImpl !== 'function') throw serviceError('Fetch API tidak tersedia untuk transkripsi.', 500);

  const audioType = String(file.type || 'audio/webm').split(';')[0].trim().toLowerCase();
  const audioFormat = SUPPORTED_AUDIO_FORMATS.get(audioType);
  if (!audioFormat) throw serviceError('Format audio tidak didukung. Gunakan WebM, Ogg, MP4/M4A, WAV, MP3, AAC, atau FLAC.', 415);
  const audioBytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < audioBytes.length; offset += 32 * 1024) {
    binary += String.fromCharCode(...audioBytes.subarray(offset, Math.min(offset + 32 * 1024, audioBytes.length)));
  }
  const base64Audio = btoa(binary);

  let response;
  try {
    response = await fetchImpl(TRANSCRIPTION_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${configured.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: configured.transcriptionModel,
        input_audio: {
          data: base64Audio,
          format: audioFormat,
        },
        response_format: 'json',
      }),
      signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
    });
  } catch {
    throw serviceError('Tidak dapat menghubungi layanan transkripsi atau permintaan melewati batas waktu.', 502);
  }

  if (!response.ok) await upstreamError(response, 'Layanan transkripsi');
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw serviceError('Respons transkripsi bukan JSON yang valid.', 502);
  }
  const text = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 2_000) : '';
  if (!text) throw serviceError('Layanan transkripsi tidak menghasilkan teks.', 502);
  return { text };
}

export async function synthesizeSpeech({ text, consentToAI = false, environment = {}, fetchImpl = globalThis.fetch } = {}) {
  const configured = configuredAudio(environment);
  assertConsentAndKey(consentToAI, configured.apiKey);
  assertFreeAudioModel(configured.speechModel, 'Sintesis suara');
  const input = String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  if (!input) throw serviceError('Tidak ada teks untuk dibacakan.', 400);
  if (input.length > MAX_SPEECH_TEXT_CHARS) throw serviceError('Teks terlalu panjang untuk dibacakan (maksimal 2.000 karakter).', 413);
  if (typeof fetchImpl !== 'function') throw serviceError('Fetch API tidak tersedia untuk sintesis suara.', 500);

  let response;
  try {
    response = await fetchImpl(SPEECH_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${configured.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        model: configured.speechModel,
        input,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
    });
  } catch {
    throw serviceError('Tidak dapat menghubungi layanan suara atau permintaan melewati batas waktu.', 502);
  }

  if (!response.ok) await upstreamError(response, 'Layanan suara');
  const contentType = String(response.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('audio/')) throw serviceError('Layanan suara tidak mengembalikan audio.', 502);
  const audio = await readAudioResponse(response);
  if (!audio.byteLength) throw serviceError('Layanan suara mengembalikan audio kosong.', 502);
  return { audio, contentType };
}
