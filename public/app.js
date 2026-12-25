import { buildSupportReport, diagnoseChannel, sanitizeSupportInput } from './diagnostics.js';
import { auditChannels } from './playlist-audit.js';
import { matchesChannelQuery, searchHint } from './search.js';

const state = {
  catalog: null,
  healthReport: null,
  healthHistory: null,
  compatibility: null,
  aiCapabilities: { enabled: false },
  audioCapabilities: { transcription: false, speech: false },
  supportReport: null,
  lastMetadataSuggestion: '',
  search: '',
  source: 'all',
  category: 'all',
  page: 1,
  pageSize: 12,
  toastTimer: null,
};

const audioUiState = {
  recorder: null,
  stream: null,
  chunks: [],
  timer: null,
  discardMessage: '',
};

const API_BASE_URL = String(globalThis.SAKTV_API_BASE_URL || '').trim();
const USE_CONFIGURED_API_BASE = location.hostname === 'akuncadangans1tu-beep.github.io';

function apiUrl(path) {
  const apiPath = String(path || '').replace(/^\.?\/+/, '');
  if (API_BASE_URL && USE_CONFIGURED_API_BASE) {
    let configuredBase;
    try {
      configuredBase = new URL(API_BASE_URL);
    } catch {
      throw new Error('SAKTV_API_BASE_URL harus berupa URL Worker yang valid.');
    }
    if (configuredBase.protocol !== 'https:' || configuredBase.username || configuredBase.password) {
      throw new Error('URL API Worker harus memakai HTTPS tanpa kredensial.');
    }
    if (configuredBase.pathname !== '/' || configuredBase.search || configuredBase.hash) {
      throw new Error('SAKTV_API_BASE_URL harus berisi origin Worker saja, tanpa path atau parameter.');
    }
    return new URL(apiPath, `${configuredBase.origin}/`);
  }
  return new URL(`./${apiPath}`, document.baseURI);
}

const elements = {
  channelList: document.querySelector('#channel-list'),
  search: document.querySelector('#search-input'),
  category: document.querySelector('#category-filter'),
  resultLabel: document.querySelector('#results-label'),
  pageCaption: document.querySelector('#page-caption'),
  pageNumber: document.querySelector('#page-number'),
  previous: document.querySelector('#prev-page'),
  next: document.querySelector('#next-page'),
  toast: document.querySelector('#toast'),
  refresh: document.querySelector('#refresh-button'),
  sidebar: document.querySelector('#sidebar'),
  menuToggle: document.querySelector('#menu-toggle'),
  scrim: document.querySelector('#sidebar-scrim'),
};

const SOURCE_NAMES = {
  dhanytv: 'DhanyTV',
  'iptv-org': 'iptv-org',
  'dens-tv': 'Dens.TV + komunitas',
  'tvri-official': 'TVRI Official',
  'angel-tv': 'Angel TV',
};

const SOURCE_PRESENTATION = {
  dhanytv: {
    theme: 'dhany',
    logoUrl: () => new URL('./assets/dhanytv-favicon.png', document.baseURI).href,
    fallback: 'D',
  },
  'iptv-org': {
    theme: 'iptv',
    logoUrl: () => 'https://avatars.githubusercontent.com/u/55937028?v=4',
    fallback: 'IP',
  },
  'dens-tv': { theme: 'dens', fallback: 'D' },
  'tvri-official': { theme: 'tvri', fallback: 'TVRI' },
  'angel-tv': { theme: 'angel', fallback: 'A' },
};

const SOURCE_DEFAULTS = [
  {
    id: 'dhanytv',
    name: 'DhanyTV',
    repository: 'https://github.com/dhasap/dhanytv',
    description: 'Playlist OTT-friendly · channel Indonesia',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Daftar komunitas; izin akses dan redistribusi tiap URL belum diverifikasi SAKTV.',
  },
  {
    id: 'iptv-org',
    name: 'iptv-org',
    repository: 'https://github.com/iptv-org/iptv',
    description: 'Playlist negara Indonesia · streams/id.m3u',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Metadata berasal dari repositori komunitas; verifikasi syarat dan izin per stream pada pemiliknya.',
  },
  {
    id: 'dens-tv',
    name: 'Dens.TV + komunitas',
    repository: 'https://github.com/m3ulink/m3u/blob/main/denstv.m3u',
    description: 'Kandidat komunitas; bukan feed resmi Dens.TV.',
    provenanceType: 'community',
    rightsStatus: 'unverified',
    rightsNote: 'Bukan feed resmi Dens.TV; status gratis dan hak redistribusi per URL belum diverifikasi.',
  },
  {
    id: 'tvri-official',
    name: 'TVRI Official',
    repository: 'https://tvri.go.id/saluran',
    description: 'HLS resmi · TVRI Sport HD',
    provenanceType: 'official',
    rightsStatus: 'unverified',
    rightsNote: 'Endpoint dirujuk dari situs penyiar; tetap ikuti syarat akses dan distribusi TVRI.',
  },
  {
    id: 'angel-tv',
    name: 'Angel TV',
    repository: 'https://www.angeltv.org/livestream/indonesia',
    description: 'Siaran Angel TV Indonesia · 720p',
    provenanceType: 'official',
    rightsStatus: 'unverified',
    rightsNote: 'URL dirujuk dari halaman penyiar; ikuti syarat akses dan distribusi Angel TV.',
  },
];

function sourcesForCatalog(catalog) {
  const sources = Array.isArray(catalog.sources) ? catalog.sources.map((source) => ({ ...source })) : [];
  for (const fallback of SOURCE_DEFAULTS) {
    const existing = sources.find((source) => source.id === fallback.id);
    if (!existing) {
      sources.push({ ...fallback });
      continue;
    }
    for (const [key, value] of Object.entries(fallback)) {
      if (!existing[key]) existing[key] = value;
    }
  }
  return sources;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function formatNumber(value) {
  return new Intl.NumberFormat('id-ID').format(Number(value) || 0);
}

function formatDate(value, includeTime = false) {
  if (!value) return 'Belum tersedia';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return 'Belum tersedia';
  const options = includeTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat('id-ID', options).format(date);
}

function showToast(message, { error = false } = {}) {
  elements.toast.textContent = message;
  elements.toast.classList.toggle('error', error);
  elements.toast.classList.add('show');
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => elements.toast.classList.remove('show'), 3200);
}

async function copyText(value, successMessage) {
  if (!value) {
    showToast('Link belum tersedia.', { error: true });
    return;
  }

  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const input = document.createElement('textarea');
    input.value = value;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.append(input);
    input.select();
    const copied = document.execCommand('copy');
    input.remove();
    if (!copied) {
      showToast('Tidak dapat menyalin otomatis. Pilih dan salin link-nya.', { error: true });
      return;
    }
  }

  showToast(successMessage);
}

function getPlaylistUrl() {
  const canonical = state.catalog?.playlistUrl;
  if (safeHttpUrl(canonical)) return canonical;
  return new URL('./indonesia.m3u', document.baseURI).href;
}

function getChannelUrl(channel) {
  return safeHttpUrl(channel.url);
}

function initialsFor(name) {
  const words = String(name || 'TV').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return `${words[0][0]}${words[1][0]}`.toLocaleUpperCase('id');
  return (words[0] || 'TV').slice(0, 2).toLocaleUpperCase('id');
}

function fillSummary(catalog) {
  const stats = catalog.stats || {};
  const healthCheck = catalog.healthCheck;
  const hasHealthCheck = Number.isInteger(healthCheck?.available) && Number.isInteger(healthCheck?.unavailable);
  const sourceCount = sourcesForCatalog(catalog).length;
  document.querySelector('#stat-streams').textContent = formatNumber(stats.streams);
  document.querySelector('#stat-channels').textContent = formatNumber(stats.channels);
  document.querySelector('#stat-categories').textContent = formatNumber(stats.categories);
  document.querySelector('#hero-stream-count').textContent = formatNumber(stats.streams);
  document.querySelector('#hero-stream-label').textContent = hasHealthCheck ? 'stream lolos tes' : 'belum diverifikasi';
  document.querySelector('#hero-description').textContent = hasHealthCheck
    ? `${formatNumber(healthCheck.available)} stream lolos tes HTTP/HLS terakhir; ${formatNumber(healthCheck.unavailable)} lainnya dipisahkan. Tes akses bukan jaminan pemutaran penuh.`
    : 'Status stream belum diuji. Tautan yang tampil belum dapat dianggap berfungsi.';
  document.querySelector('#stat-streams-foot').textContent = hasHealthCheck
    ? 'Lolos pada pemeriksaan HTTP/HLS terakhir'
    : 'Belum ada hasil tes; link belum diverifikasi';
  document.querySelector('#catalog-health-note').textContent = hasHealthCheck
    ? 'Hanya stream yang lolos cek HTTP/HLS terakhir ditampilkan; yang gagal dipisahkan.'
    : 'Status stream belum diuji; tautan dalam daftar belum dapat dianggap berfungsi.';
  document.querySelector('#health-report-link').hidden = !hasHealthCheck;
  document.querySelector('#nav-count').textContent = formatNumber(stats.channels);
  document.querySelector('#overview-channel-count').textContent = `${formatNumber(stats.channels)} channel`;
  document.querySelector('#overview-source-count').textContent = `${sourceCount} sumber`;
  document.querySelector('#stat-updated').textContent = formatDate(healthCheck?.checkedAt || catalog.generatedAt);
  if (hasHealthCheck) {
    document.querySelector('#source-health').textContent = `${formatNumber(healthCheck.available)} lolos · ${formatNumber(healthCheck.unavailable)} dipisahkan`;
    document.querySelector('#sidebar-status').textContent = `${formatNumber(healthCheck.available)} stream lolos tes`;
  } else {
    document.querySelector('#source-health').textContent = 'Status stream belum diuji';
    document.querySelector('#sidebar-status').textContent = `${formatNumber(stats.channels)} channel`;
  }
  document.querySelector('#all-count').textContent = formatNumber(stats.streams);
  document.querySelector('#sources-live-label').textContent = `${sourceCount} sumber terkonfigurasi`;
  document.querySelector('#today-label').textContent = new Intl.DateTimeFormat('id-ID', {
    weekday: 'short', day: 'numeric', month: 'short',
  }).format(new Date());
}

function fillCategoryFilter(catalog) {
  const current = elements.category.value;
  const categories = catalog.categories || [...new Set((catalog.channels || []).map((channel) => channel.group).filter(Boolean))];
  elements.category.innerHTML = '<option value="all">Semua kategori</option>' + categories
    .map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`)
    .join('');
  if (categories.includes(current)) {
    elements.category.value = current;
    state.category = current;
  } else {
    elements.category.value = 'all';
    state.category = 'all';
  }
}

function sourceBadge(sourceId) {
  const sourceName = SOURCE_NAMES[sourceId] || sourceId;
  const theme = SOURCE_PRESENTATION[sourceId]?.theme || 'other';
  return `<span class="source-badge ${theme}"><i class="source-dot dot-${theme}"></i>${escapeHtml(sourceName)}</span>`;
}

function channelRow(channel) {
  const logoUrl = safeHttpUrl(channel.logo);
  const initials = initialsFor(channel.name);
  const logo = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="${escapeHtml(initials)}" />`
    : escapeHtml(initials);
  const streamUrl = getChannelUrl(channel);
  let hostname = 'Link tidak valid';
  if (streamUrl) {
    try { hostname = new URL(streamUrl).hostname; } catch { /* safeHttpUrl already validates it */ }
  }
  const sourceNames = (channel.sources || []).map((source) => SOURCE_NAMES[source] || source).join(', ');
  const sourceLabel = escapeHtml(sourceNames);
  const externalAction = streamUrl
    ? `<a class="channel-action external" href="${escapeHtml(streamUrl)}" target="_blank" rel="noopener noreferrer" title="Buka stream" aria-label="Buka stream ${escapeHtml(channel.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/></svg></a>`
    : '';

  return `<article class="channel-row">
    <div class="channel-main">
      <div class="channel-logo" aria-hidden="true">${logo}</div>
      <div class="channel-name-wrap">
        <div class="channel-name" title="${escapeHtml(channel.name)}">${escapeHtml(channel.name)}</div>
        <div class="channel-id">${escapeHtml(channel.tvgId || 'ID channel tidak tersedia')}</div>
      </div>
    </div>
    <div class="channel-category"><span class="row-label">Kategori</span><span class="category-tag" title="${escapeHtml(channel.group || 'Indonesia')}">${escapeHtml(channel.group || 'Indonesia')}</span></div>
    <div class="channel-sources" aria-label="Sumber: ${sourceLabel}">${(channel.sources || []).map(sourceBadge).join('')}</div>
    <div class="channel-url-col"><span class="stream-url" title="${escapeHtml(streamUrl)}"><span class="stream-domain">${escapeHtml(hostname)}</span></span></div>
    <div class="channel-actions">
      <button class="channel-action copy-channel" type="button" data-url="${escapeHtml(streamUrl)}" data-name="${escapeHtml(channel.name)}" title="Salin link" aria-label="Salin link ${escapeHtml(channel.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button>
      ${externalAction}
    </div>
  </article>`;
}

function filteredChannels() {
  const channels = state.catalog?.channels || [];
  return channels.filter((channel) => {
    if (state.source !== 'all' && !(channel.sources || []).includes(state.source)) return false;
    if (state.category !== 'all' && channel.group !== state.category) return false;
    return matchesChannelQuery(channel, state.search);
  });
}

function renderChannels() {
  if (!state.catalog) return;
  const filtered = filteredChannels();
  const pageCount = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  state.page = Math.min(Math.max(state.page, 1), pageCount);
  const offset = (state.page - 1) * state.pageSize;
  const pageChannels = filtered.slice(offset, offset + state.pageSize);

  if (!pageChannels.length) {
    elements.channelList.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5M8.5 10.8h4.6"/></svg><strong>Tidak ada channel ditemukan</strong><span>Coba ubah kata kunci atau filter yang dipilih.</span></div>`;
  } else {
    elements.channelList.innerHTML = pageChannels.map(channelRow).join('');
    elements.channelList.querySelectorAll('.channel-logo img').forEach((image) => {
      image.addEventListener('error', () => {
        image.parentElement.textContent = image.dataset.fallback || 'TV';
      }, { once: true });
    });
  }

  const start = filtered.length ? offset + 1 : 0;
  const end = Math.min(offset + pageChannels.length, filtered.length);
  elements.resultLabel.textContent = `${formatNumber(filtered.length)} link ditemukan`;
  elements.pageCaption.textContent = filtered.length
    ? `Menampilkan ${formatNumber(start)}–${formatNumber(end)} dari ${formatNumber(filtered.length)} link`
    : 'Tidak ada hasil';
  elements.pageNumber.textContent = `${state.page} / ${pageCount}`;
  elements.previous.disabled = state.page <= 1;
  elements.next.disabled = state.page >= pageCount;
}

function renderSources(catalog) {
  const host = document.querySelector('#source-cards');
  host.innerHTML = sourcesForCatalog(catalog).map((source) => {
    const name = source.name || SOURCE_NAMES[source.id] || source.id;
    const presentation = SOURCE_PRESENTATION[source.id] || { theme: 'other', fallback: initialsFor(name) };
    const logoUrl = safeHttpUrl(source.logoUrl)
      || (typeof presentation.logoUrl === 'function' ? safeHttpUrl(presentation.logoUrl()) : '');
    const logoClass = `source-logo ${presentation.theme}-logo${logoUrl ? '' : ' logo-missing'}`;
    const fallback = presentation.fallback || initialsFor(name);
    const logoMarkup = logoUrl
      ? `<img class="source-logo-image" src="${escapeHtml(logoUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
      : '';
    const repositoryUrl = safeHttpUrl(source.repository);
    const sourceLink = repositoryUrl
      ? `<a class="source-link" href="${escapeHtml(repositoryUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Buka halaman sumber ${escapeHtml(name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/></svg></a>`
      : '';
    const description = source.description || 'Playlist publik · sumber channel Indonesia';
    const hasSourceHealth = Number.isInteger(source.available) && Number.isInteger(source.unavailable);
    const linkSummary = hasSourceHealth
      ? `${formatNumber(source.available)} lolos · ${formatNumber(source.unavailable)} dipisahkan`
      : Number.isInteger(source.matched)
        ? `${formatNumber(source.matched)} kandidat · belum diuji`
        : 'Belum ada hasil tes';
    const sourceStatus = hasSourceHealth ? 'Diperiksa' : 'Menunggu tes';
    const sourceStatusClass = hasSourceHealth ? '' : ' pending';
    const checkedAtValue = catalog.healthCheck?.checkedAt || catalog.generatedAt;
    const checkedAt = hasSourceHealth ? formatDate(checkedAtValue, true) : 'Belum diuji';
    const provenanceType = source.provenanceType || 'unknown';
    const provenanceLabel = provenanceType === 'official'
      ? 'Situs penyiar'
      : provenanceType === 'community' ? 'Komunitas' : 'Tidak diketahui';
    const rightsNote = source.rightsNote || 'Hak akses dan redistribusi belum diverifikasi.';
    return `<article class="source-card">
      <div class="${logoClass}" aria-hidden="true">${logoMarkup}<span class="source-logo-fallback">${escapeHtml(fallback)}</span></div>
      <div class="source-info">
        <div class="source-title-row"><span class="source-title">${escapeHtml(name)}</span><span class="source-type-badge">${escapeHtml(provenanceLabel)}</span><span class="source-active${sourceStatusClass}">${sourceStatus}</span></div>
        <div class="source-description">${escapeHtml(description)}</div>
        <div class="source-meta"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><path d="m10 9 5 3-5 3z"/></svg>${linkSummary}</span><span title="${escapeHtml(checkedAtValue || 'Waktu belum tersedia')}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></svg>${escapeHtml(checkedAt)}</span></div>
        <div class="source-rights-note">${escapeHtml(rightsNote)}</div>
      </div>
      ${sourceLink}
    </article>`;
  }).join('');

  host.querySelectorAll('.source-logo-image').forEach((image) => {
    const showFallback = () => image.parentElement?.classList.add('logo-missing');
    image.addEventListener('error', showFallback, { once: true });
    if (image.complete && image.naturalWidth === 0) showFallback();
  });
}

function setPlaylistAnchors() {
  const localPlaylistUrl = new URL('./indonesia.m3u', document.baseURI).href;
  const download = document.querySelector('#download-playlist');
  download.href = localPlaylistUrl;
  download.download = 'saktv-indonesia.m3u';
}

async function fetchOptionalJson(relativePath) {
  try {
    const url = new URL(relativePath, document.baseURI);
    url.searchParams.set('v', Date.now());
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function fillDiagnosisChannelOptions() {
  const entries = [
    ...(Array.isArray(state.healthReport?.available) ? state.healthReport.available : []),
    ...(Array.isArray(state.healthReport?.unavailable) ? state.healthReport.unavailable : []),
  ];
  const unique = new Map();
  for (const entry of entries) {
    const key = `${entry.name || ''}|${entry.tvgId || ''}`;
    if (!unique.has(key)) unique.set(key, entry);
  }
  const options = [...unique.values()].map((entry) => {
    const option = document.createElement('option');
    option.value = entry.name || '';
    option.label = entry.tvgId || '';
    return option;
  });
  document.querySelector('#diagnosis-channel-list').replaceChildren(...options);
}

function fillMetadataChannelOptions() {
  const select = document.querySelector('#metadata-channel');
  const options = (state.catalog?.channels || []).map((channel, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = `${channel.name} · ${channel.group || 'Indonesia'}`;
    return option;
  });
  select.replaceChildren(new Option('Pilih kanal…', ''), ...options);
  document.querySelector('#metadata-suggest').disabled = !state.aiCapabilities.enabled;
  document.querySelector('#metadata-ai-consent-wrap').hidden = !state.aiCapabilities.enabled;
  document.querySelector('#diagnosis-ai-consent-wrap').hidden = !state.aiCapabilities.enabled;
  const workerUrlMissing = location.hostname.endsWith('.github.io') && !API_BASE_URL;
  const audioPanel = document.querySelector('#audio-input-panel');
  audioPanel.hidden = !state.audioCapabilities.transcription && !workerUrlMissing;
  document.querySelector('#audio-transcription-consent').disabled = workerUrlMissing;
  document.querySelector('#audio-record-start').disabled = workerUrlMissing || !state.audioCapabilities.transcription;
  if (workerUrlMissing) {
    setAudioInputStatus('Hubungkan URL Worker di public/api-config.js untuk mengaktifkan transkripsi dari GitHub Pages.');
  } else if (!state.audioCapabilities.transcription) {
    setAudioInputStatus('Transkripsi audio belum dikonfigurasi pada Worker.');
  }
  document.querySelector('#metadata-speak-wrap').hidden = true;
  document.querySelector('#ai-capability-status').textContent = state.aiCapabilities.enabled
    ? 'AI aktif di server · persetujuan tetap diperlukan'
    : workerUrlMissing
      ? 'Worker AI belum dihubungkan ke GitHub Pages · diagnosis lokal tetap tersedia'
      : 'AI belum dikonfigurasi · diagnosis lokal tetap tersedia';
}

async function loadCatalog() {
  const dataUrl = new URL('./channels.json', document.baseURI);
  dataUrl.searchParams.set('v', Date.now());
  const response = await fetch(dataUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Gagal memuat katalog (${response.status}).`);
  const catalog = await response.json();
  if (!Array.isArray(catalog.channels) || !catalog.stats) throw new Error('Format data katalog tidak dikenali.');
  state.catalog = catalog;
  const [healthReport, history, compatibility, capabilities] = await Promise.all([
    fetchOptionalJson('./health-report.json'),
    fetchOptionalJson('./health-history.json'),
    fetchOptionalJson('./compatibility.json'),
    fetchOptionalJson(apiUrl('api/capabilities')),
  ]);
  state.healthReport = healthReport || { available: [], unavailable: [] };
  state.healthHistory = history && Array.isArray(history.snapshots) ? history : { snapshots: [] };
  state.compatibility = compatibility || auditChannels(catalog.channels);
  state.aiCapabilities = capabilities?.ai || { enabled: false };
  state.audioCapabilities = capabilities?.audio || { transcription: false, speech: false };
  fillSummary(catalog);
  fillCategoryFilter(catalog);
  renderSources(catalog);
  renderChannels();
  renderHealthHistory();
  renderCompatibility();
  fillDiagnosisChannelOptions();
  fillMetadataChannelOptions();
  setPlaylistAnchors();
}

function trendStat(value, label) {
  return `<article class="trend-stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></article>`;
}

function renderHealthHistory() {
  const snapshots = Array.isArray(state.healthHistory?.snapshots) ? state.healthHistory.snapshots : [];
  const latest = snapshots.at(-1);
  const previous = snapshots.at(-2);
  const summary = document.querySelector('#trend-summary');
  const chart = document.querySelector('#health-history-chart');
  const sourceHost = document.querySelector('#source-trends');
  document.querySelector('#history-count').textContent = `${snapshots.length} snapshot · tối đa 90`;

  if (!latest) {
    summary.innerHTML = [
      trendStat('—', 'Ketersediaan terakhir'),
      trendStat('—', 'Stream lolos / kandidat'),
      trendStat('—', 'Perubahan vs snapshot sebelumnya'),
      trendStat('—', 'Waktu snapshot terakhir'),
    ].join('');
    chart.innerHTML = '<p class="empty-note">Riwayat mulai dibuat saat refresh berikutnya. Tidak ada URL stream yang disimpan di tren.</p>';
    sourceHost.innerHTML = '<p class="empty-note">Rincian sumber akan muncul setelah ada snapshot.</p>';
    return;
  }

  const delta = previous ? latest.availabilityPercent - previous.availabilityPercent : null;
  summary.innerHTML = [
    trendStat(`${latest.availabilityPercent}%`, 'Ketersediaan terakhir'),
    trendStat(`${latest.available}/${latest.candidates}`, 'Stream lolos / kandidat'),
    trendStat(delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta} pp`, 'Perubahan vs snapshot sebelumnya'),
    trendStat(formatDate(latest.checkedAt, true), 'Waktu snapshot terakhir'),
  ].join('');

  const recent = snapshots.slice(-20);
  chart.innerHTML = recent.map((snapshot) => {
    const percentage = Math.max(0, Math.min(100, Number(snapshot.availabilityPercent) || 0));
    return `<div class="trend-row"><span>${escapeHtml(formatDate(snapshot.checkedAt))}</span><div class="trend-bar-track" role="img" aria-label="${percentage}% lolos"><div class="trend-bar${percentage < 50 ? ' low' : ''}" style="width:${percentage}%"></div></div><span class="trend-value">${percentage}% · ${formatNumber(snapshot.available)}/${formatNumber(snapshot.candidates)}</span></div>`;
  }).join('');

  const sources = Array.isArray(latest.bySource) ? latest.bySource : [];
  sourceHost.innerHTML = sources.length
    ? sources.map((source) => {
      const percentage = source.candidates ? Math.round((source.available / source.candidates) * 100) : 0;
      return `<div class="source-trend-row"><span>${escapeHtml(SOURCE_NAMES[source.id] || source.id)}</span><div class="trend-bar-track" role="img" aria-label="${percentage}% lolos"><div class="trend-bar${percentage < 50 ? ' low' : ''}" style="width:${percentage}%"></div></div><span class="trend-value">${formatNumber(source.available)}/${formatNumber(source.candidates)} · ${percentage}%</span></div>`;
    }).join('')
    : '<p class="empty-note">Belum ada rincian per sumber pada snapshot ini.</p>';
}

function renderCompatibility() {
  const audit = state.compatibility || auditChannels(state.catalog?.channels || []);
  const summary = audit.summary || {};
  const metrics = [
    ['channels', 'Channel di M3U'],
    ['validLinks', 'URL valid'],
    ['invalidLinks', 'URL tidak valid'],
    ['httpLinks', 'HTTP non-TLS'],
    ['linksWithVlcOptions', 'Opsi VLC'],
    ['linksWithKodiOptions', 'Opsi Kodi'],
    ['linksWithExtHttp', 'Header EXTHTTP'],
    ['duplicateLinks', 'Duplikat'],
    ['linksWithCredentialLikeQuery', 'Query sensitif*'],
    ['linksWithDrmOrDashMarkers', 'Marker DRM/DASH'],
  ];
  document.querySelector('#compatibility-stats').innerHTML = metrics
    .map(([key, label]) => `<div class="audit-stat"><strong>${formatNumber(summary[key])}</strong><span>${escapeHtml(label)}</span></div>`)
    .join('');
  document.querySelector('#compatibility-limitation').textContent = audit.limitation
    || 'Audit struktur M3U, bukan tes playback nyata.';
  const warningHost = document.querySelector('#compatibility-warnings');
  warningHost.innerHTML = (audit.warnings || []).length
    ? audit.warnings.map((warning) => `<li><strong>${escapeHtml(warning.severity || 'info')} · ${formatNumber(warning.count)}</strong> — ${escapeHtml(warning.message)}</li>`).join('')
    : '<li>Tidak ada temuan statis pada subset link yang diaudit.</li>';
  const notesHost = document.querySelector('#compatibility-player-notes');
  notesHost.innerHTML = (audit.playerNotes || []).map((item) => `<li><strong>${escapeHtml(item.player)}:</strong> ${escapeHtml(item.note)}</li>`).join('')
    || '<li>Catatan player belum tersedia.</li>';
}

function resetSpeechPlayer(audioElement) {
  if (!audioElement) return;
  audioElement.pause();
  const previousUrl = audioElement.dataset.objectUrl;
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  audioElement.removeAttribute('src');
  audioElement.load();
  audioElement.hidden = true;
  delete audioElement.dataset.objectUrl;
}

function renderDiagnosisResult(diagnosis, aiSummary = '', aiNotice = '') {
  const result = document.querySelector('#diagnosis-result');
  const categoryNames = {
    access_denied: 'Akses ditolak',
    ambiguous_match: 'Kecocokan kanal ambigu',
    direct_stream_stalled: 'Byte stream terhenti',
    hls_later_segment_reachable: 'Segmen HLS lanjutan terjangkau',
    hls_short_vod_segment_reachable: 'Segmen VOD pendek terjangkau',
    hls_stalled: 'Playlist HLS tidak maju',
    initial_reachability_only: 'Baru reachability awal',
    network_or_dns: 'DNS/jaringan',
    no_current_evidence: 'Belum ada bukti terkini',
    non_media_response: 'Respons bukan media',
    not_found: 'Resource tidak ditemukan',
    probe_progressed: 'Probe melihat progres',
    rate_limited: 'Dibatasi upstream (HTTP 429)',
    timeout: 'Timeout',
    upstream_server_error: 'Error server upstream',
    other: 'Perlu pemeriksaan manual',
  };
  document.querySelector('#diagnosis-result-title').textContent = `${categoryNames[diagnosis.category] || 'Diagnosis lokal'} · keyakinan ${diagnosis.confidence}`;
  document.querySelector('#diagnosis-summary').textContent = diagnosis.summary;
  const observations = [...(diagnosis.observations || [])];
  if (!diagnosis.evidence && diagnosis.possibleMatches?.length) {
    observations.push(`Kanal serupa di report: ${diagnosis.possibleMatches.map((item) => `${item.name}${item.tvgId ? ` (${item.tvgId})` : ''}`).join(', ')}`);
  }
  document.querySelector('#diagnosis-observations').innerHTML = observations.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
    || '<li>Belum ada data pemeriksaan yang cocok.</li>';
  document.querySelector('#diagnosis-next-steps').innerHTML = (diagnosis.nextSteps || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  document.querySelector('#diagnosis-limitation').textContent = diagnosis.limitation;
  const aiBox = document.querySelector('#diagnosis-ai-result');
  aiBox.hidden = !aiSummary;
  document.querySelector('#diagnosis-ai-text').textContent = aiSummary;
  const diagnosisSpeakWrap = document.querySelector('#diagnosis-speak-wrap');
  diagnosisSpeakWrap.hidden = !aiSummary || !state.audioCapabilities.speech;
  if (!aiSummary) resetSpeechPlayer(document.querySelector('#diagnosis-audio'));
  const aiStatus = document.querySelector('#diagnosis-ai-status');
  aiStatus.hidden = !aiNotice;
  aiStatus.textContent = aiNotice;
  result.hidden = false;
}

function downloadJson(filename, value) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function profileFromDiagnosisForm() {
  return sanitizeSupportInput({
    channel: document.querySelector('#diagnosis-channel').value,
    tvgId: document.querySelector('#diagnosis-tvg-id').value,
    player: document.querySelector('#diagnosis-player').value,
    device: document.querySelector('#diagnosis-device').value,
    os: document.querySelector('#diagnosis-os').value,
    network: document.querySelector('#diagnosis-network').value,
    hangAfterSeconds: document.querySelector('#diagnosis-seconds').value,
    symptoms: document.querySelector('#diagnosis-symptoms').value,
    multiPlayer: document.querySelector('#diagnosis-multi-player').checked,
    consentToAI: document.querySelector('#diagnosis-ai-consent').checked,
  });
}

async function submitDiagnosis(event) {
  event.preventDefault();
  const profile = profileFromDiagnosisForm();
  if (profile.consentToAI) document.querySelector('#diagnosis-ai-consent').checked = false;
  let diagnosis = diagnoseChannel(profile, state.healthReport || {});
  state.supportReport = buildSupportReport(profile, diagnosis);
  renderDiagnosisResult(diagnosis);

  if (!profile.consentToAI) return;
  if (!state.aiCapabilities.enabled) {
    renderDiagnosisResult(diagnosis, '', 'AI tidak dikonfigurasi; diagnosis lokal tetap tersedia.');
    return;
  }
  if (!diagnosis.aiEligible) {
    renderDiagnosisResult(diagnosis, '', 'Ringkasan AI menunggu bukti probe terbaru yang cukup; cek awal saja belum cukup. Diagnosis lokal tetap tersedia.');
    return;
  }

  const button = document.querySelector('#diagnosis-submit');
  button.disabled = true;
  button.textContent = 'Meminta ringkasan AI…';
  try {
    const response = await fetch(apiUrl('api/diagnose'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Permintaan diagnosis AI gagal.');
    diagnosis = payload.diagnosis || diagnosis;
    state.supportReport = payload.supportReport || buildSupportReport(profile, diagnosis);
    const aiSummary = payload.aiSummary || '';
    const statusNotes = {
      'not-configured': 'AI tidak dikonfigurasi; diagnosis lokal tetap tersedia.',
      'insufficient-data': 'Ringkasan AI menunggu bukti probe terbaru yang cukup; cek awal saja belum cukup.',
      failed: 'Ringkasan AI gagal dibuat; diagnosis lokal tetap tersedia.',
    };
    const aiNotice = statusNotes[payload.aiStatus] || '';
    renderDiagnosisResult(diagnosis, aiSummary, aiNotice);
    if (aiNotice) showToast(aiNotice, { error: payload.aiStatus !== 'insufficient-data' });
  } catch (error) {
    const notice = `${error.message} Diagnosis lokal tetap tersedia.`;
    renderDiagnosisResult(diagnosis, '', notice);
    showToast(notice, { error: true });
  } finally {
    button.disabled = false;
    button.textContent = 'Analisis gejala';
  }
}

async function requestMetadataSuggestion(event) {
  event.preventDefault();
  const select = document.querySelector('#metadata-channel');
  const selectedIndex = select.value.trim() === '' ? Number.NaN : Number(select.value);
  const channel = Number.isInteger(selectedIndex) ? state.catalog?.channels?.[selectedIndex] : null;
  const result = document.querySelector('#metadata-result');
  if (!channel) {
    result.textContent = 'Pilih kanal terlebih dahulu.';
    return;
  }
  if (!state.aiCapabilities.enabled) {
    result.textContent = 'AI belum dikonfigurasi. Untuk mengaktifkannya, lihat pengaturan SAKTV_AI_* di README.';
    return;
  }
  const consent = document.querySelector('#metadata-ai-consent');
  if (!consent.checked) {
    result.textContent = 'Centang persetujuan sebelum metadata non-rahasia dikirim ke AI.';
    return;
  }
  consent.checked = false;

  const button = document.querySelector('#metadata-suggest');
  button.disabled = true;
  state.lastMetadataSuggestion = '';
  document.querySelector('#metadata-speak-wrap').hidden = true;
  resetSpeechPlayer(document.querySelector('#metadata-audio'));
  result.textContent = 'Meminta saran…';
  try {
    const response = await fetch(apiUrl('api/metadata-suggestions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consentToAI: true,
        metadata: {
          name: channel.name,
          tvgId: channel.tvgId,
          group: channel.group,
          sourceNames: channel.sourceNames,
        },
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Saran metadata gagal.');
    state.lastMetadataSuggestion = String(payload.suggestion || '').trim();
    result.textContent = `${state.lastMetadataSuggestion || 'Tidak ada saran.'}\n\nTinjau manusia wajib dilakukan; tidak ada perubahan yang diterapkan otomatis.`;
    document.querySelector('#metadata-speak-wrap').hidden = !state.lastMetadataSuggestion || !state.audioCapabilities.speech;
  } catch (error) {
    state.lastMetadataSuggestion = '';
    result.textContent = `${error.message}\nSaran tidak dibuat.`;
    showToast(error.message || 'Saran metadata gagal.', { error: true });
  } finally {
    button.disabled = false;
  }
}

function setAudioInputStatus(message, isError = false) {
  const status = document.querySelector('#audio-input-status');
  status.textContent = message;
  status.classList.toggle('is-error', isError);
}

async function uploadRecordedAudio(blob) {
  const consent = document.querySelector('#audio-transcription-consent');
  const startButton = document.querySelector('#audio-record-start');
  const stopButton = document.querySelector('#audio-record-stop');
  try {
    if (!consent.checked) throw new Error('Persetujuan transkripsi dibatalkan; rekaman tidak dikirim.');
    if (!blob || !blob.size) throw new Error('Rekaman kosong; coba rekam lagi.');
    if (blob.size > 5 * 1024 * 1024) throw new Error('Rekaman melewati batas 5 MB.');
    const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : blob.type.includes('wav') ? 'wav' : 'webm';
    const form = new FormData();
    form.append('file', blob, `saktv-recording.${extension}`);
    form.append('consentToAI', 'true');
    setAudioInputStatus('Mengirim audio untuk transkripsi…');
    const response = await fetch(apiUrl('api/audio/transcriptions'), { method: 'POST', body: form });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `Transkripsi gagal (HTTP ${response.status}).`);
    const transcript = String(payload.text || '').trim();
    if (!transcript) throw new Error('Transkripsi tidak menghasilkan teks.');
    const symptoms = document.querySelector('#diagnosis-symptoms');
    const maxLength = Number(symptoms.maxLength) || 400;
    symptoms.value = transcript.slice(0, maxLength);
    setAudioInputStatus(transcript.length > maxLength
      ? `Transkrip lebih panjang dari batas ${maxLength} karakter dan dipotong. Periksa/edit teksnya sebelum analisis.`
      : 'Transkripsi siap. Periksa/edit teksnya, lalu tekan Analisis gejala.');
  } catch (error) {
    setAudioInputStatus(error.message || 'Transkripsi gagal.', true);
    showToast(error.message || 'Transkripsi gagal.', { error: true });
  } finally {
    consent.checked = false;
    startButton.disabled = false;
    stopButton.disabled = true;
  }
}

function stopAudioRecording(autoStopped = false) {
  if (audioUiState.timer) window.clearTimeout(audioUiState.timer);
  audioUiState.timer = null;
  const recorder = audioUiState.recorder;
  if (!recorder || recorder.state === 'inactive') return;
  setAudioInputStatus(autoStopped ? 'Batas 30 detik tercapai; memproses rekaman…' : 'Memproses rekaman…');
  recorder.stop();
}

async function startAudioRecording() {
  const consent = document.querySelector('#audio-transcription-consent');
  const startButton = document.querySelector('#audio-record-start');
  const stopButton = document.querySelector('#audio-record-stop');
  if (!state.audioCapabilities.transcription) {
    setAudioInputStatus('Transkripsi audio belum dikonfigurasi di server.', true);
    return;
  }
  if (!consent.checked) {
    setAudioInputStatus('Centang persetujuan sebelum audio dikirim untuk transkripsi.', true);
    consent.focus();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    setAudioInputStatus('Browser ini tidak mendukung perekaman audio. Coba browser modern melalui HTTPS.', true);
    return;
  }

  startButton.disabled = true;
  setAudioInputStatus('Meminta izin mikrofon…');
  try {
    audioUiState.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeCandidates = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mimeType = mimeCandidates.find((candidate) => MediaRecorder.isTypeSupported?.(candidate));
    audioUiState.recorder = mimeType
      ? new MediaRecorder(audioUiState.stream, { mimeType })
      : new MediaRecorder(audioUiState.stream);
    audioUiState.chunks = [];
    audioUiState.discardMessage = '';
    const recorder = audioUiState.recorder;
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data?.size) audioUiState.chunks.push(event.data);
    });
    recorder.addEventListener('error', () => {
      audioUiState.discardMessage = 'Perekaman gagal di browser; rekaman tidak dikirim.';
      stopAudioRecording();
    }, { once: true });
    recorder.addEventListener('stop', async () => {
      const blob = new Blob(audioUiState.chunks, { type: recorder.mimeType || 'audio/webm' });
      audioUiState.chunks = [];
      audioUiState.recorder = null;
      for (const track of audioUiState.stream?.getTracks() || []) track.stop();
      audioUiState.stream = null;
      if (audioUiState.discardMessage) {
        const message = audioUiState.discardMessage;
        audioUiState.discardMessage = '';
        consent.checked = false;
        startButton.disabled = false;
        stopButton.disabled = true;
        setAudioInputStatus(message, true);
        return;
      }
      await uploadRecordedAudio(blob);
    }, { once: true });
    recorder.start();
    stopButton.disabled = false;
    setAudioInputStatus('Merekam… maksimal 30 detik. Tekan Selesai & transkrip setelah berbicara.');
    audioUiState.timer = window.setTimeout(() => stopAudioRecording(true), 30_000);
  } catch (error) {
    for (const track of audioUiState.stream?.getTracks() || []) track.stop();
    audioUiState.stream = null;
    audioUiState.recorder = null;
    consent.checked = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    setAudioInputStatus(error.name === 'NotAllowedError'
      ? 'Izin mikrofon ditolak. Izinkan mikrofon di browser lalu coba lagi.'
      : 'Mikrofon tidak dapat diakses. Pastikan perangkat memiliki mikrofon dan halaman dibuka lewat HTTPS.', true);
  }
}

async function requestSpeech(text, button, audioElement, statusElement) {
  const input = String(text || '').trim();
  if (!input || !state.audioCapabilities.speech) return;
  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = 'Membuat audio…';
  statusElement.textContent = 'Teks jawaban dikirim ke Fish Audio untuk dibuat menjadi suara.';
  statusElement.classList.remove('is-error');
  resetSpeechPlayer(audioElement);
  try {
    const response = await fetch(apiUrl('api/audio/speech'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: input.slice(0, 2_000), consentToAI: true }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `Pembuatan audio gagal (HTTP ${response.status}).`);
    }
    const blob = await response.blob();
    if (!blob.type.startsWith('audio/')) throw new Error('Layanan suara tidak mengembalikan format audio.');
    const objectUrl = URL.createObjectURL(blob);
    audioElement.src = objectUrl;
    audioElement.dataset.objectUrl = objectUrl;
    audioElement.hidden = false;
    audioElement.load();
    statusElement.textContent = 'Audio siap. Tekan Putar pada kontrol audio.';
    try {
      await audioElement.play();
    } catch {
      // Some browsers require a fresh user gesture after an asynchronous fetch.
    }
  } catch (error) {
    statusElement.textContent = error.message || 'Pembuatan audio gagal.';
    statusElement.classList.add('is-error');
    showToast(error.message || 'Pembuatan audio gagal.', { error: true });
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

function bindAudioTools() {
  const consent = document.querySelector('#audio-transcription-consent');
  consent.addEventListener('change', () => {
    if (!consent.checked && audioUiState.recorder?.state === 'recording') {
      audioUiState.discardMessage = 'Persetujuan dibatalkan; rekaman dibuang dan tidak dikirim.';
      stopAudioRecording(false);
    }
  });
  document.querySelector('#audio-record-start').addEventListener('click', startAudioRecording);
  document.querySelector('#audio-record-stop').addEventListener('click', () => stopAudioRecording(false));
  document.querySelector('#diagnosis-speak').addEventListener('click', () => requestSpeech(
    document.querySelector('#diagnosis-ai-text').textContent,
    document.querySelector('#diagnosis-speak'),
    document.querySelector('#diagnosis-audio'),
    document.querySelector('#diagnosis-speech-status'),
  ));
  document.querySelector('#metadata-speak').addEventListener('click', () => requestSpeech(
    state.lastMetadataSuggestion,
    document.querySelector('#metadata-speak'),
    document.querySelector('#metadata-audio'),
    document.querySelector('#metadata-speech-status'),
  ));
}

function bindDiagnosticTools() {
  document.querySelector('#diagnosis-form').addEventListener('submit', submitDiagnosis);
  document.querySelector('#metadata-form').addEventListener('submit', requestMetadataSuggestion);
  document.querySelector('#copy-support-report').addEventListener('click', () => {
    if (!state.supportReport) return showToast('Buat diagnosis terlebih dahulu.', { error: true });
    copyText(JSON.stringify(state.supportReport, null, 2), 'Laporan tersanitasi disalin.');
  });
  document.querySelector('#download-support-report').addEventListener('click', () => {
    if (!state.supportReport) return showToast('Buat diagnosis terlebih dahulu.', { error: true });
    downloadJson('saktv-diagnosis-report.json', state.supportReport);
  });
  bindAudioTools();
}

async function refreshCatalog() {
  if (elements.refresh.disabled) return;
  elements.refresh.disabled = true;
  elements.refresh.classList.add('is-loading');
  const label = elements.refresh.querySelector('span');
  const originalLabel = label?.textContent || 'Perbarui sumber';
  if (label) label.textContent = 'Menyinkronkan';

  const refreshUrl = apiUrl('api/refresh');
  const token = sessionStorage.getItem('saktv-refresh-token') || '';
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  try {
    let response = await fetch(refreshUrl, { method: 'POST', headers });
    if (response.status === 401) {
      const supplied = window.prompt('Masukkan token sinkronisasi yang disetel pada server:');
      if (supplied) {
        sessionStorage.setItem('saktv-refresh-token', supplied);
        response = await fetch(refreshUrl, { method: 'POST', headers: { Authorization: `Bearer ${supplied}` } });
      }
    }

    const result = await response.json().catch(() => ({}));
    if (response.status === 404 || response.status === 405) {
      showToast('Refresh manual tidak tersedia pada deployment Cloudflare ini. Gunakan workflow GitHub Actions untuk memperbarui katalog.', { error: true });
    } else if (response.status === 429) {
      showToast(`Sumber baru saja disinkronkan. Coba lagi dalam ${result.retryAfterSeconds || 1} detik.`, { error: true });
    } else if (response.status === 202) {
      showToast(result.message || 'Sinkronisasi sedang berjalan.');
    } else if (!response.ok) {
      if (response.status === 401) sessionStorage.removeItem('saktv-refresh-token');
      showToast(result.error || 'Pembaruan sumber gagal.', { error: true });
    } else {
      await loadCatalog();
      const healthSummary = result.healthCheck
        ? ` ${formatNumber(result.healthCheck.available)} lolos tes, ${formatNumber(result.healthCheck.unavailable)} dipisahkan.`
        : '';
      showToast(`Playlist berhasil diperbarui dari sumber yang dikonfigurasi.${healthSummary}`);
    }
  } catch (error) {
    showToast(error.message || 'Tidak dapat menghubungi server sinkronisasi.', { error: true });
  } finally {
    elements.refresh.disabled = false;
    elements.refresh.classList.remove('is-loading');
    if (label) label.textContent = originalLabel;
  }
}

const PAGE_INFO = {
  ringkasan: { title: 'Ringkasan' },
  katalog: { title: 'Katalog channel' },
  sumber: { title: 'Sumber data' },
  diagnosis: { title: 'Diagnosis stream' },
  tren: { title: 'Tren kesehatan' },
  tools: { title: 'Tools & audit' },
};

function renderRoute() {
  const rawRoute = window.location.hash.startsWith('#/')
    ? window.location.hash.slice(2)
    : '';
  const page = Object.hasOwn(PAGE_INFO, rawRoute) ? rawRoute : 'ringkasan';

  if (rawRoute !== page) window.history.replaceState(null, '', `#/` + page);

  document.querySelectorAll('.page-view').forEach((view) => {
    const isActive = view.dataset.page === page;
    view.classList.toggle('is-active', isActive);
    view.setAttribute('aria-hidden', String(!isActive));
  });
  document.querySelectorAll('.nav-link[data-route]').forEach((link) => {
    const isActive = link.dataset.route === page;
    link.classList.toggle('active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });

  const title = PAGE_INFO[page].title;
  document.querySelector('#breadcrumb-title').textContent = title;
  document.title = `${title} — SAKTV`;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setMobileMenu(open) {
  elements.sidebar.classList.toggle('open', open);
  elements.scrim.classList.toggle('show', open);
  elements.menuToggle.setAttribute('aria-expanded', String(open));
  elements.menuToggle.setAttribute('aria-label', open ? 'Tutup navigasi' : 'Buka navigasi');
}

document.querySelector('#copy-playlist').addEventListener('click', () => copyText(getPlaylistUrl(), 'Link playlist M3U disalin.'));
document.querySelector('#sidebar-copy').addEventListener('click', () => copyText(getPlaylistUrl(), 'Link playlist M3U disalin.'));
elements.refresh.addEventListener('click', refreshCatalog);
elements.search.addEventListener('input', () => {
  state.search = elements.search.value;
  state.page = 1;
  const hint = document.querySelector('#search-hint');
  hint.textContent = searchHint(state.search) || 'Pencarian lokal tidak mengirim kueri ke server.';
  renderChannels();
});
elements.category.addEventListener('change', () => {
  state.category = elements.category.value;
  state.page = 1;
  renderChannels();
});
document.querySelectorAll('.filter-pill').forEach((button) => {
  button.addEventListener('click', () => {
    state.source = button.dataset.source || 'all';
    state.page = 1;
    document.querySelectorAll('.filter-pill').forEach((item) => item.classList.toggle('active', item === button));
    renderChannels();
  });
});
elements.channelList.addEventListener('click', (event) => {
  const button = event.target.closest('.copy-channel');
  if (!button) return;
  const name = button.dataset.name || 'Channel';
  copyText(button.dataset.url, `Link ${name} disalin.`);
});
elements.previous.addEventListener('click', () => {
  state.page = Math.max(1, state.page - 1);
  renderChannels();
});
elements.next.addEventListener('click', () => {
  state.page += 1;
  renderChannels();
});
elements.menuToggle.addEventListener('click', () => setMobileMenu(!elements.sidebar.classList.contains('open')));
elements.scrim.addEventListener('click', () => setMobileMenu(false));
document.querySelectorAll('.nav-link').forEach((link) => link.addEventListener('click', () => setMobileMenu(false)));
document.addEventListener('keydown', (event) => {
  const targetIsTyping = event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
  if (event.key === '/' && !targetIsTyping) {
    event.preventDefault();
    const activePage = document.querySelector('.page-view.is-active')?.dataset.page;
    if (activePage !== 'katalog') {
      window.location.hash = '#/katalog';
      window.setTimeout(() => elements.search.focus(), 80);
    } else {
      elements.search.focus();
    }
  }
  if (event.key === 'Escape' && elements.sidebar.classList.contains('open')) setMobileMenu(false);
});

window.addEventListener('hashchange', renderRoute);
renderRoute();
bindDiagnosticTools();

loadCatalog().catch((error) => {
  elements.channelList.innerHTML = `<div class="empty-state"><strong>Katalog belum tersedia</strong><span>${escapeHtml(error.message)}<br />Jalankan <code>npm run update</code> untuk mengambil data awal.</span></div>`;
  document.querySelector('#sidebar-status').textContent = 'Data belum tersedia';
  elements.resultLabel.textContent = 'Gagal memuat data';
  showToast('Belum ada data playlist. Jalankan npm run update terlebih dahulu.', { error: true });
});
