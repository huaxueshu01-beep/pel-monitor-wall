/* PEL监控室 — 从零重写的纯静态直播墙 */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const LS = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };

  const PLATFORM_LABELS = { douyin: '抖音', douyu: '斗鱼', huya: '虎牙', kuaishou: '快手' };
  const PLATFORM_SHORT = { douyin: '抖', douyu: '斗', huya: '虎', kuaishou: '快' };
  // 平台 CSP frame-ancestors 白名单实测：仅斗鱼/虎牙允许第三方网页内嵌官方直播间
  const CAN_EMBED = { douyu: true, huya: true, douyin: false, kuaishou: false };
  const GAP = 10;
  const MIN_WIDTH = 260;
  const MAX_HISTORY = 40;

  const STORE = {
    theme: 'pel-wall-theme',
    rooms: 'pel-wall-rooms-v2',
    history: 'pel-wall-history-v2',
    settings: 'pel-wall-settings-v2',
  };

  const DOM = {
    grid: $('#grid'),
    empty: $('#emptyState'),
    workspace: $('#workspace'),
    roomCount: $('#roomCount'),
    backdrop: $('#panelBackdrop'),
    panel: $('#toolPanel'),
    panelTitle: $('#panelTitle'),
    panelClose: $('#panelClose'),
    historyPanel: $('#historyPanel'),
    mixerPanel: $('#mixerPanel'),
    layoutMenu: $('#layoutMenu'),
    roomInput: $('#roomInput'),
    addForm: $('#add-form'),
    clearInput: $('#clearInput'),
    clearHistory: $('#clearHistory'),
    historyList: $('#historyList'),
    masterRange: $('#master-range'),
    masterNumber: $('#master-number'),
    masterMute: $('#master-mute'),
    mixerList: $('#mixerList'),
    titlesToggle: $('#titlesToggle'),
    layoutCustomStatus: $('#layoutCustomStatus'),
    layoutOptions: $$('.layout-options button'),
    compactLayout: $('#compactLayout'),
    refreshAll: $('#refreshAll'),
    fullscreenAll: $('#fullscreenAll'),
    themeToggle: $('#themeToggle'),
    themeLabel: $('#themeLabel'),
    updateNotice: $('#updateNotice'),
    updateReload: $('#updateReload'),
    toast: $('#toast'),
  };

  const savedSettings = LS.get(STORE.settings, {});
  const state = {
    tiles: [],
    history: Array.isArray(LS.get(STORE.history, [])) ? LS.get(STORE.history, []) : [],
    columns: clamp(Number(savedSettings.columns) || 0, 0, 4),
    titlesVisible: savedSettings.titlesVisible !== false,
    masterVolume: clamp(Number(savedSettings.masterVolume ?? 100), 0, 100),
    masterMuted: Boolean(savedSettings.masterMuted),
    manualLayout: false,
    openPanel: null,
    toastTimer: 0,
  };

  /* ============ 工具 ============ */
  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toast(message) {
    DOM.toast.textContent = message;
    DOM.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => DOM.toast.classList.remove('show'), 2400);
  }
  function saveSettings() {
    LS.set(STORE.settings, {
      columns: state.columns,
      titlesVisible: state.titlesVisible,
      masterVolume: state.masterVolume,
      masterMuted: state.masterMuted,
    });
  }
  function persistRooms() {
    LS.set(STORE.rooms, state.tiles.map(t => ({
      key: t.key, platform: t.platform, room: t.room,
      name: t.name, x: t.x, y: t.y, width: t.width,
      volume: t.volume, muted: t.muted,
    })));
  }
  function persistHistory() {
    LS.set(STORE.history, state.history.slice(0, MAX_HISTORY));
  }

  /* ============ 主题 ============ */
  function applyTheme(theme) {
    const isLight = theme === 'light';
    document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isLight ? '#eef2f5' : '#12171b');
    DOM.themeLabel.textContent = isLight ? '深色' : '浅色';
    DOM.themeToggle.title = isLight ? '切换到深色主题' : '切换到浅色主题';
    DOM.themeToggle.setAttribute('aria-label', DOM.themeToggle.title);
    try { localStorage.setItem(STORE.theme, isLight ? 'light' : 'dark'); } catch {}
  }
  DOM.themeToggle.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });
  applyTheme(document.documentElement.dataset.theme || 'dark');

  /* ============ 链接与房间号解析 ============ */
  function parseRoomInput(raw) {
    let text = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!text) return null;

    // 提取分享文案中的链接
    const urlMatch = text.match(/https?:\/\/[^\s，,。；;\]）)】]+/i);
    let explicitName = '';
    const nameMatch = text.match(/【([^】]{1,40})】|“([^”]{1,40})”|「([^」]{1,40})」/);
    if (nameMatch) explicitName = nameMatch[1] || nameMatch[2] || nameMatch[3] || '';

    // 短链（抖音 / 快手）
    const shortMatch = text.match(/https?:\/\/(v\.douyin\.com|v\.kuaishou\.com)\/([A-Za-z0-9_-]{1,80})/i);
    if (shortMatch) {
      const platform = shortMatch[1].toLowerCase().includes('kuaishou') ? 'kuaishou' : 'douyin';
      const code = shortMatch[2];
      return {
        key: `short:${platform}:${code}`,
        platform, room: code,
        name: explicitName || (platform === 'douyin' ? '抖音分享直播' : '快手分享直播'),
        officialUrl: `https://${shortMatch[1].toLowerCase()}/${code}/`,
        shortUrl: `https://${shortMatch[1].toLowerCase()}/${code}/`,
      };
    }

    // platform:room
    const prefixed = text.match(/^(douyin|douyu|huya|kuaishou)[:：]([A-Za-z0-9_-]{1,80})$/i);
    if (prefixed) {
      const platform = prefixed[1].toLowerCase();
      const room = prefixed[2];
      if (platform === 'douyin' && !/^\d{4,20}$/.test(room)) return null;
      return makeRef(platform, room, explicitName);
    }

    // 纯数字默认抖音
    if (/^\d{4,20}$/.test(text)) return makeRef('douyin', text, explicitName);

    // 完整链接
    const link = urlMatch ? urlMatch[0] : text;
    let url;
    try { url = new URL(link); } catch { return null; }
    const hosts = {
      'live.douyin.com': 'douyin', 'douyin.com': 'douyin', 'www.douyin.com': 'douyin',
      'www.douyu.com': 'douyu', 'douyu.com': 'douyu', 'm.douyu.com': 'douyu',
      'www.huya.com': 'huya', 'huya.com': 'huya', 'm.huya.com': 'huya',
      'live.kuaishou.com': 'kuaishou', 'live.kuaishou.cn': 'kuaishou',
      'www.kuaishou.com': 'kuaishou', 'kuaishou.com': 'kuaishou',
    };
    const platform = hosts[url.hostname.toLowerCase()];
    if (!platform) return null;

    const path = url.pathname.replace(/\/+$/, '');
    const pattern = platform === 'douyin'
      ? /^\/(?:follow\/live\/)?(\d{4,20})\/?$/
      : platform === 'kuaishou'
        ? /^\/(?:u|profile)\/([A-Za-z0-9_-]{1,80})\/?$/
        : /^\/([A-Za-z0-9_-]{1,80})\/?$/;
    const match = path.match(pattern);
    if (!match || (platform === 'douyin' && !/^\d{4,20}$/.test(match[1]))) return null;
    return makeRef(platform, match[1], explicitName);
  }

  function makeRef(platform, room, name = '') {
    return {
      key: `${platform}:${room}`,
      platform, room,
      name: name || `房间 ${room}`,
      officialUrl: officialUrl(platform, room),
      shortUrl: '',
    };
  }

  function officialUrl(platform, room) {
    return {
      douyin: `https://live.douyin.com/${room}`,
      douyu: `https://www.douyu.com/${room}`,
      huya: `https://www.huya.com/${room}`,
      kuaishou: `https://live.kuaishou.com/u/${room}`,
    }[platform] || '';
  }

  function embedUrl(tile) {
    if (tile.shortUrl) return tile.shortUrl;
    let url = tile.officialUrl;
    if (tile.platform === 'douyu') url += (url.includes('?') ? '&' : '?') + 'rid=' + encodeURIComponent(tile.room);
    return url;
  }

  function isAudible(tile) {
    return !tile.muted && !state.masterMuted && tile.volume > 0 && state.masterVolume > 0;
  }

  /* ============ 布局计算 ============ */
  function workspaceMetrics() {
    const rect = DOM.workspace.getBoundingClientRect();
    const style = getComputedStyle(DOM.workspace);
    const padL = parseFloat(style.paddingLeft) || 0;
    const padR = parseFloat(style.paddingRight) || 0;
    const padT = parseFloat(style.paddingTop) || 0;
    return {
      left: padL, top: padT,
      width: Math.max(MIN_WIDTH, rect.width - padL - padR),
      height: Math.max(200, rect.height - padT - (parseFloat(style.paddingBottom) || 0)),
    };
  }

  function defaultTileWidth() {
    const m = workspaceMetrics();
    if (state.columns === 0) return Math.min(560, m.width);
    return Math.max(MIN_WIDTH, (m.width - GAP * (state.columns - 1)) / state.columns);
  }

  function autoPlace(keepSizes = false) {
    const m = workspaceMetrics();
    const perRow = state.columns === 0 ? Math.max(1, Math.floor((m.width + GAP) / (560 + GAP))) : state.columns;
    const width = state.columns === 0 ? Math.min(560, m.width) : Math.max(MIN_WIDTH, (m.width - GAP * (perRow - 1)) / perRow);
    state.tiles.forEach((tile, i) => {
      const w = keepSizes ? clamp(tile.width || width, MIN_WIDTH, m.width) : width;
      const col = i % perRow;
      const row = Math.floor(i / perRow);
      tile.width = w;
      tile.x = col * (width + GAP);
      tile.y = row * (w * 9 / 16 + 52 + GAP);
      applyTileGeometry(tile);
    });
    if (!keepSizes) state.manualLayout = false;
    updateLayoutStatus();
    persistRooms();
  }

  function applyTileGeometry(tile) {
    tile.el.style.setProperty('--tile-x', `${Math.round(tile.x)}px`);
    tile.el.style.setProperty('--tile-y', `${Math.round(tile.y)}px`);
    tile.el.style.width = `${Math.round(tile.width)}px`;
  }

  function updateLayoutStatus() {
    DOM.layoutCustomStatus.hidden = !state.manualLayout;
    DOM.layoutOptions.forEach(btn => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.columns) === state.columns));
    });
    DOM.titlesToggle.checked = state.titlesVisible;
    document.body.classList.toggle('titles-hidden', !state.titlesVisible);
  }

  /* ============ 卡片渲染 ============ */
  // 静音只切换音频状态提示，绝不移除 iframe / 关闭画面
  function updateAudioUI(tile) {
    const badge = $('.status-badge', tile.el);
    const muteBtn = $('[data-act="mute"]', tile.el);
    const audible = isAudible(tile);
    if (muteBtn) muteBtn.textContent = tile.muted ? '开声' : '静音';
    if (badge && tile.frame) {
      badge.textContent = audible ? 'LIVE' : 'LIVE · 静音';
      badge.className = 'status-badge live';
    }
  }

  function renderStage(tile) {
    const stage = $('.video-stage', tile.el);
    const badge = $('.status-badge', tile.el);
    if (!stage) return;
    tile.frame = null;

    const src = embedUrl(tile);
    const platformName = PLATFORM_LABELS[tile.platform] || '直播间';

    // 平台禁止第三方嵌入时，直接给出快捷跳转入口，避免浏览器显示「拒绝连接」错误页
    if (!CAN_EMBED[tile.platform]) {
      stage.innerHTML = `
        <div class="stage-fallback">
          <div class="stage-icon">↗</div>
          <strong>${escapeHtml(platformName)}限制内嵌播放</strong>
          <span>${escapeHtml(platformName)}官方禁止被其他网页直接嵌入，点击下方按钮在新标签页打开官方直播间观看。</span>
          <a href="${escapeHtml(tile.officialUrl)}" target="_blank" rel="noopener noreferrer">打开${escapeHtml(platformName)}直播间 ↗</a>
        </div>`;
      badge.textContent = '原站观看';
      badge.className = 'status-badge';
      return;
    }

    // 可嵌入的平台统一内嵌官方直播页；静音不影响画面渲染
    stage.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.src = src;
    iframe.title = `${platformName} · ${tile.name}`;
    iframe.allow = 'autoplay; fullscreen; encrypted-media; microphone; camera; display-capture';
    iframe.referrerPolicy = 'no-referrer';
    iframe.loading = 'eager';
    stage.appendChild(iframe);
    tile.frame = iframe;
    updateAudioUI(tile);
  }

  function createTileElement(tile) {
    const platformName = PLATFORM_LABELS[tile.platform] || '直播间';
    const el = document.createElement('article');
    el.className = 'tile';
    el.dataset.key = tile.key;
    el.innerHTML = `
      <div class="tilebar">
        <button class="reorder-handle" type="button" title="拖动自由排布，靠近边缘自动吸附" aria-label="拖动自由排布"></button>
        <span class="tile-index"></span>
        <a class="anchor-link" href="${escapeHtml(tile.officialUrl)}" target="_blank" rel="noopener noreferrer" title="打开原站直播间">
          <span class="anchor-profile"><span class="avatar-fallback">${escapeHtml(PLATFORM_SHORT[tile.platform] || '播')}</span></span>
          <span class="room-identity">
            <span class="anchor-name"></span>
            <span class="room-name"></span>
          </span>
        </a>
        <button class="refresh" type="button" data-act="refresh" title="刷新此路" aria-label="刷新此路">
          <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
        <button class="close" type="button" data-act="remove" title="关闭此路" aria-label="关闭此路">×</button>
      </div>
      <div class="video-wrap" tabindex="0">
        <div class="video-stage"></div>
        <div class="status-badge"></div>
        <div class="tile-error" hidden></div>
        <div class="controls">
          <button type="button" class="icon-control" data-act="refresh" title="刷新" aria-label="刷新">
            <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
          </button>
          <button type="button" data-act="mute" class="primary-control" title="静音/开声">静音</button>
          <button type="button" class="refresh-float" data-act="refresh">刷新</button>
          <button type="button" class="remove-float" data-act="remove">关闭</button>
          <span class="control-spacer"></span>
          <a class="interaction-link" href="${escapeHtml(tile.officialUrl)}" target="_blank" rel="noopener noreferrer" title="快捷跳转到原站直播间">打开原站 ↗</a>
          <button type="button" class="icon-control" data-act="fullscreen" title="全屏" aria-label="全屏">
            <svg viewBox="0 0 24 24"><path d="M8 3H3v5M21 8V3h-5M3 16v5h5M16 21h5v-5"/></svg>
          </button>
        </div>
        <button class="resize-handle" type="button" title="拖动调整大小" aria-label="拖动调整大小"></button>
        <span class="size-label" hidden></span>
      </div>`;
    el.querySelector('.anchor-name').textContent = tile.name;
    el.querySelector('.room-name').textContent = `${platformName} · 房间 ${tile.room}`;
    tile.el = el;
    return el;
  }

  function updateTileText(tile) {
    const index = state.tiles.indexOf(tile) + 1;
    $('.tile-index', tile.el).textContent = String(index).padStart(2, '0');
    const muteBtn = $('[data-act="mute"]', tile.el);
    if (muteBtn) muteBtn.textContent = tile.muted ? '开声' : '静音';
    const original = tile.officialUrl;
    const anchor = $('.anchor-link', tile.el);
    const link = $('.interaction-link', tile.el);
    if (anchor) anchor.href = original;
    if (link) link.href = original;
  }

  function refreshUI() {
    DOM.roomCount.textContent = `${state.tiles.length} 路`;
    DOM.refreshAll.disabled = state.tiles.length === 0;
    DOM.empty.hidden = state.tiles.length > 0;
    DOM.grid.hidden = state.tiles.length === 0;
    DOM.empty.innerHTML = state.tiles.length ? '' : `
      <strong>监控室还没有直播</strong>
      <span>点击右上角「添加直播」，粘贴直播链接、分享文案或房间号<br>斗鱼 / 虎牙可直接内嵌同屏播放；抖音 / 快手官方限制嵌入，点卡片内按钮或「打开原站 ↗」跳转观看</span>
      <div class="empty-actions">
        <button type="button" class="primary" data-empty="add">添加直播</button>
        <button type="button" data-empty="demo">载入示例（斗鱼 LOL 官方）</button>
      </div>`;
    if (state.tiles.length) renderMixer();
  }

  function addRooms(inputs, options = {}) {
    const refs = Array.isArray(inputs) ? inputs : String(inputs).split(/[\s,，;；]+/);
    const existingBottom = state.tiles.reduce((max, t) => Math.max(max, t.y + t.width * 9 / 16 + 52), 0);
    let added = 0;
    let failed = 0;
    for (const raw of refs) {
      const ref = typeof raw === 'object' && raw.key ? raw : parseRoomInput(raw);
      if (!ref) { failed++; continue; }
      if (state.tiles.some(t => t.key === ref.key)) { failed++; continue; }

      const tile = {
        ...ref,
        x: 0, y: 0,
        width: defaultTileWidth(),
        volume: 100,
        muted: false,
        el: null,
        frame: null,
      };
      state.tiles.push(tile);
      DOM.grid.appendChild(createTileElement(tile));
      updateTileText(tile);
      renderStage(tile);
      applyTileGeometry(tile);
      addHistory(ref);
      added++;
    }
    if (added) {
      if (state.manualLayout) {
        // 手动布局下，新卡片放在现有卡片下方，不打断已有排布
        state.tiles.slice(-added).forEach((t, idx) => {
          t.x = 0;
          t.y = existingBottom ? existingBottom + GAP + idx * (t.width * 9 / 16 + 52 + GAP) : 0;
          applyTileGeometry(t);
        });
      } else {
        autoPlace(false);
      }
      refreshUI();
      persistRooms();
      if (!options.silent) toast(failed ? `已添加 ${added} 路，${failed} 条无效或重复` : `已添加 ${added} 路直播`);
    } else if (!options.silent) {
      toast(failed ? '未识别到有效直播间，请检查链接或房间号' : '没有可添加的直播间');
    }
    return added;
  }

  function removeTile(tile) {
    const i = state.tiles.indexOf(tile);
    if (i < 0) return;
    tile.el.remove();
    state.tiles.splice(i, 1);
    autoPlace(!state.manualLayout);
    refreshUI();
    persistRooms();
    toast('已关闭该路直播');
  }

  /* ============ 最近观看 ============ */
  function addHistory(ref) {
    state.history = state.history.filter(h => h.key !== ref.key);
    state.history.unshift({ key: ref.key, platform: ref.platform, room: ref.room, name: ref.name, shortUrl: ref.shortUrl || '' });
    state.history = state.history.slice(0, MAX_HISTORY);
    persistHistory();
    renderHistory();
  }
  function renderHistory() {
    if (!state.history.length) {
      DOM.historyList.innerHTML = '<div class="history-empty">还没有观看记录</div>';
      return;
    }
    DOM.historyList.innerHTML = state.history.map(h => `
      <div class="history-item" data-history="${escapeHtml(h.key)}">
        <span class="history-platform">${escapeHtml(PLATFORM_LABELS[h.platform] || h.platform)}</span>
        <div class="history-identity">
          <span class="history-name">${escapeHtml(h.name)}</span>
          <small>${escapeHtml(h.room)}</small>
        </div>
        <button type="button" data-hact="add">观看</button>
        <button type="button" class="history-remove" data-hact="remove" title="移除" aria-label="移除">×</button>
      </div>`).join('');
  }

  /* ============ 调音面板 ============ */
  function updateMasterUI() {
    const effective = state.masterMuted ? 0 : state.masterVolume;
    DOM.masterRange.value = effective;
    DOM.masterNumber.value = effective;
    DOM.masterMute.textContent = state.masterMuted ? '全部开声' : '全部静音';
  }
  function renderMixer() {
    if (!state.tiles.length) {
      DOM.mixerList.innerHTML = '<div class="history-empty">添加直播后可调节每路音量</div>';
      return;
    }
    DOM.mixerList.innerHTML = state.tiles.map((tile, i) => `
      <div class="mixer-row" data-mixer="${escapeHtml(tile.key)}">
        <div class="mixer-row-head">
          <div class="mixer-identity">
            <span class="mixer-index">${String(i + 1).padStart(2, '0')}</span>
            <strong>${escapeHtml(tile.name)}</strong>
            <span class="mixer-status">${escapeHtml(PLATFORM_LABELS[tile.platform] || '')} · ${escapeHtml(tile.room)}</span>
          </div>
          <button type="button" class="mixer-mute" data-mact="mute">${tile.muted ? '开声' : '静音'}</button>
        </div>
        <div class="mixer-row-controls">
          <input class="mixer-range" type="range" min="0" max="100" step="1" value="${tile.muted ? 0 : tile.volume}" aria-label="${escapeHtml(tile.name)} 音量">
          <input class="mixer-number" type="number" min="0" max="100" step="1" value="${tile.muted ? 0 : tile.volume}" aria-label="${escapeHtml(tile.name)} 音量百分比">
        </div>
      </div>`).join('');
  }

  function setTileVolume(tile, value, fromMixer = false) {
    const v = clamp(Math.round(Number(value) || 0), 0, 100);
    tile.volume = v;
    tile.muted = v === 0;
    // 只更新音频状态提示，绝不重建 iframe、不关闭画面
    updateAudioUI(tile);
    if (fromMixer) {
      const row = DOM.mixerList.querySelector(`[data-mixer="${CSS.escape(tile.key)}"]`);
      if (row) {
        $('.mixer-range', row).value = tile.muted ? 0 : tile.volume;
        $('.mixer-number', row).value = tile.muted ? 0 : tile.volume;
        $('.mixer-mute', row).textContent = tile.muted ? '开声' : '静音';
      }
    }
    persistRooms();
  }

  function refreshAllStages() {
    state.tiles.forEach(renderStage);
    toast('已刷新全部直播');
  }

  /* ============ 侧边抽屉 ============ */
  const PANEL_TITLES = { add: '添加直播', mixer: '调音', layout: '画面调整' };
  function setToolPanel(name) {
    const next = state.openPanel === name ? null : name;
    state.openPanel = next;
    $$('.panel-trigger').forEach(btn => {
      btn.setAttribute('aria-expanded', String(btn.dataset.panel === next));
    });
    DOM.panel.hidden = !next;
    DOM.backdrop.hidden = !next;
    DOM.historyPanel.hidden = next !== 'add';
    DOM.mixerPanel.hidden = next !== 'mixer';
    DOM.layoutMenu.hidden = next !== 'layout';
    if (next) {
      DOM.panelTitle.textContent = PANEL_TITLES[next] || '';
      if (next === 'mixer') renderMixer();
      if (next === 'layout') updateLayoutStatus();
      if (next === 'add') setTimeout(() => DOM.roomInput.focus(), 30);
    }
  }
  $$('.panel-trigger').forEach(btn => {
    btn.addEventListener('click', () => setToolPanel(btn.dataset.panel));
  });
  DOM.panelClose.addEventListener('click', () => setToolPanel(null));
  DOM.backdrop.addEventListener('click', () => setToolPanel(null));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.openPanel) setToolPanel(null);
  });

  /* ============ 表单与历史交互 ============ */
  DOM.addForm.addEventListener('submit', e => {
    e.preventDefault();
    const value = DOM.roomInput.value.trim();
    if (!value) { toast('请输入直播链接、分享文案或房间号'); return; }
    const count = addRooms(value);
    if (count) DOM.roomInput.value = '';
  });
  DOM.clearInput.addEventListener('click', () => { DOM.roomInput.value = ''; DOM.roomInput.focus(); });
  DOM.clearHistory.addEventListener('click', () => {
    state.history = [];
    persistHistory();
    renderHistory();
    toast('已清除最近观看');
  });
  DOM.historyList.addEventListener('click', e => {
    const item = e.target.closest('[data-history]');
    if (!item) return;
    const act = e.target.closest('[data-hact]')?.dataset.hact;
    const ref = state.history.find(h => h.key === item.dataset.history);
    if (!ref) return;
    if (act === 'remove') {
      state.history = state.history.filter(h => h.key !== ref.key);
      persistHistory();
      renderHistory();
    } else {
      addRooms([ref]);
    }
  });

  /* ============ 调音交互 ============ */
  // 内嵌官方页的音频由直播平台自身控制，浏览器不允许跨域静音 iframe 内的声音；
  // 这里的音量/静音仅作状态标记，不会关闭或重载画面。
  let audioHintShown = false;
  function showAudioHint() {
    if (audioHintShown) return;
    audioHintShown = true;
    toast('内嵌官方页的声音请在画面内官方播放器的音量处调节，本页静音不会关闭画面');
  }
  function applyMasterVolume(value) {
    state.masterVolume = clamp(Math.round(Number(value) || 0), 0, 100);
    state.masterMuted = false;
    updateMasterUI();
    state.tiles.forEach(updateAudioUI);
    showAudioHint();
    saveSettings();
  }
  DOM.masterRange.addEventListener('input', () => applyMasterVolume(DOM.masterRange.value));
  DOM.masterNumber.addEventListener('input', () => applyMasterVolume(DOM.masterNumber.value));
  DOM.masterMute.addEventListener('click', () => {
    state.masterMuted = !state.masterMuted;
    updateMasterUI();
    state.tiles.forEach(updateAudioUI);
    showAudioHint();
    saveSettings();
  });
  DOM.mixerList.addEventListener('input', e => {
    const row = e.target.closest('[data-mixer]');
    if (!row) return;
    const tile = state.tiles.find(t => t.key === row.dataset.mixer);
    if (!tile) return;
    const v = e.target.value;
    if (e.target.classList.contains('mixer-range')) $('.mixer-number', row).value = v;
    if (e.target.classList.contains('mixer-number')) $('.mixer-range', row).value = v;
    setTileVolume(tile, v, true);
  });
  DOM.mixerList.addEventListener('click', e => {
    const row = e.target.closest('[data-mixer]');
    if (!row || e.target.dataset.mact !== 'mute') return;
    const tile = state.tiles.find(t => t.key === row.dataset.mixer);
    if (!tile) return;
    setTileVolume(tile, tile.muted ? 100 : 0, true);
  });

  /* ============ 画面调整交互 ============ */
  DOM.titlesToggle.addEventListener('change', () => {
    state.titlesVisible = DOM.titlesToggle.checked;
    document.body.classList.toggle('titles-hidden', !state.titlesVisible);
    saveSettings();
    autoPlace(!state.manualLayout);
  });
  DOM.layoutOptions.forEach(btn => {
    btn.addEventListener('click', () => {
      state.columns = Number(btn.dataset.columns);
      saveSettings();
      autoPlace(false);
      toast(state.columns ? `每行显示 ${state.columns} 格` : '已恢复自动排列');
    });
  });
  DOM.compactLayout.addEventListener('click', () => {
    state.manualLayout = false;
    autoPlace(false);
    toast('已恢复左上自动排列');
  });

  /* ============ 顶栏按钮 ============ */
  DOM.refreshAll.addEventListener('click', refreshAllStages);
  DOM.fullscreenAll.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
      document.body.classList.remove('wall-page-fullscreen');
    } else if (document.body.classList.contains('wall-page-fullscreen')) {
      document.body.classList.remove('wall-page-fullscreen');
    } else {
      document.body.classList.add('wall-page-fullscreen');
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
    setTimeout(() => autoPlace(!state.manualLayout), 60);
  });
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) document.body.classList.remove('wall-page-fullscreen');
    setTimeout(() => autoPlace(!state.manualLayout), 60);
  });
  DOM.updateReload.addEventListener('click', () => location.reload());

  /* ============ 卡片事件委托 ============ */
  DOM.grid.addEventListener('click', e => {
    const tileEl = e.target.closest('.tile');
    if (!tileEl) return;
    const tile = state.tiles.find(t => t.key === tileEl.dataset.key);
    if (!tile) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'unmute') {
      if (state.masterMuted || state.masterVolume === 0) {
        state.masterMuted = false;
        state.masterVolume = 100;
        updateMasterUI();
        saveSettings();
      }
      setTileVolume(tile, tile.volume || 100, true);
      return;
    }
    if (act === 'refresh') { renderStage(tile); toast('已刷新该路'); return; }
    if (act === 'remove') { removeTile(tile); return; }
    if (act === 'mute') { setTileVolume(tile, tile.muted ? 100 : 0, true); showAudioHint(); return; }
    if (act === 'fullscreen') {
      if (document.fullscreenElement === tile.el) {
        document.exitFullscreen?.().catch(() => {});
        tile.el.classList.remove('page-fullscreen');
      } else {
        tile.el.requestFullscreen?.().catch(() => tile.el.classList.add('page-fullscreen'));
      }
    }
  });
  DOM.grid.addEventListener('pointerover', e => {
    const wrap = e.target.closest('.video-wrap');
    if (wrap) wrap.classList.add('controls-visible');
  });
  DOM.grid.addEventListener('pointerout', e => {
    const wrap = e.target.closest('.video-wrap');
    if (wrap && !wrap.contains(e.relatedTarget)) wrap.classList.remove('controls-visible');
  });
  DOM.empty.addEventListener('click', e => {
    const act = e.target.closest('[data-empty]')?.dataset.empty;
    if (act === 'add') setToolPanel('add');
    if (act === 'demo') {
      addRooms(['douyu:288016'], { silent: true });
    }
  });

  /* ============ 拖动手柄：自由排布 + 边缘吸附 ============ */
  DOM.grid.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.reorder-handle');
    if (!handle) return;
    const tileEl = handle.closest('.tile');
    const tile = state.tiles.find(t => t.key === tileEl.dataset.key);
    if (!tile) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('reordering-grid');
    tileEl.classList.add('reorder-source');

    const startX = e.clientX;
    const startY = e.clientY;
    const originX = tile.x;
    const originY = tile.y;
    const m = workspaceMetrics();
    const snapPointsX = [0, m.width - tile.width];
    const snapPointsY = [0];
    state.tiles.forEach(other => {
      if (other === tile) return;
      snapPointsX.push(other.x, other.x + other.width - tile.width, other.x + other.width + GAP);
      snapPointsY.push(other.y, other.y + other.width * 9 / 16 + 52 + GAP);
    });
    const SNAP = 12;
    const nearest = (val, points) => {
      let best = val;
      for (const p of points) if (Math.abs(val - p) < SNAP) { best = p; break; }
      return best;
    };

    const onMove = ev => {
      let x = clamp(originX + ev.clientX - startX, 0, Math.max(0, m.width - tile.width));
      let y = clamp(originY + ev.clientY - startY, 0, Math.max(0, m.height - 100));
      x = nearest(x, snapPointsX);
      y = nearest(y, snapPointsY);
      tile.x = x; tile.y = y;
      tileEl.style.setProperty('--reorder-x', '0px');
      tileEl.style.setProperty('--reorder-y', '0px');
      applyTileGeometry(tile);
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('reordering-grid');
      tileEl.classList.remove('reorder-source');
      tileEl.style.removeProperty('--reorder-x');
      tileEl.style.removeProperty('--reorder-y');
      // 按视觉顺序（先行后列）同步数组顺序
      state.tiles.sort((a, b) => (Math.round(a.y / 40) - Math.round(b.y / 40)) || (a.x - b.x));
      state.tiles.forEach(updateTileText);
      state.manualLayout = true;
      updateLayoutStatus();
      persistRooms();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });

  /* ============ 右下角：调整大小 ============ */
  DOM.grid.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.resize-handle');
    if (!handle) return;
    const tileEl = handle.closest('.tile');
    const tile = state.tiles.find(t => t.key === tileEl.dataset.key);
    if (!tile) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    tileEl.classList.add('resizing');
    const label = $('.size-label', tileEl);
    const startX = e.clientX;
    const startWidth = tile.width;
    const maxWidth = workspaceMetrics().width;
    label.hidden = false;
    const showLabel = () => {
      label.textContent = `${Math.round(tile.width)}×${Math.round(tile.width * 9 / 16)}`;
    };
    showLabel();
    const onMove = ev => {
      tile.width = clamp(startWidth + ev.clientX - startX, MIN_WIDTH, maxWidth);
      applyTileGeometry(tile);
      showLabel();
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('dragging');
      tileEl.classList.remove('resizing');
      label.hidden = true;
      state.manualLayout = true;
      updateLayoutStatus();
      persistRooms();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });

  /* ============ 视口变化与初始化 ============ */
  let resizeTimer = 0;
  function syncHeaderHeight() {
    const h = document.querySelector('header').getBoundingClientRect().height;
    document.documentElement.style.setProperty('--header-height', `${Math.round(h)}px`);
    const f = document.querySelector('footer').getBoundingClientRect().height;
    document.documentElement.style.setProperty('--footer-height', `${Math.round(f)}px`);
  }
  window.addEventListener('resize', () => {
    syncHeaderHeight();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => autoPlace(!state.manualLayout), 120);
  });
  if ('ResizeObserver' in window) {
    new ResizeObserver(syncHeaderHeight).observe(document.querySelector('header'));
    new ResizeObserver(syncHeaderHeight).observe(document.querySelector('footer'));
  }

  function init() {
    syncHeaderHeight();
    updateMasterUI();
    updateLayoutStatus();
    renderHistory();
    const savedRooms = LS.get(STORE.rooms, []);
    if (Array.isArray(savedRooms) && savedRooms.length) {
      savedRooms.forEach(r => {
        const ref = makeRef(r.platform, r.room, r.name || '');
        const tile = {
          ...ref,
          x: 0, y: 0,
          width: r.width || defaultTileWidth(),
          volume: clamp(Number(r.volume ?? 100), 0, 100),
          muted: Boolean(r.muted),
          el: null, frame: null,
        };
        state.tiles.push(tile);
        DOM.grid.appendChild(createTileElement(tile));
        updateTileText(tile);
        renderStage(tile);
        if (Number.isFinite(r.x) && Number.isFinite(r.y)) {
          tile.x = r.x; tile.y = r.y;
          state.manualLayout = true;
        }
      });
      if (state.manualLayout) {
        state.tiles.forEach(applyTileGeometry);
        updateLayoutStatus();
      } else {
        autoPlace(false);
      }
    }
    refreshUI();
    // 支持 URL 查询参数 ?room=xxx 快速打开
    const params = new URLSearchParams(location.search);
    const queryRooms = params.get('room') || params.get('rooms');
    if (queryRooms) {
      addRooms(queryRooms.split(','));
      setToolPanel('add');
    }
  }
  init();
})();
