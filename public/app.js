const state = {
  catalog: null,
  search: '',
  source: 'all',
  category: 'all',
  page: 1,
  pageSize: 12,
  toastTimer: null,
};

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
    id: 'dens-tv',
    name: 'Dens.TV + komunitas',
    repository: 'https://github.com/m3ulink/m3u/blob/main/denstv.m3u',
    description: 'Kandidat komunitas; menunggu pemeriksaan pada refresh katalog.',
  },
];

function sourcesForCatalog(catalog) {
  const sources = Array.isArray(catalog.sources) ? [...catalog.sources] : [];
  for (const fallback of SOURCE_DEFAULTS) {
    if (!sources.some((source) => source.id === fallback.id)) sources.push(fallback);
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
  const query = state.search.trim().toLocaleLowerCase('id');
  return channels.filter((channel) => {
    if (state.source !== 'all' && !(channel.sources || []).includes(state.source)) return false;
    if (state.category !== 'all' && channel.group !== state.category) return false;
    if (!query) return true;
    return [channel.name, channel.tvgId, channel.group, channel.url, ...(channel.sourceNames || [])]
      .filter(Boolean)
      .some((value) => String(value).toLocaleLowerCase('id').includes(query));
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
    const sourceStatus = hasSourceHealth ? 'Terhubung' : 'Menunggu tes';
    const sourceStatusClass = hasSourceHealth ? '' : ' pending';
    const checkedAt = hasSourceHealth
      ? formatDate(catalog.healthCheck?.checkedAt || catalog.generatedAt, true)
      : 'Belum diuji';
    return `<article class="source-card">
      <div class="${logoClass}" aria-hidden="true">${logoMarkup}<span class="source-logo-fallback">${escapeHtml(fallback)}</span></div>
      <div class="source-info">
        <div class="source-title-row"><span class="source-title">${escapeHtml(name)}</span><span class="source-active${sourceStatusClass}">${sourceStatus}</span></div>
        <div class="source-description">${escapeHtml(description)}</div>
        <div class="source-meta"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><path d="m10 9 5 3-5 3z"/></svg>${linkSummary}</span><span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></svg>${escapeHtml(checkedAt)}</span></div>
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

async function loadCatalog() {
  const dataUrl = new URL('./channels.json', document.baseURI);
  dataUrl.searchParams.set('v', Date.now());
  const response = await fetch(dataUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Gagal memuat katalog (${response.status}).`);
  const catalog = await response.json();
  if (!Array.isArray(catalog.channels) || !catalog.stats) throw new Error('Format data katalog tidak dikenali.');
  state.catalog = catalog;
  fillSummary(catalog);
  fillCategoryFilter(catalog);
  renderSources(catalog);
  renderChannels();
  setPlaylistAnchors();
}

async function refreshCatalog() {
  if (elements.refresh.disabled) return;
  elements.refresh.disabled = true;
  elements.refresh.classList.add('is-loading');
  const label = elements.refresh.querySelector('span');
  const originalLabel = label?.textContent || 'Perbarui sumber';
  if (label) label.textContent = 'Menyinkronkan';

  const refreshUrl = new URL('./api/refresh', document.baseURI);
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
      showToast('Sinkronisasi manual tersedia saat server Node.js berjalan. Pembaruan terjadwal tetap dapat digunakan.', { error: true });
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

loadCatalog().catch((error) => {
  elements.channelList.innerHTML = `<div class="empty-state"><strong>Katalog belum tersedia</strong><span>${escapeHtml(error.message)}<br />Jalankan <code>npm run update</code> untuk mengambil data awal.</span></div>`;
  document.querySelector('#sidebar-status').textContent = 'Data belum tersedia';
  elements.resultLabel.textContent = 'Gagal memuat data';
  showToast('Belum ada data playlist. Jalankan npm run update terlebih dahulu.', { error: true });
});
