/* ==========================================================================
   OPUS ELITE IPTV — Clean Core Engine & YouTube/Netflix Player Controller
   ========================================================================== */

(function () {
  'use strict';

  // --- Global Error Hook ---
  window.onerror = function (msg, url, line) {
    console.error('[OpusElite Error]', msg, url + ':' + line);
  };

  // --- State ---
  let liveRaw = [];
  let moviesRaw = [];
  let seriesRaw = [];

  let currentTab = 'live'; // live | movies | series | favorites
  let currentCategory = 'all';
  let searchQuery = '';

  let groupedItems = [];
  let filteredItems = [];
  let renderLimit = 60;
  const RENDER_CHUNK = 60;

  let savedPlaylists = [];
  let activePlaylistId = '';

  let favorites = new Set();
  let hiddenGroups = new Set();
  let pinnedGroups = new Set();
  let customGroupOrder = []; // ordered group names
  let groupSortMode = 'custom'; // custom | az | za | count

  let channelSortMode = 'default'; // default | az | za | quality | healthy
  let qualityFilter = 'all'; // all | 4k | raw | hd
  let hideDeadChannels = false;
  let groupingEnabled = true;
  let viewMode = 'grid'; // grid | list

  let deadUrls = {}; // url -> timestamp

  // Player state
  let activeChannel = null;
  let activeSourceIndex = 0;
  let hlsInstance = null;
  let mpegtsPlayer = null;
  let isLandscapeFullscreen = false;
  let isPlayerLocked = false;
  let overlayTimer = null;
  let stallTimeout = null;
  let statsTimer = null;
  let recTimer = null;
  let recStartTime = 0;
  let isRecording = false;
  let aspectIdx = 0;
  const ASPECT_MODES = ['contain', 'cover', 'fill'];
  const ASPECT_LABELS = ['Sığdır', 'Doldur', '16:9'];

  // Settings
  let settings = {
    autoFailover: true,
    autoPip: true,
    clipboardDetect: true,
    bufferSec: 5
  };

  let lastDetectedClipboard = '';

  // --- Demo Fallback Channels ---
  const DEMO_LIVE = [
    { id: 'd1', name: 'TRT World 4K', category: 'TR: HABER', url: 'https://tv-trtworld.medya.trt.com.tr/live/trtworld/index.m3u8', logo: '', type: 'live' },
    { id: 'd2', name: 'Euronews Türkçe', category: 'TR: HABER', url: 'https://euronews-euronews-turkish-1-tr.samsung.wurl.com/manifest/playlist.m3u8', logo: '', type: 'live' },
    { id: 'd3', name: 'Bloomberg HD', category: 'EKONOMİ', url: 'https://liveproduseast.global.ssl.fastly.net/us/Channel-HB-bbg-en-US-us/live.m3u8', logo: '', type: 'live' }
  ];

  // --- DOM Cache ---
  const $ = (id) => document.getElementById(id);

  // --- Helpers ---
  function vibrate(ms) {
    try {
      if (window.Android && window.Android.vibrate) window.Android.vibrate(ms);
    } catch (e) {}
  }

  function showToast(text) {
    const wrap = $('toastWrap');
    if (!wrap) return;
    const div = document.createElement('div');
    div.className = 'toast-msg';
    div.textContent = text;
    wrap.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.2s';
      setTimeout(() => div.remove(), 220);
    }, 2400);
  }

  function esc(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDuration(sec) {
    if (isNaN(sec) || sec < 0) return '00:00';
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  // --- IndexedDB ---
  const DB_NAME = 'OpusEliteDB';
  const DB_VER = 1;

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('streams')) {
          db.createObjectStore('streams');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbPut(key, val) {
    try {
      const db = await openDB();
      return new Promise((resolve) => {
        const tx = db.transaction('streams', 'readwrite');
        tx.objectStore('streams').put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
    } catch (e) { return false; }
  }

  async function dbGet(key) {
    try {
      const db = await openDB();
      return new Promise((resolve) => {
        const tx = db.transaction('streams', 'readonly');
        const req = tx.objectStore('streams').get(key);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
    } catch (e) { return []; }
  }

  // --- Native / Fetch HTTP (Async fetch first, native bridge fallback) ---
  async function httpGetText(url) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return await resp.text();
    } catch (e) {}
    if (window.Android && window.Android.httpGet) {
      const res = window.Android.httpGet(url);
      if (res && !res.startsWith('ERROR:')) return res;
    }
    throw new Error('Veri alınamadı');
  }

  async function httpGetJson(url) {
    const txt = await httpGetText(url);
    return JSON.parse(txt);
  }

  // --- Quality Parsing & Ranking ---
  function parseChannelMeta(rawName, cat) {
    let name = (rawName || '').trim();
    let quality = 'HD';
    const upper = name.toUpperCase();

    if (upper.includes('RAW') && (upper.includes('50') || upper.includes('60'))) quality = 'RAW 50FPS';
    else if (upper.includes('4K') && upper.includes('UHD')) quality = '4K UHD';
    else if (upper.includes('4K')) quality = '4K';
    else if (upper.includes('UHD')) quality = 'UHD';
    else if (upper.includes('RAW')) quality = 'RAW';
    else if (upper.includes('50FPS') || upper.includes('50 FPS') || upper.includes('60FPS')) quality = '50FPS';
    else if (upper.includes('FHD') || upper.includes('1080')) quality = 'FHD';
    else if (upper.includes('HEVC') || upper.includes('H265') || upper.includes('H.265')) quality = 'HEVC';
    else if (upper.includes('SD') || upper.includes('480')) quality = 'SD';

    // Normalize display name by stripping quality tags & country prefixes for smart grouping
    let norm = name
      .replace(/^(TR|UK|US|DE|FR|NL|IT|ES|RU|AR|AZ|BEIN)\s*[:|\-]\s*/i, '')
      .replace(/\b(4K UHD|4K|UHD|RAW|50\s*FPS|60\s*FPS|FHD|HEVC|H\.?265|H\.?264|1080P|720P|HD|SD|VIP|BACKUP|YEDEK|NOT 24\/7)\b/gi, '')
      .replace(/[\[\]()]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!norm) norm = name;
    return { normName: norm, quality };
  }

  function qualityRank(q) {
    switch (q) {
      case 'RAW 50FPS': return 100;
      case '4K UHD': return 95;
      case '4K': return 90;
      case 'UHD': return 85;
      case 'RAW': return 80;
      case '50FPS': return 75;
      case 'FHD': return 70;
      case 'HEVC': return 65;
      case 'HD': return 50;
      case 'SD': return 30;
      default: return 10;
    }
  }

  function isUrlDead(url) {
    const ts = deadUrls[url];
    if (!ts) return false;
    // Expire dead mark after 12 hours
    if (Date.now() - ts > 12 * 3600 * 1000) {
      delete deadUrls[url];
      return false;
    }
    return true;
  }

  function markUrlDead(url) {
    if (!url) return;
    deadUrls[url] = Date.now();
    try { localStorage.setItem('opus_dead_urls', JSON.stringify(deadUrls)); } catch (e) {}
    updateDeadCountUI();
  }

  function updateDeadCountUI() {
    const el = $('deadCountLabel');
    if (el) el.textContent = Object.keys(deadUrls).length;
  }

  // --- Grouping Channels ---
  function buildGroupedItems(sourceTab) {
    let raw = [];
    if (sourceTab === 'live') raw = liveRaw;
    else if (sourceTab === 'movies') raw = moviesRaw;
    else if (sourceTab === 'series') raw = seriesRaw;
    else if (sourceTab === 'favorites') {
      raw = [...liveRaw, ...moviesRaw, ...seriesRaw];
    }

    if (sourceTab === 'favorites') {
      // Group live ones if enabled, filter by favorites
      const map = new Map();
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch.name && (ch.name.includes('***') || ch.name.startsWith('==='))) continue;
        const favKey = ch.id || ch.name;
        const { normName, quality } = parseChannelMeta(ch.name, ch.category);
        const id = ch.id || ('item_' + i);
        const isFav = favorites.has(id) || favorites.has(normName.toLowerCase());
        if (!isFav) continue;

        const key = ch.type === 'live' && groupingEnabled ? normName.toLowerCase() : id;
        if (!map.has(key)) {
          map.set(key, {
            id,
            name: ch.type === 'live' && groupingEnabled ? normName : ch.name,
            category: ch.category || 'Genel',
            categories: [ch.category || 'Genel'],
            logo: ch.logo || '',
            type: ch.type || 'live',
            rating: ch.rating || '',
            series_id: ch.series_id,
            sources: [{ quality: ch.type === 'live' ? quality : (ch.container_extension || 'VOD').toUpperCase(), url: ch.url, rawName: ch.name }]
          });
        } else {
          const ex = map.get(key);
          if (!ex.sources.some(s => s.url === ch.url)) {
            ex.sources.push({ quality, url: ch.url, rawName: ch.name });
          }
        }
      }
      const list = Array.from(map.values());
      list.forEach(item => sortChannelSources(item));
      return list;
    }

    if (sourceTab !== 'live' || !groupingEnabled) {
      return raw
        .filter(ch => !(ch.name && (ch.name.includes('***') || ch.name.startsWith('==='))))
        .map((ch, idx) => ({
          id: ch.id || String(idx),
          name: ch.name || 'Adsız',
          category: ch.category || 'Genel',
          categories: [ch.category || 'Genel'],
          logo: ch.logo || '',
          type: ch.type || sourceTab,
          rating: ch.rating || '',
          series_id: ch.series_id,
          providerName: ch.providerName || '',
          sources: [{
            quality: ch.type === 'live' ? parseChannelMeta(ch.name, ch.category).quality : (ch.container_extension || 'VOD').toUpperCase(),
            url: ch.url,
            rawName: ch.name
          }]
        }));
    }

    // Group Live TV channels across playlists by normalized name
    const map = new Map();
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      const rawName = ch.name || '';
      if (rawName.includes('***') || rawName.startsWith('===') || rawName.startsWith('---')) continue;

      const { normName, quality } = parseChannelMeta(rawName, ch.category);
      const cat = ch.category || 'Genel';
      const key = normName.toLowerCase();
      const srcObj = { quality, url: ch.url, rawName: rawName, providerName: ch.providerName || '' };

      if (!map.has(key)) {
        map.set(key, {
          id: ch.id || String(i),
          name: normName,
          category: cat,
          categories: [cat],
          logo: ch.logo || '',
          type: 'live',
          sources: [srcObj]
        });
      } else {
        const ex = map.get(key);
        if (!ex.sources.some(s => s.url === ch.url)) {
          ex.sources.push(srcObj);
        }
        if (!ex.categories.includes(cat)) ex.categories.push(cat);
        if (!ex.logo && ch.logo) ex.logo = ch.logo;
      }
    }

    const grouped = Array.from(map.values());
    grouped.forEach(item => sortChannelSources(item));
    return grouped;
  }

  function sortChannelSources(item) {
    item.sources.sort((a, b) => {
      const aDead = isUrlDead(a.url) ? 1 : 0;
      const bDead = isUrlDead(b.url) ? 1 : 0;
      if (aDead !== bDead) return aDead - bDead; // healthy first!
      return qualityRank(b.quality) - qualityRank(a.quality);
    });
    item.allDead = item.sources.every(s => isUrlDead(s.url));
  }

  // --- Categories / Groups Extraction & Sorting ---
  function getCategoryStats() {
    const counts = new Map();
    for (const item of groupedItems) {
      for (const c of item.categories) {
        counts.set(c, (counts.get(c) || 0) + 1);
      }
    }
    let list = Array.from(counts.entries()).map(([name, count]) => ({
      name,
      count,
      pinned: pinnedGroups.has(name),
      hidden: hiddenGroups.has(name),
      customIdx: customGroupOrder.indexOf(name)
    }));

    // Apply Group Sort Mode
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1; // pinned always top!
      if (groupSortMode === 'az') return a.name.localeCompare(b.name, 'tr');
      if (groupSortMode === 'za') return b.name.localeCompare(a.name, 'tr');
      if (groupSortMode === 'count') return b.count - a.count;
      // custom order
      if (a.customIdx !== -1 && b.customIdx !== -1) return a.customIdx - b.customIdx;
      if (a.customIdx !== -1) return -1;
      if (b.customIdx !== -1) return 1;
      return 0;
    });

    return list;
  }

  function renderCategoryChips() {
    const wrap = $('categoryChips');
    if (!wrap) return;
    const stats = getCategoryStats().filter(c => !c.hidden);

    let html = `<button class="cat-chip ${currentCategory === 'all' ? 'active' : ''}" data-cat="all">Tümü (${groupedItems.length})</button>`;
    for (const c of stats) {
      const pinIcon = c.pinned ? '📌 ' : '';
      html += `<button class="cat-chip ${currentCategory === c.name ? 'active' : ''} ${c.pinned ? 'pinned' : ''}" data-cat="${esc(c.name)}">${pinIcon}${esc(c.name)} (${c.count})</button>`;
    }
    wrap.innerHTML = html;

    wrap.querySelectorAll('.cat-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        vibrate(10);
        currentCategory = btn.getAttribute('data-cat');
        renderCategoryChips();
        applyFiltersAndRender();
      });
    });
  }

  // --- Filtering & Sorting Channels ---
  function applyFiltersAndRender() {
    const q = searchQuery.trim().toLowerCase();

    filteredItems = groupedItems.filter(item => {
      // Hidden groups check (if 'all' selected)
      if (currentCategory === 'all') {
        const allCatsHidden = item.categories.every(c => hiddenGroups.has(c));
        if (allCatsHidden) return false;
      } else {
        if (!item.categories.includes(currentCategory)) return false;
      }

      if (q) {
        const inName = item.name.toLowerCase().includes(q);
        const inCat = item.category.toLowerCase().includes(q);
        if (!inName && !inCat) return false;
      }

      if (hideDeadChannels && item.allDead) return false;

      if (qualityFilter !== 'all' && item.type === 'live') {
        const hasMatch = item.sources.some(s => {
          const uq = s.quality.toUpperCase();
          if (qualityFilter === '4k') return uq.includes('4K') || uq.includes('UHD');
          if (qualityFilter === 'raw') return uq.includes('RAW') || uq.includes('50FPS');
          if (qualityFilter === 'hd') return uq.includes('FHD') || uq === 'HD';
          return true;
        });
        if (!hasMatch) return false;
      }

      return true;
    });

    // Apply Channel Sort Mode
    if (channelSortMode === 'az') {
      filteredItems.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    } else if (channelSortMode === 'za') {
      filteredItems.sort((a, b) => b.name.localeCompare(a.name, 'tr'));
    } else if (channelSortMode === 'quality') {
      filteredItems.sort((a, b) => {
        const qa = a.sources[0] ? qualityRank(a.sources[0].quality) : 0;
        const qb = b.sources[0] ? qualityRank(b.sources[0].quality) : 0;
        return qb - qa;
      });
    } else if (channelSortMode === 'healthy') {
      filteredItems.sort((a, b) => (a.allDead ? 1 : 0) - (b.allDead ? 1 : 0));
    }

    renderLimit = RENDER_CHUNK;
    renderGrid();
  }

  function renderGrid() {
    const grid = $('mediaGrid');
    const empty = $('emptyState');
    const meta = $('metaCountText');
    if (!grid) return;

    const isVod = (currentTab === 'movies' || currentTab === 'series');
    grid.className = 'media-grid' + (isVod ? ' vod-view' : (viewMode === 'list' ? ' list-view' : ''));

    if (meta) {
      const sortTag = channelSortMode !== 'default' ? ` • Sıra: ${channelSortMode.toUpperCase()}` : '';
      meta.textContent = `${filteredItems.length} içerik${sortTag}`;
    }

    if (filteredItems.length === 0) {
      grid.innerHTML = '';
      if (empty) empty.style.display = 'block';
      return;
    }
    if (empty) empty.style.display = 'none';

    const slice = filteredItems.slice(0, renderLimit);
    let html = '';

    for (let i = 0; i < slice.length; i++) {
      const item = slice[i];
      const faved = isItemFav(item);

      if (isVod || item.type === 'movies' || item.type === 'series') {
        html += `
          <div class="vod-card" data-idx="${i}">
            <div class="vod-poster-box">
              ${item.logo ? `<img src="${esc(item.logo)}" loading="lazy" onerror="this.style.display='none'">` : ''}
              ${item.rating ? `<span class="vod-rating">★ ${esc(item.rating)}</span>` : ''}
            </div>
            <div class="vod-name">${esc(item.name)}</div>
          </div>
        `;
      } else {
        const topQ = item.sources[0] ? item.sources[0].quality : 'HD';
        const qClass = topQ.includes('4K') || topQ.includes('UHD') ? 'uhd' : (topQ.includes('RAW') || topQ.includes('50FPS') ? 'raw' : '');
        const backupCount = item.sources.length;
        html += `
          <div class="ch-card ${item.allDead ? 'is-dead' : ''}" data-idx="${i}">
            <div class="ch-logo-wrap">
              ${item.logo
                ? `<img src="${esc(item.logo)}" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';"><span class="ch-fallback" style="display:none;">${esc(item.name.slice(0, 2).toUpperCase())}</span>`
                : `<span class="ch-fallback">${esc(item.name.slice(0, 2).toUpperCase())}</span>`
              }
            </div>
            <div class="ch-info">
              <div class="ch-title">${esc(item.name)}</div>
              <div class="ch-badges">
                <span class="q-pill ${qClass}">${esc(topQ)}</span>
                ${backupCount > 1 ? `<span class="q-pill backup">${backupCount} Kaynak</span>` : ''}
                ${item.allDead ? `<span class="q-pill dead">Çevrimdışı</span>` : ''}
              </div>
            </div>
            <button class="ch-fav-btn ${faved ? 'faved' : ''}" data-fav="${i}">${faved ? '♥' : '♡'}</button>
          </div>
        `;
      }
    }

    grid.innerHTML = html;

    grid.querySelectorAll('.ch-card, .vod-card').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.classList.contains('ch-fav-btn')) return;
        const idx = parseInt(card.getAttribute('data-idx'), 10);
        const item = filteredItems[idx];
        if (!item) return;
        if (item.type === 'series' && item.series_id) {
          openSeriesModal(item);
        } else {
          openPlayer(item, 0);
        }
      });
    });

    grid.querySelectorAll('.ch-fav-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        vibrate(15);
        const idx = parseInt(btn.getAttribute('data-fav'), 10);
        const item = filteredItems[idx];
        if (!item) return;
        toggleFav(item);
        const faved = isItemFav(item);
        btn.classList.toggle('faved', faved);
        btn.textContent = faved ? '♥' : '♡';
        updateNavCounts();
      });
    });
  }

  function isItemFav(item) {
    return favorites.has(item.id) || favorites.has(item.name.toLowerCase());
  }

  function toggleFav(item) {
    const key = item.type === 'live' ? item.name.toLowerCase() : item.id;
    if (favorites.has(key) || favorites.has(item.id)) {
      favorites.delete(key);
      favorites.delete(item.id);
    } else {
      favorites.add(key);
    }
    try { localStorage.setItem('opus_favs', JSON.stringify(Array.from(favorites))); } catch (e) {}
  }

  function updateNavCounts() {
    if ($('navLiveCount')) $('navLiveCount').textContent = liveRaw.length;
    if ($('navMoviesCount')) $('navMoviesCount').textContent = moviesRaw.length;
    if ($('navSeriesCount')) $('navSeriesCount').textContent = seriesRaw.length;
    if ($('navFavCount')) $('navFavCount').textContent = favorites.size;
  }

  function switchTab(tab) {
    currentTab = tab;
    currentCategory = 'all';
    document.querySelectorAll('.bnav-item').forEach(el => {
      el.classList.toggle('active', el.getAttribute('data-tab') === tab);
    });
    groupedItems = buildGroupedItems(tab);
    renderCategoryChips();
    applyFiltersAndRender();
  }

  // --- Xtream & M3U Loaders ---
  async function loadXtreamPlaylist(host, user, pass, name, saveEntry = true) {
    const cleanHost = host.trim().replace(/\/+$/, '');
    const title = (name || cleanHost).trim();

    $('loadingBox').style.display = 'block';
    $('loadingText').textContent = `${title} yükleniyor...`;
    $('mediaGrid').innerHTML = '';

    try {
      const apiBase = `${cleanHost}/player_api.php?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;

      const [liveCats, liveStreams, vodCats, vodStreams, seriesCats, seriesList] = await Promise.all([
        httpGetJson(`${apiBase}&action=get_live_categories`).catch(() => []),
        httpGetJson(`${apiBase}&action=get_live_streams`).catch(() => []),
        httpGetJson(`${apiBase}&action=get_vod_categories`).catch(() => []),
        httpGetJson(`${apiBase}&action=get_vod_streams`).catch(() => []),
        httpGetJson(`${apiBase}&action=get_series_categories`).catch(() => []),
        httpGetJson(`${apiBase}&action=get_series`).catch(() => [])
      ]);

      const catMap = {};
      if (Array.isArray(liveCats)) liveCats.forEach(c => { catMap['l_' + c.category_id] = c.category_name; });
      if (Array.isArray(vodCats)) vodCats.forEach(c => { catMap['v_' + c.category_id] = c.category_name; });
      if (Array.isArray(seriesCats)) seriesCats.forEach(c => { catMap['s_' + c.category_id] = c.category_name; });

      liveRaw = Array.isArray(liveStreams) ? liveStreams.map(item => ({
        id: 'live_' + item.stream_id,
        stream_id: item.stream_id,
        name: item.name,
        category: catMap['l_' + item.category_id] || 'Canlı TV',
        logo: item.stream_icon || '',
        url: `${cleanHost}/live/${user}/${pass}/${item.stream_id}.m3u8`,
        type: 'live',
        providerName: title
      })) : [];

      moviesRaw = Array.isArray(vodStreams) ? vodStreams.map(item => ({
        id: 'vod_' + item.stream_id,
        stream_id: item.stream_id,
        name: item.name,
        category: catMap['v_' + item.category_id] || 'Filmler',
        logo: item.stream_icon || '',
        rating: item.rating || '',
        container_extension: item.container_extension || 'mp4',
        url: `${cleanHost}/movie/${user}/${pass}/${item.stream_id}.${item.container_extension || 'mp4'}`,
        type: 'movies',
        providerName: title
      })) : [];

      seriesRaw = Array.isArray(seriesList) ? seriesList.map(item => ({
        id: 'ser_' + item.series_id,
        series_id: item.series_id,
        name: item.name,
        category: catMap['s_' + item.category_id] || 'Diziler',
        logo: item.cover || '',
        rating: item.rating || '',
        plot: item.plot || '',
        url: '',
        type: 'series',
        host: cleanHost,
        user: user,
        pass: pass,
        providerName: title
      })) : [];

      await dbPut('live', liveRaw);
      await dbPut('movies', moviesRaw);
      await dbPut('series', seriesRaw);

      if (saveEntry) {
        const entry = {
          id: 'pl_' + btoa(cleanHost + user).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14),
          type: 'xtream',
          name: title,
          host: cleanHost,
          user,
          pass,
          enabledInMerge: true,
          count: liveRaw.length + moviesRaw.length + seriesRaw.length
        };
        upsertPlaylist(entry);
      }

      if ($('activePlaylistLabel')) $('activePlaylistLabel').textContent = title;
      updateNavCounts();
      switchTab('live');
      showToast(`✓ ${liveRaw.length} kanal, ${moviesRaw.length} film yüklendi!`);
    } catch (e) {
      console.error(e);
      showToast('Bağlantı hatası: ' + e.message);
    } finally {
      $('loadingBox').style.display = 'none';
    }
  }

  function parseM3uText(text, providerName) {
    const lines = text.split(/\r?\n/);
    const l = [], m = [], s = [];
    let cur = null;
    let idx = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF:')) {
        const nameMatch = line.match(/,(.+)$/);
        const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
        const grpMatch = line.match(/group-title="([^"]+)"/i);
        cur = {
          id: 'm3u_' + (++idx),
          name: nameMatch ? nameMatch[1].trim() : 'Kanal ' + idx,
          logo: logoMatch ? logoMatch[1] : '',
          category: grpMatch ? grpMatch[1] : 'Genel',
          providerName: providerName || 'M3U'
        };
      } else if (!line.startsWith('#') && cur) {
        cur.url = line;
        const low = line.toLowerCase();
        if (low.includes('/movie/') || low.endsWith('.mp4') || low.endsWith('.mkv')) {
          cur.type = 'movies';
          m.push(cur);
        } else if (low.includes('/series/')) {
          cur.type = 'series';
          s.push(cur);
        } else {
          cur.type = 'live';
          l.push(cur);
        }
        cur = null;
      }
    }
    return { live: l, movies: m, series: s };
  }

  async function loadM3uPlaylist(url, name, saveEntry = true) {
    const cleanUrl = url.trim();
    const title = (name || 'M3U Liste').trim();

    $('loadingBox').style.display = 'block';
    $('loadingText').textContent = `${title} indiriliyor...`;

    try {
      const txt = await httpGetText(cleanUrl);
      const parsed = parseM3uText(txt, title);
      liveRaw = parsed.live;
      moviesRaw = parsed.movies;
      seriesRaw = parsed.series;

      await dbPut('live', liveRaw);
      await dbPut('movies', moviesRaw);
      await dbPut('series', seriesRaw);

      if (saveEntry) {
        const entry = {
          id: 'pl_m3u_' + cleanUrl.length + '_' + Date.now().toString(36),
          type: 'm3u',
          name: title,
          url: cleanUrl,
          enabledInMerge: true,
          count: liveRaw.length + moviesRaw.length + seriesRaw.length
        };
        upsertPlaylist(entry);
      }

      if ($('activePlaylistLabel')) $('activePlaylistLabel').textContent = title;
      updateNavCounts();
      switchTab('live');
      showToast(`✓ ${liveRaw.length} M3U içeriği yüklendi!`);
    } catch (e) {
      showToast('M3U yüklenemedi: ' + e.message);
    } finally {
      $('loadingBox').style.display = 'none';
    }
  }

  function upsertPlaylist(entry) {
    const existingIdx = savedPlaylists.findIndex(p => p.id === entry.id || (p.type === entry.type && ((p.host && p.host === entry.host && p.user === entry.user) || (p.url && p.url === entry.url))));
    if (existingIdx !== -1) {
      savedPlaylists[existingIdx] = { ...savedPlaylists[existingIdx], ...entry };
      activePlaylistId = savedPlaylists[existingIdx].id;
    } else {
      savedPlaylists.push(entry);
      activePlaylistId = entry.id;
    }
    savePlaylistsStorage();
  }

  function savePlaylistsStorage() {
    try {
      localStorage.setItem('opus_playlists', JSON.stringify(savedPlaylists));
      localStorage.setItem('opus_active_pl', activePlaylistId);
    } catch (e) {}
  }

  async function mergeSelectedPlaylists() {
    const enabled = savedPlaylists.filter(p => p.enabledInMerge !== false);
    if (enabled.length === 0) {
      showToast('Birleştirilecek aktif liste seçili değil.');
      return;
    }

    $('loadingBox').style.display = 'block';
    $('loadingText').textContent = `${enabled.length} oynatma listesi birleştiriliyor...`;

    let allL = [], allM = [], allS = [];
    for (const pl of enabled) {
      try {
        if (pl.type === 'xtream') {
          const apiBase = `${pl.host}/player_api.php?username=${encodeURIComponent(pl.user)}&password=${encodeURIComponent(pl.pass)}`;
          const [cats, strs] = await Promise.all([
            httpGetJson(`${apiBase}&action=get_live_categories`).catch(() => []),
            httpGetJson(`${apiBase}&action=get_live_streams`).catch(() => [])
          ]);
          const cmap = {};
          if (Array.isArray(cats)) cats.forEach(c => cmap[c.category_id] = c.category_name);
          if (Array.isArray(strs)) {
            strs.forEach(item => allL.push({
              id: `${pl.id}_l_${item.stream_id}`,
              stream_id: item.stream_id,
              name: item.name,
              category: cmap[item.category_id] || 'Canlı TV',
              logo: item.stream_icon || '',
              url: `${pl.host}/live/${pl.user}/${pl.pass}/${item.stream_id}.m3u8`,
              type: 'live',
              providerName: pl.name
            }));
          }
        } else if (pl.type === 'm3u' && pl.url) {
          const txt = await httpGetText(pl.url);
          const parsed = parseM3uText(txt, pl.name);
          allL.push(...parsed.live);
          allM.push(...parsed.movies);
          allS.push(...parsed.series);
        }
      } catch (e) {
        console.warn('Merge error for playlist:', pl.name, e);
      }
    }

    if (allL.length > 0 || allM.length > 0) {
      liveRaw = allL;
      if (allM.length > 0) moviesRaw = allM;
      if (allS.length > 0) seriesRaw = allS;
      await dbPut('live', liveRaw);
      await dbPut('movies', moviesRaw);
      await dbPut('series', seriesRaw);
      activePlaylistId = 'MERGED';
      if ($('activePlaylistLabel')) $('activePlaylistLabel').textContent = `Birleşik (${enabled.length} Liste)`;
      updateNavCounts();
      switchTab('live');
      showToast(`✓ ${enabled.length} liste birleştirildi (${liveRaw.length} kanal)!`);
    } else {
      showToast('Birleştirilecek kanal alınamadı.');
    }
    $('loadingBox').style.display = 'none';
  }

  // ==========================================================================
  // PLAYER ENGINE (YouTube / Netflix Touch + Smart Failover + Recording + PiP)
  // ==========================================================================
  function openPlayer(channel, sourceIdx) {
    vibrate(15);
    activeChannel = channel;
    // Choose first non-dead source if sourceIdx not explicitly forced
    if (typeof sourceIdx === 'number') {
      activeSourceIndex = sourceIdx;
    } else {
      const healthyIdx = channel.sources.findIndex(s => !isUrlDead(s.url));
      activeSourceIndex = healthyIdx !== -1 ? healthyIdx : 0;
    }

    const src = channel.sources[activeSourceIndex] || channel.sources[0];
    if (!src || !src.url) {
      showToast('Akış adresi bulunamadı.');
      return;
    }

    $('playerScreen').style.display = 'flex';
    $('playerOverlay').classList.remove('hidden');
    $('qualityPopup').style.display = 'none';
    $('landscapeDrawer').style.display = 'none';

    updatePlayerHeaderMeta(channel, src);
    renderPortraitDetails(channel);
    startStream(src.url);
    resetOverlayTimer();

    if (window.Android) {
      if (window.Android.setPlaybackState) window.Android.setPlaybackState(true);
    }
  }

  function updatePlayerHeaderMeta(channel, src) {
    if ($('pTitle')) $('pTitle').textContent = channel.name;
    if ($('pSubtitle')) $('pSubtitle').textContent = `${channel.category || 'Canlı'} • ${src.quality}`;
    if ($('pQualityLabel')) $('pQualityLabel').textContent = src.quality;
    if ($('pdTitle')) $('pdTitle').textContent = channel.name;
    if ($('pdSub')) $('pdSub').textContent = `${channel.category || 'Canlı'} • ${src.quality}${src.providerName ? ' • ' + src.providerName : ''}`;
    if ($('pdLogo')) {
      $('pdLogo').src = channel.logo || '';
      $('pdLogo').style.display = channel.logo ? 'block' : 'none';
    }
    if ($('btnPortraitFav')) {
      const f = isItemFav(channel);
      $('btnPortraitFav').textContent = f ? '♥' : '♡';
      $('btnPortraitFav').classList.toggle('faved', f);
    }

    const isLive = channel.type === 'live';
    if ($('btnLiveResync')) $('btnLiveResync').style.display = isLive ? 'inline-flex' : 'none';
    if ($('pTimeRight')) $('pTimeRight').textContent = isLive ? 'CANLI' : '00:00';
    if ($('pTimeLeft')) $('pTimeLeft').textContent = isLive ? 'CANLI' : '00:00';
    if ($('pSeekBar')) $('pSeekBar').value = isLive ? 100 : 0;
  }

  function startStream(url) {
    destroyStream();
    clearStallTimer();

    const video = $('videoEl');
    $('playerSpinner').style.display = 'flex';
    $('playerStatusText').textContent = 'Bağlanıyor...';

    // Smart Stall / Broken Link Auto-Failover
    stallTimeout = setTimeout(() => {
      if (video.paused || video.readyState < 2) {
        triggerFailover('Zaman aşımı (6.5s)');
      }
    }, 6500);

    const low = url.toLowerCase();
    const isHls = low.includes('.m3u8');
    const isTs = low.includes('.ts') && !low.includes('.mp4') && !low.includes('.mkv');

    if (isHls && typeof Hls !== 'undefined' && Hls.isSupported()) {
      hlsInstance = new Hls({
        enableWorker: false,
        liveSyncDurationCount: settings.bufferSec >= 10 ? 5 : 3,
        maxBufferLength: 30,
        backBufferLength: 20, // enables crisp 20s+ back seek/timeshift
        manifestLoadingTimeOut: 12000,
        fragLoadingTimeOut: 15000
      });
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(video);

      hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
      });
      hlsInstance.on(Hls.Events.FRAG_BUFFERED, () => {
        clearStallTimer();
        $('playerSpinner').style.display = 'none';
        updatePlayIcon(true);
      });
      hlsInstance.on(Hls.Events.ERROR, (ev, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hlsInstance.recoverMediaError();
          } else {
            triggerFailover('Akış ağ hatası');
          }
        }
      });
    } else if (isTs && typeof mpegts !== 'undefined' && mpegts.isSupported()) {
      try {
        mpegtsPlayer = mpegts.createPlayer({ type: 'mse', isLive: true, url }, {
          enableWorker: false,
          stashInitialSize: 1024 * 1024,
          enableStashBuffer: true
        });
        mpegtsPlayer.attachMediaElement(video);
        mpegtsPlayer.load();
        mpegtsPlayer.play().catch(() => {});
        mpegtsPlayer.on(mpegts.Events.ERROR, () => triggerFailover('MPEG-TS hatası'));
      } catch (e) {
        playNativeVideo(url);
      }
    } else {
      playNativeVideo(url);
    }

    video.onplaying = () => {
      clearStallTimer();
      $('playerSpinner').style.display = 'none';
      updatePlayIcon(true);
    };
    video.oncanplay = () => {
      clearStallTimer();
      $('playerSpinner').style.display = 'none';
    };
    video.ontimeupdate = handleTimeUpdate;
    startStatsLoop();
  }

  function playNativeVideo(url) {
    const video = $('videoEl');
    video.src = url;
    video.load();
    video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
    video.onerror = () => triggerFailover('Video açılamadı');
  }

  function triggerFailover(reason) {
    clearStallTimer();
    if (!activeChannel) return;

    const failedSrc = activeChannel.sources[activeSourceIndex];
    if (failedSrc) markUrlDead(failedSrc.url);

    if (!settings.autoFailover) {
      $('playerSpinner').style.display = 'none';
      showToast('Yayın hatası: ' + reason);
      return;
    }

    // Find next healthy backup source
    let nextIdx = -1;
    for (let i = activeSourceIndex + 1; i < activeChannel.sources.length; i++) {
      if (!isUrlDead(activeChannel.sources[i].url)) {
        nextIdx = i;
        break;
      }
    }

    if (nextIdx !== -1) {
      const nextSrc = activeChannel.sources[nextIdx];
      showToast(`${failedSrc ? failedSrc.quality : 'Kaynak'} çalışmadı → ${nextSrc.quality} açılıyor`);
      openPlayer(activeChannel, nextIdx);
    } else {
      activeChannel.allDead = true;
      showToast(`⚠️ ${activeChannel.name} çevrimdışı, sonraki kanala geçiliyor...`);
      setTimeout(() => playAdjacentChannel(1), 900);
    }
  }

  function handleTimeUpdate() {
    const video = $('videoEl');
    if (!activeChannel || !video) return;

    if (activeChannel.type === 'live') {
      if (video.seekable && video.seekable.length > 0) {
        const sStart = video.seekable.start(0);
        const sEnd = video.seekable.end(0);
        const span = sEnd - sStart;
        const behind = sEnd - video.currentTime;

        if (span > 3) {
          $('pSeekBar').value = Math.max(0, Math.min(100, ((video.currentTime - sStart) / span) * 100));
        } else {
          $('pSeekBar').value = 100;
        }

        const resyncBtn = $('btnLiveResync');
        if (behind > 8) {
          const bText = `-${formatDuration(behind)}`;
          $('pTimeLeft').textContent = bText;
          if (resyncBtn) {
            resyncBtn.classList.remove('is-live');
            resyncBtn.textContent = `↺ Canlıya Dön (${bText})`;
          }
        } else {
          $('pTimeLeft').textContent = 'CANLI';
          if (resyncBtn) {
            resyncBtn.classList.add('is-live');
            resyncBtn.textContent = '● CANLI';
          }
        }
      }
    } else if (video.duration && !isNaN(video.duration)) {
      $('pSeekBar').value = (video.currentTime / video.duration) * 100;
      $('pTimeLeft').textContent = formatDuration(video.currentTime);
      $('pTimeRight').textContent = formatDuration(video.duration);
    }
  }

  function clearStallTimer() {
    if (stallTimeout) { clearTimeout(stallTimeout); stallTimeout = null; }
  }

  function destroyStream() {
    clearStallTimer();
    if (hlsInstance) { try { hlsInstance.destroy(); } catch (e) {} hlsInstance = null; }
    if (mpegtsPlayer) { try { mpegtsPlayer.destroy(); } catch (e) {} mpegtsPlayer = null; }
    const video = $('videoEl');
    if (video) {
      try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
    }
  }

  function closePlayer() {
    vibrate(15);
    destroyStream();
    stopStatsLoop();
    if (isRecording) toggleRecording();
    setFullscreenMode(false);
    $('playerScreen').style.display = 'none';
    activeChannel = null;
    if (window.Android && window.Android.setPlaybackState) window.Android.setPlaybackState(false);
  }

  function setFullscreenMode(enable) {
    isLandscapeFullscreen = enable;
    document.body.classList.toggle('player-landscape', enable);
    if ($('btnLandscapeDrawer')) $('btnLandscapeDrawer').style.display = enable ? 'inline-flex' : 'none';
    if ($('btnPortraitFullscreen')) $('btnPortraitFullscreen').textContent = enable ? 'Küçült' : '⛶ Tam Ekran İzle';

    if (window.Android) {
      if (window.Android.setOrientation) window.Android.setOrientation(enable ? 'landscape' : 'portrait');
      if (window.Android.setImmersiveFullscreen) window.Android.setImmersiveFullscreen(enable);
    }
  }

  window.onOrientationChanged = function (isLand) {
    if ($('playerScreen').style.display === 'flex') {
      isLandscapeFullscreen = isLand;
      document.body.classList.toggle('player-landscape', isLand);
      if ($('btnLandscapeDrawer')) $('btnLandscapeDrawer').style.display = isLand ? 'inline-flex' : 'none';
      if (window.Android && window.Android.setImmersiveFullscreen) window.Android.setImmersiveFullscreen(isLand);
    }
  };

  function updatePlayIcon(playing) {
    if ($('iconPlay')) $('iconPlay').style.display = playing ? 'none' : 'block';
    if ($('iconPause')) $('iconPause').style.display = playing ? 'block' : 'none';
  }

  function togglePlayPause() {
    const v = $('videoEl');
    if (!v) return;
    if (v.paused) { v.play().catch(() => {}); updatePlayIcon(true); }
    else { v.pause(); updatePlayIcon(false); }
    resetOverlayTimer();
  }

  function seekRelative(deltaSec) {
    const v = $('videoEl');
    if (!v || !activeChannel) return;
    if (activeChannel.type === 'live') {
      if (v.seekable && v.seekable.length > 0) {
        const minT = v.seekable.start(0);
        const maxT = v.seekable.end(0);
        v.currentTime = Math.max(minT, Math.min(maxT, v.currentTime + deltaSec));
      }
    } else if (!isNaN(v.duration)) {
      v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + deltaSec));
    }
    triggerRipple(deltaSec < 0 ? 'left' : 'right');
  }

  function triggerRipple(side) {
    const el = $(side === 'left' ? 'rippleLeft' : 'rippleRight');
    if (!el) return;
    el.classList.add('active');
    setTimeout(() => el.classList.remove('active'), 450);
  }

  function playAdjacentChannel(dir) {
    if (!activeChannel) return;
    const list = filteredItems.length ? filteredItems : groupedItems;
    if (!list.length) return;
    const curIdx = list.findIndex(c => c.id === activeChannel.id || c.name === activeChannel.name);
    let nextIdx = curIdx === -1 ? 0 : (curIdx + dir + list.length) % list.length;

    // Skip allDead channels if possible
    for (let step = 0; step < list.length; step++) {
      const candidate = list[(nextIdx + step * dir + list.length) % list.length];
      if (!candidate.allDead) {
        openPlayer(candidate);
        return;
      }
    }
    openPlayer(list[nextIdx]);
  }

  function resetOverlayTimer() {
    if (overlayTimer) clearTimeout(overlayTimer);
    if (isPlayerLocked) return;
    overlayTimer = setTimeout(() => {
      const v = $('videoEl');
      if (v && !v.paused && $('qualityPopup').style.display !== 'flex') {
        $('playerOverlay').classList.add('hidden');
      }
    }, 3500);
  }

  // --- YouTube / Netflix Touch Gestures on VideoStage ---
  function initVideoTouchGestures() {
    const stage = $('videoStage');
    if (!stage) return;

    let touchStartX = 0, touchStartY = 0, touchStartTime = 0;
    let gestureType = null; // 'brightness' | 'volume' | 'seek'
    let startVal = 0;
    let didMove = false;
    let lastTapTime = 0;
    let lastTapX = 0;
    let singleTapTimer = null;

    stage.addEventListener('touchstart', (e) => {
      if (e.target.closest('button, input, .quality-popup, .landscape-drawer')) return;
      if (isPlayerLocked) return;
      if (e.touches.length !== 1) return;

      const t = e.touches[0];
      touchStartX = t.clientX;
      touchStartY = t.clientY;
      touchStartTime = Date.now();
      gestureType = null;
      didMove = false;
    }, { passive: true });

    stage.addEventListener('touchmove', (e) => {
      if (e.target.closest('button, input, .quality-popup, .landscape-drawer')) return;
      if (isPlayerLocked || e.touches.length !== 1) return;

      const t = e.touches[0];
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      const rect = stage.getBoundingClientRect();

      if (!gestureType) {
        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx) * 1.3) {
          const relX = (touchStartX - rect.left) / rect.width;
          if (relX < 0.42) {
            gestureType = 'brightness';
            startVal = (window.Android && window.Android.getBrightnessPercent) ? window.Android.getBrightnessPercent() : 60;
          } else if (relX > 0.58) {
            gestureType = 'volume';
            startVal = (window.Android && window.Android.getVolumePercent) ? window.Android.getVolumePercent() : 80;
          }
          didMove = true;
        } else if (Math.abs(dx) > 22 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          // Horizontal seek only on VOD or if seekable > 5s
          const v = $('videoEl');
          if (v && activeChannel && (activeChannel.type !== 'live' || (v.seekable && v.seekable.length && v.seekable.end(0) - v.seekable.start(0) > 6))) {
            gestureType = 'seek';
            startVal = v.currentTime || 0;
            didMove = true;
          }
        }
      }

      if (!gestureType) return;

      const hud = $('gestureHud');
      hud.style.display = 'flex';

      if (gestureType === 'brightness') {
        const deltaPct = Math.round((-dy / rect.height) * 140);
        const nextB = Math.max(2, Math.min(100, startVal + deltaPct));
        if (window.Android && window.Android.setBrightnessPercent) window.Android.setBrightnessPercent(nextB);
        $('gestureIcon').textContent = '☀️';
        $('gestureFill').style.width = nextB + '%';
        $('gestureText').textContent = nextB + '%';
      } else if (gestureType === 'volume') {
        const deltaPct = Math.round((-dy / rect.height) * 140);
        const nextV = Math.max(0, Math.min(100, startVal + deltaPct));
        if (window.Android && window.Android.setVolumePercent) window.Android.setVolumePercent(nextV);
        else $('videoEl').volume = nextV / 100;
        $('gestureIcon').textContent = nextV === 0 ? '🔇' : '🔊';
        $('gestureFill').style.width = nextV + '%';
        $('gestureText').textContent = nextV + '%';
      } else if (gestureType === 'seek') {
        const deltaSec = Math.round((dx / rect.width) * 120);
        const v = $('videoEl');
        const target = Math.max(0, startVal + deltaSec);
        $('gestureIcon').textContent = deltaSec >= 0 ? '⏩' : '⏪';
        $('gestureFill').style.width = '100%';
        $('gestureText').textContent = `${deltaSec >= 0 ? '+' : ''}${deltaSec}s`;
        stage.dataset.pendingSeek = String(target);
      }
    }, { passive: true });

    stage.addEventListener('touchend', (e) => {
      if (e.target.closest('button, input, .quality-popup, .landscape-drawer')) return;
      $('gestureHud').style.display = 'none';

      if (isPlayerLocked) {
        $('btnUnlockControls').style.display = 'block';
        setTimeout(() => { if (isPlayerLocked) $('btnUnlockControls').style.display = 'none'; }, 2500);
        return;
      }

      if (didMove) {
        if (gestureType === 'seek' && stage.dataset.pendingSeek) {
          const target = parseFloat(stage.dataset.pendingSeek);
          delete stage.dataset.pendingSeek;
          try { $('videoEl').currentTime = target; } catch (err) {}
        }
        return;
      }

      // Tap / Double Tap detection (YouTube Standard)
      const now = Date.now();
      const rect = stage.getBoundingClientRect();
      const relX = (touchStartX - rect.left) / rect.width;

      if (now - lastTapTime < 280 && Math.abs(touchStartX - lastTapX) < 110) {
        if (singleTapTimer) clearTimeout(singleTapTimer);
        lastTapTime = 0;

        if (relX < 0.36) seekRelative(-10);
        else if (relX > 0.64) seekRelative(10);
        else togglePlayPause();
      } else {
        lastTapTime = now;
        lastTapX = touchStartX;
        if (singleTapTimer) clearTimeout(singleTapTimer);
        singleTapTimer = setTimeout(() => {
          // Close quality popup if open
          if ($('qualityPopup').style.display === 'flex') {
            $('qualityPopup').style.display = 'none';
            return;
          }
          const ov = $('playerOverlay');
          const wasHidden = ov.classList.contains('hidden');
          ov.classList.toggle('hidden', !wasHidden);
          if (wasHidden) resetOverlayTimer();
        }, 240);
      }
    });
  }

  // --- Quality Popup & Stream Health Probe ---
  function renderQualityPopup() {
    if (!activeChannel) return;
    const list = $('qualityOptionsList');
    let html = '';
    activeChannel.sources.forEach((s, idx) => {
      const isAct = idx === activeSourceIndex;
      const dead = isUrlDead(s.url);
      const pingText = s.latencyMs > 0 ? `🟢 ${s.latencyMs}ms` : (dead ? '🔴 Bozuk' : '');
      html += `
        <div class="qp-item ${isAct ? 'active' : ''}" data-qidx="${idx}">
          <div class="qp-item-meta">
            <span class="qp-item-q">${esc(s.quality)} ${isAct ? '✓' : ''}</span>
            <span class="qp-item-raw">${esc(s.rawName)}</span>
          </div>
          <span class="qp-health">${pingText}</span>
        </div>
      `;
    });
    list.innerHTML = html;

    list.querySelectorAll('.qp-item').forEach(row => {
      row.addEventListener('click', () => {
        const idx = parseInt(row.getAttribute('data-qidx'), 10);
        $('qualityPopup').style.display = 'none';
        if (idx !== activeSourceIndex) {
          openPlayer(activeChannel, idx);
        }
      });
    });
  }

  function probeActiveChannelSources() {
    if (!activeChannel || !window.Android || !window.Android.probeStream) {
      showToast('Bağlantı testi yapılıyor...');
      return;
    }
    showToast('Tüm kaynaklar test ediliyor...');
    setTimeout(() => {
      activeChannel.sources.forEach(s => {
        const ms = window.Android.probeStream(s.url);
        if (ms >= 0) {
          s.latencyMs = ms;
          delete deadUrls[s.url];
        } else {
          s.latencyMs = -1;
          markUrlDead(s.url);
        }
      });
      renderQualityPopup();
      renderPortraitDetails(activeChannel);
      showToast('✓ Kaynak testi tamamlandı!');
    }, 50);
  }

  // --- Portrait Details & Up Next List ---
  function renderPortraitDetails(channel) {
    const sRow = $('pdSourcesRow');
    if (sRow) {
      let sh = '';
      channel.sources.forEach((s, idx) => {
        const dead = isUrlDead(s.url);
        sh += `<button class="pd-source-chip ${idx === activeSourceIndex ? 'active' : ''} ${dead ? 'dead' : ''}" data-sidx="${idx}">${esc(s.quality)}${s.latencyMs > 0 ? ' · ' + s.latencyMs + 'ms' : ''}</button>`;
      });
      sRow.innerHTML = sh;
      sRow.querySelectorAll('.pd-source-chip').forEach(b => {
        b.addEventListener('click', () => {
          const idx = parseInt(b.getAttribute('data-sidx'), 10);
          openPlayer(channel, idx);
        });
      });
    }
    renderPortraitUpNext('');
  }

  function renderPortraitUpNext(filterQ) {
    const container = $('pdChannelList');
    if (!container || !activeChannel) return;
    const baseList = filteredItems.length ? filteredItems : groupedItems;
    const q = (filterQ || '').toLowerCase().trim();
    const matches = baseList.filter(c => !q || c.name.toLowerCase().includes(q)).slice(0, 60);

    let html = '';
    for (const c of matches) {
      const isAct = c.id === activeChannel.id || c.name === activeChannel.name;
      html += `
        <div class="upnext-row ${isAct ? 'active' : ''}" data-cid="${esc(c.id)}">
          <div class="upnext-logo">
            ${c.logo ? `<img src="${esc(c.logo)}" loading="lazy" onerror="this.style.display='none'">` : '📺'}
          </div>
          <div class="ch-info">
            <div class="ch-title">${esc(c.name)}</div>
            <div class="ch-badges">
              <span class="q-pill">${esc(c.sources[0]?.quality || 'HD')}</span>
              <span style="font-size:11px;color:var(--text-dim);">${esc(c.category)}</span>
            </div>
          </div>
        </div>
      `;
    }
    container.innerHTML = html;

    container.querySelectorAll('.upnext-row').forEach(r => {
      r.addEventListener('click', () => {
        const cid = r.getAttribute('data-cid');
        const target = matches.find(x => x.id === cid);
        if (target) openPlayer(target);
      });
    });
  }

  // --- Recording ---
  function toggleRecording() {
    vibrate(25);
    if (!activeChannel) return;

    if (isRecording) {
      isRecording = false;
      if (recTimer) { clearInterval(recTimer); recTimer = null; }
      $('playerRecPill').style.display = 'none';
      $('recHeaderDot').style.display = 'none';
      $('btnPlayerRecord').classList.remove('recording');
      $('pRecordText').textContent = 'REC';
      if ($('btnPortraitRecord')) {
        $('btnPortraitRecord').classList.remove('active');
        $('btnPortraitRecord').textContent = '🔴 Yayını Kaydet';
      }
      if (window.Android && window.Android.stopRecording) {
        window.Android.stopRecording();
      }
    } else {
      const src = activeChannel.sources[activeSourceIndex] || activeChannel.sources[0];
      if (!src || !src.url) return;
      if (window.Android && window.Android.startRecording) {
        const ok = window.Android.startRecording(src.url, activeChannel.name);
        if (ok) {
          isRecording = true;
          recStartTime = Date.now();
          $('playerRecPill').style.display = 'flex';
          $('recHeaderDot').style.display = 'block';
          $('btnPlayerRecord').classList.add('recording');
          $('pRecordText').textContent = 'DURDUR';
          if ($('btnPortraitRecord')) {
            $('btnPortraitRecord').classList.add('active');
            $('btnPortraitRecord').textContent = '⏹ Kaydı Durdur';
          }
          recTimer = setInterval(() => {
            $('playerRecTimer').textContent = formatDuration((Date.now() - recStartTime) / 1000);
          }, 1000);
        }
      } else {
        showToast('Kayıt özelliği Android cihazda çalışır.');
      }
    }
  }

  // --- Stats HUD ---
  function startStatsLoop() {
    stopStatsLoop();
    statsTimer = setInterval(() => {
      const v = $('videoEl');
      if (!v) return;
      if ($('statRes') && v.videoWidth) $('statRes').textContent = `${v.videoWidth}x${v.videoHeight}`;
      if ($('statBuf') && v.buffered && v.buffered.length) {
        const b = Math.max(0, v.buffered.end(v.buffered.length - 1) - v.currentTime);
        $('statBuf').textContent = `Buffer: ${b.toFixed(1)}s`;
      }
      if (hlsInstance && hlsInstance.levels && hlsInstance.currentLevel >= 0) {
        const lv = hlsInstance.levels[hlsInstance.currentLevel];
        if (lv && lv.bitrate && $('statBitrate')) {
          $('statBitrate').textContent = (lv.bitrate / 1000000).toFixed(2) + ' Mbps';
        }
      }
    }, 1000);
  }

  function stopStatsLoop() {
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  }

  // --- Series Detail Modal ---
  async function openSeriesModal(seriesItem) {
    $('modalSeries').style.display = 'flex';
    $('seriesTitle').textContent = seriesItem.name;
    $('seriesPoster').src = seriesItem.logo || '';
    $('seriesRating').textContent = seriesItem.rating ? `★ ${seriesItem.rating}` : 'Dizi';
    $('seriesPlot').textContent = seriesItem.plot || 'Bölümler yükleniyor...';
    $('seriesSeasons').innerHTML = '';
    $('seriesEpisodes').innerHTML = '<div class="ring-spinner"></div>';

    try {
      const api = `${seriesItem.host}/player_api.php?username=${encodeURIComponent(seriesItem.user)}&password=${encodeURIComponent(seriesItem.pass)}&action=get_series_info&series_id=${seriesItem.series_id}`;
      const info = await httpGetJson(api);
      if (info && info.info && info.info.plot) $('seriesPlot').textContent = info.info.plot;

      const epsObj = info.episodes || {};
      const seasons = Object.keys(epsObj).sort((a, b) => Number(a) - Number(b));
      if (!seasons.length) {
        $('seriesEpisodes').innerHTML = '<p class="sheet-hint">Bölüm bulunamadı.</p>';
        return;
      }

      const renderSeason = (sNum) => {
        $('seriesSeasons').querySelectorAll('.cat-chip').forEach(b => b.classList.toggle('active', b.dataset.s === sNum));
        const eps = epsObj[sNum] || [];
        $('seriesEpisodes').innerHTML = eps.map(ep => {
          const ext = ep.container_extension || 'mp4';
          const url = `${seriesItem.host}/series/${seriesItem.user}/${seriesItem.pass}/${ep.id}.${ext}`;
          return `
            <div class="mgr-row episode-row" data-url="${esc(url)}" data-title="${esc(seriesItem.name + ' - ' + (ep.title || 'Bölüm ' + ep.episode_num))}">
              <div class="mgr-row-info">
                <div class="mgr-row-title">${ep.episode_num}. ${esc(ep.title || 'Bölüm ' + ep.episode_num)}</div>
                <div class="mgr-row-sub">${esc(ext.toUpperCase())}</div>
              </div>
              <button class="btn-mini">▶ İzle</button>
            </div>
          `;
        }).join('');

        $('seriesEpisodes').querySelectorAll('.episode-row').forEach(row => {
          row.addEventListener('click', () => {
            $('modalSeries').style.display = 'none';
            openPlayer({
              id: 'ep_' + Date.now(),
              name: row.dataset.title,
              category: 'Dizi',
              logo: seriesItem.logo,
              type: 'series',
              sources: [{ quality: 'VOD', url: row.dataset.url, rawName: row.dataset.title }]
            }, 0);
          });
        });
      };

      $('seriesSeasons').innerHTML = seasons.map((s, idx) => `<button class="cat-chip ${idx === 0 ? 'active' : ''}" data-s="${s}">${s}. Sezon</button>`).join('');
      $('seriesSeasons').querySelectorAll('.cat-chip').forEach(b => b.addEventListener('click', () => renderSeason(b.dataset.s)));
      renderSeason(seasons[0]);
    } catch (e) {
      $('seriesEpisodes').innerHTML = '<p class="sheet-hint">Bölüm bilgisi alınamadı.</p>';
    }
  }

  // --- Playlists Manager (Reorder, Enable/Disable Merge, Delete) ---
  function renderPlaylistsManager() {
    const box = $('savedPlaylistsContainer');
    const mergeBtn = $('btnMergeSelectedPlaylists');
    if (!box) return;

    if (mergeBtn) mergeBtn.style.display = savedPlaylists.length > 1 ? 'block' : 'none';

    if (!savedPlaylists.length) {
      box.innerHTML = '<p class="sheet-hint" style="text-align:center;">Henüz kayıtlı oynatma listesi yok.</p>';
      return;
    }

    box.innerHTML = savedPlaylists.map((pl, idx) => {
      const isAct = pl.id === activePlaylistId;
      return `
        <div class="mgr-row">
          <input type="checkbox" class="switch pl-merge-chk" data-idx="${idx}" ${pl.enabledInMerge !== false ? 'checked' : ''} title="Birleştirmeye Dahil Et" style="margin-right:8px;">
          <div class="mgr-row-info">
            <div class="mgr-row-title">${esc(pl.name)} ${isAct ? '<span style="color:var(--green);font-size:11px;">(Aktif)</span>' : ''}</div>
            <div class="mgr-row-sub">${pl.type.toUpperCase()} · ${pl.count || 0} içerik</div>
          </div>
          <div class="mgr-row-actions">
            <button class="order-btn pl-up" data-idx="${idx}" title="Yukarı Taşı">▲</button>
            <button class="order-btn pl-down" data-idx="${idx}" title="Aşağı Taşı">▼</button>
            <button class="btn-mini pl-load" data-idx="${idx}">Aç</button>
            <button class="btn-mini pl-del" data-idx="${idx}" style="color:#f87171;">Sil</button>
          </div>
        </div>
      `;
    }).join('');

    box.querySelectorAll('.pl-merge-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const idx = parseInt(chk.dataset.idx, 10);
        savedPlaylists[idx].enabledInMerge = chk.checked;
        savePlaylistsStorage();
      });
    });

    box.querySelectorAll('.pl-up').forEach(b => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.idx, 10);
      if (idx > 0) {
        [savedPlaylists[idx - 1], savedPlaylists[idx]] = [savedPlaylists[idx], savedPlaylists[idx - 1]];
        savePlaylistsStorage();
        renderPlaylistsManager();
      }
    }));

    box.querySelectorAll('.pl-down').forEach(b => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.idx, 10);
      if (idx < savedPlaylists.length - 1) {
        [savedPlaylists[idx + 1], savedPlaylists[idx]] = [savedPlaylists[idx], savedPlaylists[idx + 1]];
        savePlaylistsStorage();
        renderPlaylistsManager();
      }
    }));

    box.querySelectorAll('.pl-load').forEach(b => b.addEventListener('click', () => {
      const pl = savedPlaylists[parseInt(b.dataset.idx, 10)];
      $('modalPlaylists').style.display = 'none';
      activePlaylistId = pl.id;
      savePlaylistsStorage();
      if (pl.type === 'xtream') loadXtreamPlaylist(pl.host, pl.user, pl.pass, pl.name, false);
      else loadM3uPlaylist(pl.url, pl.name, false);
    }));

    box.querySelectorAll('.pl-del').forEach(b => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.idx, 10);
      savedPlaylists.splice(idx, 1);
      savePlaylistsStorage();
      renderPlaylistsManager();
    }));
  }

  // --- Group Manager (Sort, Pin, Reorder, Bulk Filter, Hide/Show) ---
  function renderGroupManager() {
    const listBox = $('groupManagerList');
    if (!listBox) return;
    const q = ($('grpSearchInput').value || '').toLowerCase().trim();
    const stats = getCategoryStats().filter(c => !q || c.name.toLowerCase().includes(q));

    listBox.innerHTML = stats.map((g, idx) => `
      <div class="mgr-row">
        <div class="mgr-row-info">
          <div class="mgr-row-title">${esc(g.name)}</div>
          <div class="mgr-row-sub">${g.count} kanal</div>
        </div>
        <div class="mgr-row-actions">
          <button class="order-btn grp-pin ${g.pinned ? 'pinned' : ''}" data-name="${esc(g.name)}" title="Başa Sabitle">📌</button>
          <button class="order-btn grp-up" data-name="${esc(g.name)}" title="Yukarı">▲</button>
          <button class="order-btn grp-down" data-name="${esc(g.name)}" title="Aşağı">▼</button>
          <input type="checkbox" class="switch grp-vis" data-name="${esc(g.name)}" ${!g.hidden ? 'checked' : ''}>
        </div>
      </div>
    `).join('');

    listBox.querySelectorAll('.grp-pin').forEach(b => b.addEventListener('click', () => {
      const name = b.dataset.name;
      if (pinnedGroups.has(name)) pinnedGroups.delete(name);
      else pinnedGroups.add(name);
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
    }));

    listBox.querySelectorAll('.grp-up').forEach(b => b.addEventListener('click', () => moveGroupOrder(b.dataset.name, -1)));
    listBox.querySelectorAll('.grp-down').forEach(b => b.addEventListener('click', () => moveGroupOrder(b.dataset.name, 1)));

    listBox.querySelectorAll('.grp-vis').forEach(cb => cb.addEventListener('change', () => {
      const name = cb.dataset.name;
      if (cb.checked) hiddenGroups.delete(name);
      else hiddenGroups.add(name);
      saveGroupPrefs();
      renderCategoryChips();
      applyFiltersAndRender();
    }));
  }

  function moveGroupOrder(name, dir) {
    // Ensure customGroupOrder contains all current group names
    const stats = getCategoryStats();
    customGroupOrder = stats.map(s => s.name);
    const idx = customGroupOrder.indexOf(name);
    if (idx === -1) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= customGroupOrder.length) return;
    [customGroupOrder[idx], customGroupOrder[nextIdx]] = [customGroupOrder[nextIdx], customGroupOrder[idx]];
    groupSortMode = 'custom';
    saveGroupPrefs();
    renderGroupManager();
    renderCategoryChips();
  }

  function saveGroupPrefs() {
    try {
      localStorage.setItem('opus_hidden_groups', JSON.stringify(Array.from(hiddenGroups)));
      localStorage.setItem('opus_pinned_groups', JSON.stringify(Array.from(pinnedGroups)));
      localStorage.setItem('opus_group_order', JSON.stringify(customGroupOrder));
      localStorage.setItem('opus_group_sort', groupSortMode);
    } catch (e) {}
  }

  // --- Recordings Manager ---
  function renderRecordingsModal() {
    const box = $('recordingsList');
    if (!box) return;
    let list = [];
    if (window.Android && window.Android.getRecordingsJson) {
      try { list = JSON.parse(window.Android.getRecordingsJson()); } catch (e) {}
    }
    if (!list.length) {
      box.innerHTML = '<p class="sheet-hint" style="text-align:center;padding:24px;">Henüz kaydedilmiş yayın bulunmuyor.</p>';
      return;
    }
    list.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
    box.innerHTML = list.map(r => `
      <div class="mgr-row">
        <div class="mgr-row-info">
          <div class="mgr-row-title">${esc(r.name)}</div>
          <div class="mgr-row-sub">${(r.sizeBytes / (1024 * 1024)).toFixed(1)} MB</div>
        </div>
        <div class="mgr-row-actions">
          <button class="btn-mini rec-play" data-path="${esc(r.path)}" data-name="${esc(r.name)}">▶ İzle</button>
          <button class="btn-mini rec-del" data-path="${esc(r.path)}" style="color:#f87171;">Sil</button>
        </div>
      </div>
    `).join('');

    box.querySelectorAll('.rec-play').forEach(b => b.addEventListener('click', () => {
      $('modalRecordings').style.display = 'none';
      openPlayer({
        id: 'rec_' + Date.now(),
        name: b.dataset.name,
        category: 'Kayıtlarım',
        type: 'movies',
        sources: [{ quality: 'KAYIT', url: 'file://' + b.dataset.path, rawName: b.dataset.name }]
      }, 0);
    }));

    box.querySelectorAll('.rec-del').forEach(b => b.addEventListener('click', () => {
      if (window.Android && window.Android.deleteRecording) window.Android.deleteRecording(b.dataset.path);
      renderRecordingsModal();
    }));
  }

  // --- Clipboard Auto-Detect ---
  window.checkClipboardForIPTV = function () {
    if (!settings.clipboardDetect) return;
    try {
      const txt = (window.Android && window.Android.getClipboardText) ? window.Android.getClipboardText().trim() : '';
      if (!txt || txt === lastDetectedClipboard) return;
      const isValid = (txt.startsWith('http://') || txt.startsWith('https://')) &&
        (txt.includes('.m3u') || txt.includes('/get.php?') || txt.includes('player_api.php') || (txt.includes('username=') && txt.includes('password=')));
      if (!isValid) return;

      if (localStorage.getItem('opus_clip_dismissed') === txt) return;
      lastDetectedClipboard = txt;
      $('clipboardPreview').textContent = txt;
      $('clipboardBanner').style.display = 'flex';
    } catch (e) {}
  };

  // --- PiP Callback from Android ---
  window.onPipChanged = function (isInPip) {
    document.body.classList.toggle('pip-mode', isInPip);
    if (isInPip) {
      $('playerOverlay').classList.add('hidden');
      $('qualityPopup').style.display = 'none';
      $('landscapeDrawer').style.display = 'none';
    }
  };

  // --- Android Back Button Handler ---
  window.onBackRequested = function () {
    const sheets = document.querySelectorAll('.sheet-overlay');
    for (const s of sheets) {
      if (s.style.display === 'flex') {
        s.style.display = 'none';
        return 'handled';
      }
    }
    if ($('landscapeDrawer').style.display === 'flex') {
      $('landscapeDrawer').style.display = 'none';
      return 'handled';
    }
    if ($('playerScreen').style.display === 'flex') {
      if (isLandscapeFullscreen) {
        setFullscreenMode(false);
        return 'handled';
      }
      closePlayer();
      return 'handled';
    }
    return 'back';
  };

  // --- Init Event Listeners ---
  function bindEvents() {
    // Search Bar
    $('btnToggleSearch').addEventListener('click', () => {
      const row = $('searchBarRow');
      const show = row.style.display === 'none';
      row.style.display = show ? 'flex' : 'none';
      if (show) $('searchInput').focus();
    });
    $('btnCloseSearch').addEventListener('click', () => {
      $('searchBarRow').style.display = 'none';
      $('searchInput').value = '';
      searchQuery = '';
      applyFiltersAndRender();
    });
    $('searchInput').addEventListener('input', () => {
      searchQuery = $('searchInput').value;
      $('btnClearSearch').style.display = searchQuery ? 'block' : 'none';
      applyFiltersAndRender();
    });
    $('btnClearSearch').addEventListener('click', () => {
      $('searchInput').value = '';
      searchQuery = '';
      $('btnClearSearch').style.display = 'none';
      applyFiltersAndRender();
    });

    // Bottom Navigation
    document.querySelectorAll('.bnav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        vibrate(10);
        switchTab(btn.dataset.tab);
      });
    });

    // View & Refresh
    $('btnToggleView').addEventListener('click', () => {
      viewMode = viewMode === 'grid' ? 'list' : 'grid';
      localStorage.setItem('opus_view_mode', viewMode);
      renderGrid();
      showToast(viewMode === 'list' ? 'Liste Görünümü' : 'Kart Görünümü');
    });
    $('btnRefreshFeed').addEventListener('click', () => {
      if (activePlaylistId && activePlaylistId !== 'MERGED') {
        const pl = savedPlaylists.find(p => p.id === activePlaylistId);
        if (pl) {
          if (pl.type === 'xtream') loadXtreamPlaylist(pl.host, pl.user, pl.pass, pl.name, false);
          else loadM3uPlaylist(pl.url, pl.name, false);
          return;
        }
      }
      switchTab(currentTab);
    });

    // Clipboard Banner
    $('btnAcceptClipboard').addEventListener('click', () => {
      $('clipboardBanner').style.display = 'none';
      const txt = lastDetectedClipboard;
      if (!txt) return;
      let hostLabel = 'IPTV';
      try { hostLabel = new URL(txt).hostname; } catch (e) {}
      if (txt.includes('username=') && txt.includes('password=')) {
        const u = (txt.match(/username=([^&]+)/) || [])[1] || '';
        const p = (txt.match(/password=([^&]+)/) || [])[1] || '';
        const h = (txt.match(/(https?:\/\/[^\/]+)/) || [])[1] || '';
        loadXtreamPlaylist(h, decodeURIComponent(u), decodeURIComponent(p), hostLabel);
      } else {
        loadM3uPlaylist(txt, hostLabel);
      }
    });
    $('btnDismissClipboard').addEventListener('click', () => {
      $('clipboardBanner').style.display = 'none';
      if (lastDetectedClipboard) localStorage.setItem('opus_clip_dismissed', lastDetectedClipboard);
    });

    // Empty State Buttons
    $('btnEmptyAddPlaylist').addEventListener('click', () => { $('btnActivePlaylist').click(); });
    $('btnEmptyLoadDemo').addEventListener('click', () => {
      liveRaw = DEMO_LIVE;
      updateNavCounts();
      switchTab('live');
    });

    // Modals Open & Close
    document.querySelectorAll('.sheet-close').forEach(btn => {
      btn.addEventListener('click', () => { $(btn.dataset.close).style.display = 'none'; });
    });
    document.querySelectorAll('.sheet-overlay').forEach(ov => {
      ov.addEventListener('click', (e) => { if (e.target === ov) ov.style.display = 'none'; });
    });

    // Playlists Modal
    $('btnActivePlaylist').addEventListener('click', () => {
      $('modalPlaylists').style.display = 'flex';
      renderPlaylistsManager();
    });
    $('btnMergeSelectedPlaylists').addEventListener('click', () => {
      $('modalPlaylists').style.display = 'none';
      mergeSelectedPlaylists();
    });
    document.querySelectorAll('.s-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.s-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.p-tab-pane').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        $(tab.dataset.ptab).classList.add('active');
      });
    });
    $('btnSaveXtream').addEventListener('click', () => {
      const h = $('inXtreamHost').value, u = $('inXtreamUser').value, p = $('inXtreamPass').value, n = $('inXtreamName').value;
      if (!h || !u || !p) { showToast('Tüm Xtream alanlarını doldurun.'); return; }
      $('modalPlaylists').style.display = 'none';
      loadXtreamPlaylist(h, u, p, n);
    });
    $('btnSaveM3u').addEventListener('click', () => {
      const u = $('inM3uUrl').value, n = $('inM3uName').value;
      if (!u) { showToast('M3U bağlantısını girin.'); return; }
      $('modalPlaylists').style.display = 'none';
      loadM3uPlaylist(u, n);
    });
    const pasteHelper = () => {
      const txt = (window.Android && window.Android.getClipboardText) ? window.Android.getClipboardText().trim() : '';
      if (!txt) { showToast('Panoda metin yok.'); return; }
      if (txt.includes('username=') && txt.includes('password=')) {
        $('inXtreamUser').value = decodeURIComponent((txt.match(/username=([^&]+)/) || [])[1] || '');
        $('inXtreamPass').value = decodeURIComponent((txt.match(/password=([^&]+)/) || [])[1] || '');
        $('inXtreamHost').value = (txt.match(/(https?:\/\/[^\/]+)/) || [])[1] || '';
      } else {
        $('inM3uUrl').value = txt;
      }
      showToast('Panodan yapıştırıldı!');
    };
    $('btnPasteXtream').addEventListener('click', pasteHelper);
    $('btnPasteM3u').addEventListener('click', pasteHelper);

    // Sort & Filter Modal
    $('btnSortFilter').addEventListener('click', () => {
      updateDeadCountUI();
      $('modalSortFilter').style.display = 'flex';
    });
    $('sortOptions').querySelectorAll('.sf-chip').forEach(c => c.addEventListener('click', () => {
      $('sortOptions').querySelectorAll('.sf-chip').forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      channelSortMode = c.dataset.sort;
      localStorage.setItem('opus_ch_sort', channelSortMode);
      applyFiltersAndRender();
    }));
    $('qualityFilterOptions').querySelectorAll('.sf-chip').forEach(c => c.addEventListener('click', () => {
      $('qualityFilterOptions').querySelectorAll('.sf-chip').forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      qualityFilter = c.dataset.qf;
      applyFiltersAndRender();
    }));
    $('chkHideDead').addEventListener('change', () => {
      hideDeadChannels = $('chkHideDead').checked;
      applyFiltersAndRender();
    });
    $('chkGrouping').addEventListener('change', () => {
      groupingEnabled = $('chkGrouping').checked;
      localStorage.setItem('opus_grouping', groupingEnabled);
      groupedItems = buildGroupedItems(currentTab);
      renderCategoryChips();
      applyFiltersAndRender();
    });
    $('btnClearDeadCache').addEventListener('click', () => {
      deadUrls = {};
      localStorage.removeItem('opus_dead_urls');
      updateDeadCountUI();
      groupedItems = buildGroupedItems(currentTab);
      applyFiltersAndRender();
      showToast('Bozuk link önbelleği sıfırlandı.');
    });

    // Group Manager Modal
    $('btnGroupManager').addEventListener('click', () => {
      $('modalGroupManager').style.display = 'flex';
      renderGroupManager();
    });
    $('grpSearchInput').addEventListener('input', renderGroupManager);
    $('groupSortOptions').querySelectorAll('.sf-chip').forEach(c => c.addEventListener('click', () => {
      $('groupSortOptions').querySelectorAll('.sf-chip').forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      groupSortMode = c.dataset.gsort;
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
    }));
    $('btnGrpShowAll').addEventListener('click', () => {
      hiddenGroups.clear();
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
      applyFiltersAndRender();
    });
    $('btnGrpOnlyTR').addEventListener('click', () => {
      getCategoryStats().forEach(g => {
        if (g.name.toUpperCase().includes('TR') || g.name.toUpperCase().includes('TURK')) hiddenGroups.delete(g.name);
        else hiddenGroups.add(g.name);
      });
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
      applyFiltersAndRender();
    });
    $('btnGrpHideAdult').addEventListener('click', () => {
      getCategoryStats().forEach(g => {
        const up = g.name.toUpperCase();
        if (up.includes('18+') || up.includes('+18') || up.includes('ADULT') || up.includes('XXX')) hiddenGroups.add(g.name);
      });
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
      applyFiltersAndRender();
    });
    $('btnGrpResetOrder').addEventListener('click', () => {
      customGroupOrder = [];
      pinnedGroups.clear();
      groupSortMode = 'custom';
      saveGroupPrefs();
      renderGroupManager();
      renderCategoryChips();
    });

    // Recordings & Settings Modals
    $('btnOpenRecordings').addEventListener('click', () => {
      $('modalRecordings').style.display = 'flex';
      renderRecordingsModal();
    });
    $('btnOpenSettings').addEventListener('click', () => {
      $('modalSettings').style.display = 'flex';
    });
    $('setAutoFailover').addEventListener('change', () => { settings.autoFailover = $('setAutoFailover').checked; saveSettings(); });
    $('setAutoPip').addEventListener('change', () => { settings.autoPip = $('setAutoPip').checked; saveSettings(); });
    $('setClipboardDetect').addEventListener('change', () => { settings.clipboardDetect = $('setClipboardDetect').checked; saveSettings(); });
    $('setBufferSec').addEventListener('change', () => { settings.bufferSec = parseInt($('setBufferSec').value, 10); saveSettings(); });

    // Player Controls
    $('btnPlayerBack').addEventListener('click', () => {
      if (isLandscapeFullscreen) setFullscreenMode(false);
      else closePlayer();
    });
    $('btnPlayPause').addEventListener('click', togglePlayPause);
    $('btnSeekBack').addEventListener('click', () => seekRelative(-10));
    $('btnSeekForward').addEventListener('click', () => seekRelative(10));
    $('btnPrevItem').addEventListener('click', () => playAdjacentChannel(-1));
    $('btnNextItem').addEventListener('click', () => playAdjacentChannel(1));

    $('pSeekBar').addEventListener('input', () => {
      const v = $('videoEl');
      if (!v || !activeChannel) return;
      if (activeChannel.type === 'live') {
        if (v.seekable && v.seekable.length) {
          const s = v.seekable.start(0), e = v.seekable.end(0);
          if (e - s > 3) v.currentTime = s + ($('pSeekBar').value / 100) * (e - s);
        }
      } else if (v.duration) {
        v.currentTime = ($('pSeekBar').value / 100) * v.duration;
      }
      resetOverlayTimer();
    });

    $('btnLiveResync').addEventListener('click', () => {
      if (activeChannel) openPlayer(activeChannel, activeSourceIndex);
    });

    $('btnMuteToggle').addEventListener('click', () => {
      const v = $('videoEl');
      v.muted = !v.muted;
      $('iconSoundOn').style.display = v.muted ? 'none' : 'block';
      $('iconSoundOff').style.display = v.muted ? 'block' : 'none';
    });

    $('btnToggleStats').addEventListener('click', () => {
      const hud = $('playerStatsHud');
      hud.style.display = hud.style.display === 'none' ? 'block' : 'none';
    });

    $('btnAspectRatio').addEventListener('click', () => {
      aspectIdx = (aspectIdx + 1) % ASPECT_MODES.length;
      $('videoEl').style.objectFit = ASPECT_MODES[aspectIdx];
      $('btnAspectRatio').textContent = ASPECT_LABELS[aspectIdx];
    });

    $('btnFullscreenToggle').addEventListener('click', () => setFullscreenMode(!isLandscapeFullscreen));
    if ($('btnPortraitFullscreen')) $('btnPortraitFullscreen').addEventListener('click', () => setFullscreenMode(!isLandscapeFullscreen));

    $('btnPlayerPip').addEventListener('click', () => {
      if (window.Android && window.Android.triggerPiP) window.Android.triggerPiP();
    });
    if ($('btnPortraitPip')) $('btnPortraitPip').addEventListener('click', () => {
      if (window.Android && window.Android.triggerPiP) window.Android.triggerPiP();
    });

    $('btnPlayerRecord').addEventListener('click', toggleRecording);
    if ($('btnPortraitRecord')) $('btnPortraitRecord').addEventListener('click', toggleRecording);

    if ($('btnPortraitFav')) $('btnPortraitFav').addEventListener('click', () => {
      if (!activeChannel) return;
      toggleFav(activeChannel);
      const f = isItemFav(activeChannel);
      $('btnPortraitFav').textContent = f ? '♥' : '♡';
      $('btnPortraitFav').classList.toggle('faved', f);
      updateNavCounts();
    });

    $('btnPlayerLock').addEventListener('click', () => {
      isPlayerLocked = true;
      $('playerOverlay').classList.add('hidden');
      $('btnUnlockControls').style.display = 'block';
      setTimeout(() => { if (isPlayerLocked) $('btnUnlockControls').style.display = 'none'; }, 2000);
    });
    $('btnUnlockControls').addEventListener('click', () => {
      isPlayerLocked = false;
      $('btnUnlockControls').style.display = 'none';
      $('playerOverlay').classList.remove('hidden');
      resetOverlayTimer();
    });

    $('btnPlayerQuality').addEventListener('click', () => {
      const qp = $('qualityPopup');
      const open = qp.style.display !== 'flex';
      if (open) renderQualityPopup();
      qp.style.display = open ? 'flex' : 'none';
    });
    $('btnProbeSources').addEventListener('click', probeActiveChannelSources);

    // Portrait UpNext Search & Landscape Drawer
    if ($('pdListSearch')) $('pdListSearch').addEventListener('input', (e) => renderPortraitUpNext(e.target.value));
    $('btnLandscapeDrawer').addEventListener('click', () => {
      $('landscapeDrawer').style.display = 'flex';
      renderLandscapeDrawer('');
    });
    $('btnCloseLandscapeDrawer').addEventListener('click', () => { $('landscapeDrawer').style.display = 'none'; });
    $('ldSearchInput').addEventListener('input', (e) => renderLandscapeDrawer(e.target.value));

    // Infinite scroll
    window.addEventListener('scroll', () => {
      if (renderLimit >= filteredItems.length) return;
      if ((window.innerHeight + window.scrollY) >= (document.body.offsetHeight - 400)) {
        renderLimit += RENDER_CHUNK;
        renderGrid();
      }
    }, { passive: true });
  }

  function renderLandscapeDrawer(q) {
    const list = $('ldList');
    if (!list) return;
    const base = filteredItems.length ? filteredItems : groupedItems;
    const ql = (q || '').toLowerCase().trim();
    const slice = base.filter(c => !ql || c.name.toLowerCase().includes(ql)).slice(0, 80);
    list.innerHTML = slice.map(c => `
      <div class="upnext-row ${activeChannel && activeChannel.id === c.id ? 'active' : ''}" data-cid="${esc(c.id)}">
        <div class="ch-info">
          <div class="ch-title">${esc(c.name)}</div>
          <div class="mgr-row-sub">${esc(c.sources[0]?.quality || 'HD')} · ${esc(c.category)}</div>
        </div>
      </div>
    `).join('');
    list.querySelectorAll('.upnext-row').forEach(r => r.addEventListener('click', () => {
      const target = slice.find(x => x.id === r.dataset.cid);
      if (target) { $('landscapeDrawer').style.display = 'none'; openPlayer(target); }
    }));
  }

  function saveSettings() {
    try { localStorage.setItem('opus_settings', JSON.stringify(settings)); } catch (e) {}
  }

  // --- Bootstrap ---
  async function init() {
    try {
      savedPlaylists = JSON.parse(localStorage.getItem('opus_playlists') || '[]');
      activePlaylistId = localStorage.getItem('opus_active_pl') || '';
      favorites = new Set(JSON.parse(localStorage.getItem('opus_favs') || '[]'));
      hiddenGroups = new Set(JSON.parse(localStorage.getItem('opus_hidden_groups') || '[]'));
      pinnedGroups = new Set(JSON.parse(localStorage.getItem('opus_pinned_groups') || '[]'));
      customGroupOrder = JSON.parse(localStorage.getItem('opus_group_order') || '[]');
      groupSortMode = localStorage.getItem('opus_group_sort') || 'custom';
      channelSortMode = localStorage.getItem('opus_ch_sort') || 'default';
      groupingEnabled = localStorage.getItem('opus_grouping') !== 'false';
      viewMode = localStorage.getItem('opus_view_mode') || 'grid';
      deadUrls = JSON.parse(localStorage.getItem('opus_dead_urls') || '{}');
      const s = JSON.parse(localStorage.getItem('opus_settings') || 'null');
      if (s) settings = { ...settings, ...s };
    } catch (e) {}

    // Restore UI toggles
    if ($('chkGrouping')) $('chkGrouping').checked = groupingEnabled;
    if ($('setAutoFailover')) $('setAutoFailover').checked = settings.autoFailover;
    if ($('setAutoPip')) $('setAutoPip').checked = settings.autoPip;
    if ($('setClipboardDetect')) $('setClipboardDetect').checked = settings.clipboardDetect;
    if ($('setBufferSec')) $('setBufferSec').value = String(settings.bufferSec);

    bindEvents();
    initVideoTouchGestures();

    // Load cached DB streams or show clean empty state
    const [dbL, dbM, dbS] = await Promise.all([dbGet('live'), dbGet('movies'), dbGet('series')]);
    if (dbL && dbL.length > 0) {
      liveRaw = dbL;
      moviesRaw = dbM || [];
      seriesRaw = dbS || [];
      const curPl = savedPlaylists.find(p => p.id === activePlaylistId);
      if ($('activePlaylistLabel')) $('activePlaylistLabel').textContent = activePlaylistId === 'MERGED' ? 'Birleşik Liste' : (curPl ? curPl.name : 'Aktif Liste');
      updateNavCounts();
      switchTab('live');
    } else {
      if ($('activePlaylistLabel')) $('activePlaylistLabel').textContent = 'Liste Ekle';
      updateNavCounts();
      switchTab('live');
    }

    setTimeout(() => window.checkClipboardForIPTV(), 700);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
