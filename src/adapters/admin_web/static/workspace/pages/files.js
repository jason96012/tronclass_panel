/* ── PRELUDE js/subpage-fetch.js（原頁以 <script src> 載入）── */
/* SUBPAGE_FETCH_SHARED_V1
 *
 * 子頁（health / timetable / activity / files / logs）共用的唯一一層 window.fetch 包裝。
 * 取代原本各頁內聯、彼此疊加的 1～3 層包裝（SUBPAGE_TOKEN_BOOT_V1、
 * consolidatedAdminAuthBodyV1、hideAdminTokenFromUrlBodyV1、ttStatusFetchDedupeV1、
 * optimizeV47TTAuth）。行為與舊版逐條對應：
 *
 *   1. 同源 /admin/api/* 請求一律 credentials:'same-origin'（HttpOnly cookie 認證）。
 *   2. URL 上殘留的 ?token= 一律剝掉（TOKEN_STORAGE_PURGE_V1：cookie-only）。
 *   3. 401 → 先打一次 /admin/api/session/refresh，成功就用同樣參數重試一次
 *      （與 dashboard 的 core-api.js 相同；login / passkey / refresh 端點本身不重試）。
 *   4. refresh 也失敗 → 清掉本機 session marker 並導回登入頁（原 optimizeV47TTAuth）。
 *      只有 GET /admin/api/status 這類「頁面認證探測」才導頁；其餘 API 把 401 原樣回給呼叫端
 *      （避免一個背景請求把整頁踢出去）。
 *   5. 可選的狀態去重：<html data-fetch-dedupe="1"> 或 window.__TRON_FETCH_DEDUPE__=true 時，
 *      GET /admin/api/status 與 /admin/api/timetable 同 key 在 20 秒（背景 60 秒）內共用同一個
 *      回應（Response.clone），對 timetable / action 的寫入會清快取（原 ttStatusFetchDedupeV1）。
 *
 * 此檔必須在 <head> 內「同步」載入且早於任何 inline script（頁面的 api() 會在定義時
 * 綁走 window.fetch）。dashboard.html 不用這支（它有自己的 RUNTIME_PATCH_CONSOLIDATE_V1）。
 */
(function () {
  'use strict';
  if (window.SUBPAGE_FETCH_SHARED_V1) return;
  window.SUBPAGE_FETCH_SHARED_V1 = true;

  var nativeFetch = window.fetch.bind(window);
  var SESSION_KEY = 'tronclass_admin_session';
  var ACTIVE_TTL = 20000;
  var HIDDEN_TTL = 60000;
  var cacheByKey = Object.create(null);
  var inflightByKey = Object.create(null);
  var refreshPromise = null;

  function dedupeEnabled() {
    if (window.__TRON_FETCH_DEDUPE__ === true) return true;
    try { return document.documentElement.getAttribute('data-fetch-dedupe') === '1'; } catch (_) { return false; }
  }
  function urlOf(input) {
    try {
      if (typeof input === 'string') return new URL(input, location.origin);
      if (input && typeof input.url === 'string') return new URL(input.url, location.origin);
    } catch (_) {}
    return null;
  }
  function methodOf(input, init) {
    return String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
  }
  function isAdminApi(url) {
    return !!url && url.origin === location.origin && url.pathname.indexOf('/admin/api/') === 0;
  }
  function noRetryPath(path) {
    return path === '/admin/api/login'
      || path === '/admin/api/session/refresh'
      || path.indexOf('/admin/api/passkey/login/') === 0;
  }
  function coalescable(url) {
    return url.pathname === '/admin/api/status' || url.pathname === '/admin/api/timetable';
  }
  function writes(url, method) {
    return method !== 'GET' && (
      url.pathname.indexOf('/admin/api/timetable') === 0 ||
      url.pathname === '/admin/api/action'
    );
  }
  function keyOf(url) {
    var c = new URL(url.href);
    c.searchParams.delete('token');
    if (c.pathname === '/admin/api/status') {
      var noHist = c.searchParams.get('include_history') === 'false'
        || c.searchParams.get('history_limit') === '0';
      c.searchParams.delete('history_limit');
      c.searchParams.delete('include_history');
      if (noHist) c.searchParams.set('include_history', 'false');
    }
    try { c.searchParams.sort(); } catch (_) {}
    return c.pathname + c.search;
  }
  function clearCache() {
    cacheByKey = Object.create(null);
    inflightByKey = Object.create(null);
  }
  function refreshSession() {
    if (!refreshPromise) {
      refreshPromise = nativeFetch('/admin/api/session/refresh', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Accept': 'application/json' }
      }).then(function (res) {
        if (!res.ok) throw new Error('refresh_failed');
        return true;
      }).finally(function () { refreshPromise = null; });
    }
    return refreshPromise;
  }
  function kickToLogin() {
    try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
    var u = new URL('/admin', location.origin);
    var cur = location.pathname + location.search + location.hash;
    if (cur && cur !== '/admin' && cur !== '/admin/') u.searchParams.set('next', cur);
    u.searchParams.set('v', 'auth' + Date.now());
    location.replace(u.pathname + u.search);
  }

  function strippedInput(input, url) {
    if (!url.searchParams.has('token')) return input;
    url.searchParams.delete('token');
    var clean = url.pathname + url.search + url.hash;
    if (typeof input === 'string') return clean;
    try { return new Request(clean, input); } catch (_) { return clean; }
  }

  function send(input, init, url, method) {
    return nativeFetch(input, init).then(function (res) {
      if (res.status !== 401 || noRetryPath(url.pathname) || (init && init.__tronRetried)) return res;
      return refreshSession().then(function () {
        var retry = Object.assign({}, init || {}, { __tronRetried: true });
        return nativeFetch(input, retry);
      }, function () {
        // refresh 失敗：只有頁面級的認證探測才把人送回登入頁。
        if (method === 'GET' && url.pathname === '/admin/api/status') kickToLogin();
        return res;
      });
    });
  }

  window.fetch = function (input, init) {
    var url = urlOf(input);
    if (!isAdminApi(url)) return nativeFetch(input, init);
    init = init || {};
    if (!init.credentials) init.credentials = 'same-origin';
    input = strippedInput(input, url);
    var method = methodOf(input, init);

    if (!dedupeEnabled()) return send(input, init, url, method);

    if (writes(url, method)) clearCache();
    if (method !== 'GET' || !coalescable(url)) return send(input, init, url, method);

    var key = keyOf(url);
    var hit = cacheByKey[key];
    var ttl = document.hidden ? HIDDEN_TTL : ACTIVE_TTL;
    if (hit && (Date.now() - hit.at) < ttl) return Promise.resolve(hit.res.clone());
    if (inflightByKey[key]) return inflightByKey[key].then(function (r) { return r.clone(); });

    inflightByKey[key] = send(input, init, url, method).then(function (res) {
      delete inflightByKey[key];
      if (res && res.ok) cacheByKey[key] = { res: res, at: Date.now() };
      return res;
    }, function (err) {
      delete inflightByKey[key];
      throw err;
    });
    return inflightByKey[key].then(function (r) { return r.clone(); });
  };

  // 舊頁面透過這些名字溝通；保留以免既有腳本判斷「已安裝」失敗後又自己再包一層。
  window.SUBPAGE_TOKEN_BOOT_V1 = true;
  window.TT_STATUS_FETCH_DEDUPE_V1 = true;
  window.TronclassSubpageFetch = {
    native: nativeFetch,
    clearCache: clearCache,
    tryRefresh: refreshSession
  };
  if (!window.__tronTryRefresh) window.__tronTryRefresh = refreshSession;

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) clearCache();
  }, { passive: true });
})();

/* ── PRELUDE js/material-preview.js（原頁以 <script src> 載入）── */
/* Same-origin material viewer, shared by authenticated and signed-share pages. */
(function () {
  'use strict';
  const images = new Set('jpg jpeg png gif bmp webp avif ico svg'.split(' '));
  const video = new Set('mp4 webm mov m4v'.split(' '));
  const audio = new Set('mp3 wav ogg m4a flac'.split(' '));
  const office = new Set('doc docx ppt pptx xls xlsx odt odp ods rtf'.split(' '));
  const text = new Set('txt text md markdown log json xml yaml yml ini conf cfg toml sql sh rs js ts jsx tsx css py java c h cpp hpp go php html htm srt vtt csv tsv'.split(' '));
  const MAX_OFFICE = 64 * 1024 * 1024;
  const MAX_TEXT = 2 * 1024 * 1024;
  function element(tag, cls, content) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content != null) el.textContent = content;
    return el;
  }
  function button(label, title, action) {
    const el = element('button', 'mv-button', label);
    el.type = 'button'; el.title = title; el.setAttribute('aria-label', title);
    el.addEventListener('click', action); return el;
  }
  function open(host, options) {
    const target = new URL(options.url, location.origin);
    if (target.origin !== location.origin) throw new Error('預覽必須使用同源檔案');
    const ext = String(options.ext || '').toLowerCase();
    const url = target.pathname + target.search;
    const root = element('section', 'mv-root');
    const toolbar = element('div', 'mv-toolbar');
    toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '預覽工具列');
    const scroller = element('div', 'mv-scroll'); scroller.tabIndex = 0;
    scroller.setAttribute('aria-label', '教材內容');
    const area = element('div', 'mv-area');
    scroller.append(area); root.append(toolbar, scroller); host.replaceChildren(root);
    const abort = new AbortController();
    let stopped = false, loading = null, renderTask = null, resize = null, resizeTimer = null, media = null;
    let current = 1, count = 0, zoom = 1, rotation = 0, redraw = null, navigate = null, epoch = 0;

    const nav = element('div', 'mv-group');
    const prev = button('‹', '上一頁', () => page(current - 1));
    const field = element('input', 'mv-page'); field.type = 'number'; field.min = '1';
    field.setAttribute('aria-label', '頁碼'); field.inputMode = 'numeric';
    const total = element('span', 'mv-total');
    const next = button('›', '下一頁', () => page(current + 1));
    field.addEventListener('change', () => page(Number(field.value)));
    field.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); page(Number(field.value)); } });
    nav.append(prev, field, total, next); nav.hidden = true;
    const zoomGroup = element('div', 'mv-group');
    const minus = button('−', '縮小', () => scale(-0.25));
    const fit = button('適合頁面', '重設縮放並適合視窗', () => { zoom = 1; rotation = 0; apply(); });
    const plus = button('+', '放大', () => scale(0.25));
    const zoomText = element('span', 'mv-total', '100%');
    const rotate = button('↻', '向右旋轉 90 度', () => { rotation = (rotation + 90) % 360; apply(); });
    rotate.hidden = true; zoomGroup.append(minus, zoomText, plus, fit, rotate); zoomGroup.hidden = true;
    const note = element('span', 'mv-note'); note.setAttribute('role', 'status');
    toolbar.append(nav, zoomGroup, note);
    function status(msg) { if (!stopped) note.textContent = msg || ''; }
    function message(msg, error) {
      if (stopped) return;
      area.replaceChildren(element('div', 'mv-message' + (error ? ' mv-error' : ''), msg));
      status(error ? '無法預覽' : '');
    }
    function page(n) {
      if (!count || stopped) return;
      current = Math.min(count, Math.max(1, Number.isFinite(n) ? Math.trunc(n) : current));
      field.value = String(current); prev.disabled = current === 1; next.disabled = current === count;
      scroller.scrollTop = 0; scroller.scrollLeft = 0;
      if (navigate) navigate();
    }
    function pagination(n, fn) {
      count = n; navigate = fn; nav.hidden = false; field.max = String(n);
      total.textContent = '/ ' + n; page(1);
    }
    function scale(delta) { zoom = Math.max(0.5, Math.min(3, zoom + delta)); apply(); }
    function apply() {
      zoomText.textContent = Math.round(zoom * 100) + '%';
      minus.disabled = zoom <= 0.5; plus.disabled = zoom >= 3;
      if (redraw) redraw();
    }
    function sizing(fn, canRotate) {
      redraw = fn; zoomGroup.hidden = false; rotate.hidden = !canRotate;
      apply();
      if (window.ResizeObserver) {
        resize = new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (!stopped) fn(); }, 120); });
        resize.observe(scroller);
      }
    }
    scroller.addEventListener('keydown', e => {
      if (count && ['ArrowLeft','ArrowRight','PageUp','PageDown'].includes(e.key)) {
        e.preventDefault(); page(current + (e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : -1));
      }
    });
    async function read(limit) {
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal });
      if (!res.ok) throw new Error(res.status === 403 ? '沒有權限或連結已失效' : '無法讀取檔案（HTTP ' + res.status + '）');
      const length = Number(res.headers.get('content-length')) || 0;
      if (length > limit) { if (res.body) await res.body.cancel(); throw new Error('檔案太大，請下載原檔查看'); }
      if (!res.body) {
        const b = new Uint8Array(await res.arrayBuffer());
        if (b.length > limit) throw new Error('檔案太大，請下載原檔查看');
        return b;
      }
      const reader = res.body.getReader(); let size = 0; const chunks = [];
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > limit) { await reader.cancel(); throw new Error('檔案太大，請下載原檔查看'); }
          chunks.push(value); status(length ? '載入 ' + Math.round(size / length * 100) + '%' : '載入 ' + (size / 1048576).toFixed(1) + ' MB');
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      return bytes;
    }
    async function pdf(bytes) {
      message('正在載入 PDF…');
      await options.ensurePdf();
      if (stopped) return;
      const lib = window.pdfjsLib;
      if (!lib) throw new Error('PDF 引擎未載入');
      lib.GlobalWorkerOptions.workerSrc = options.worker;
      // Preserve security setting; URL-based ordinary PDFs support range requests.
      loading = lib.getDocument({ ...(bytes ? {data: bytes} : {url, withCredentials: true}), isEvalSupported: false, useWasm: false });
      const doc = await loading.promise;
      if (stopped) return;
      async function draw() {
        const own = ++epoch;
        if (renderTask) { try { renderTask.cancel(); } catch (_) {} renderTask = null; }
        status('正在顯示第 ' + current + ' 頁');
        try {
          const p = await doc.getPage(current); if (stopped || own !== epoch) return;
          const rot = (p.rotate + rotation) % 360;
          const base = p.getViewport({ scale: 1, rotation: rot });
          const width = Math.max(100, scroller.clientWidth - 28);
          const height = Math.max(100, scroller.clientHeight - 28);
          const factor = Math.min(width / base.width, height / base.height, 2) * zoom;
          const vp = p.getViewport({ scale: factor, rotation: rot });
          const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12000000 / (vp.width * vp.height)));
          const canvas = element('canvas', 'mv-pdf-page');
          canvas.width = Math.max(1, Math.ceil(vp.width * ratio)); canvas.height = Math.max(1, Math.ceil(vp.height * ratio));
          canvas.style.width = Math.ceil(vp.width) + 'px'; canvas.style.height = Math.ceil(vp.height) + 'px';
          canvas.setAttribute('aria-label', 'PDF 第 ' + current + ' 頁');
          const task = p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp, transform: [ratio, 0, 0, ratio, 0, 0] });
          renderTask = task; await task.promise;
          if (stopped || own !== epoch) return;
          area.replaceChildren(canvas); renderTask = null; status('');
        } catch (e) { if (!stopped && own === epoch && e.name !== 'RenderingCancelledException') message('本頁無法顯示，請切換頁碼或下載原檔。', true); }
      }
      pagination(doc.numPages, draw); sizing(draw, true);
    }
    function photo() {
      message('載入照片…');
      const img = element('img', 'mv-photo'); img.alt = options.name || '教材圖片';
      img.onload = () => {
        if (stopped) return;
        const box = element('div', 'mv-photo-box'); box.append(img); area.replaceChildren(box);
        function draw() {
          const swap = rotation % 180 !== 0;
          const w = img.naturalWidth, h = img.naturalHeight;
          const rw = swap ? h : w, rh = swap ? w : h;
          const factor = Math.min((scroller.clientWidth - 28) / rw, (scroller.clientHeight - 28) / rh, 1) * zoom;
          box.style.width = Math.max(1, rw * factor) + 'px'; box.style.height = Math.max(1, rh * factor) + 'px';
          img.style.width = Math.max(1, w * factor) + 'px'; img.style.height = Math.max(1, h * factor) + 'px';
          img.style.transform = 'translate(-50%, -50%) rotate(' + rotation + 'deg)';
        }
        status(wSize(img)); sizing(draw, true);
      };
      img.onerror = () => message('圖片無法載入，請下載原檔。', true); img.src = url;
    }
    function wSize(img) { return img.naturalWidth + ' × ' + img.naturalHeight; }
    function av() {
      media = element(video.has(ext) ? 'video' : 'audio', 'mv-media');
      media.controls = true; media.preload = 'metadata'; media.playsInline = true;
      media.onerror = () => message('瀏覽器不支援此影音編碼，請下載原檔。', true);
      media.src = url; area.replaceChildren(media);
    }
    async function officeFile() {
      message('載入 Office 文件…');
      if (options.size > MAX_OFFICE) throw new Error('Office 原檔超過 64 MB，請下載查看');
      const bytes = await read(MAX_OFFICE);
      if (stopped) return;
      if (bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70) return pdf(bytes);
      await options.ensureOffice(); if (stopped) return;
      const lib = window.TronOfficeView;
      if (!lib) throw new Error('Office 引擎未載入');
      const actual = lib.sniff(bytes);
      if (actual === 'ole2') { message('舊版 Word／PowerPoint／Excel 二進位格式無法在瀏覽器可靠排版。請下載原檔，或轉存為 DOCX／PPTX／XLSX。', true); return; }
      status('正在解析文件…');
      const oldToNew = {doc:'docx', ppt:'pptx', xls:'xlsx'};
      const result = await lib.preview(bytes, actual === 'rtf' ? 'rtf' : (actual === 'zip' || actual === 'zip-bom') && oldToNew[ext] ? oldToNew[ext] : ext);
      if (stopped) return;
      const paper = element('div', 'mv-office');
      lib.mount(paper, result); area.replaceChildren(paper);
      if (paper.querySelector('.tron-office-error')) { status('無法預覽'); return; }
      const slides = Array.from(paper.querySelectorAll('.tron-slide'));
      if (slides.length) {
        paper.classList.add('mv-deck');
        const deck = paper.querySelector('.tron-slides');
        function draw() {
          slides.forEach((s, i) => { s.hidden = i !== current - 1; });
          const slide = slides[current - 1];
          const ratio = parseFloat(slide.style.aspectRatio) || (16 / 9);
          const width = Math.max(120, Math.min(scroller.clientWidth - 28, (scroller.clientHeight - 28) * ratio));
          if (deck) deck.style.width = Math.round(width * zoom) + 'px';
        }
        pagination(slides.length, draw); sizing(draw, false);
        status('簡報版面近似呈現');
      } else {
        function draw() { paper.style.zoom = String(zoom); }
        sizing(draw, false); status(ext === 'docx' || ext === 'odt' ? '閱讀版・非原始分頁' : '');
      }
    }
    async function textFile() {
      message('載入文字…');
      const bytes = await read(MAX_TEXT); if (stopped) return;
      let enc = 'utf-8';
      if (bytes[0] === 255 && bytes[1] === 254) enc = 'utf-16le';
      if (bytes[0] === 254 && bytes[1] === 255) enc = 'utf-16be';
      const str = new TextDecoder(enc).decode(bytes);
      if (ext === 'csv' || ext === 'tsv') {
        const sep = ext === 'csv' ? ',' : '\t';
        const table = element('table', 'mv-data-table');
        const body = element('tbody'); table.append(body);
        let row = [], cell = '', quoted = false, rows = 0, truncated = false;
        const emit = () => {
          if (rows >= 300) { truncated = true; return; }
          const tr = element('tr');
          row.slice(0, 80).forEach(value => tr.append(element(rows === 0 ? 'th' : 'td', '', value)));
          if (row.length > 80) truncated = true;
          body.append(tr); rows++;
        };
        for (let i=0;i<str.length;i++) {
          if (rows >= 300) { truncated=true; break; }
          const ch=str[i];
          if (ch === '"') {
            if (quoted && str[i+1] === '"') { cell+='"'; i++; }
            else if (quoted || !cell) quoted=!quoted;
            else cell+=ch;
          } else if (!quoted && ch === sep) { row.push(cell); cell=''; }
          else if (!quoted && (ch === '\n' || ch === '\r')) {
            if (ch === '\r' && str[i+1] === '\n') i++;
            row.push(cell); emit(); row=[]; cell='';
          } else cell+=ch;
        }
        if (cell || row.length) { row.push(cell); emit(); }
        area.replaceChildren(table);
        sizing(() => { table.style.fontSize = (13 * zoom) + 'px'; }, false);
        status(truncated ? '僅預覽前 300 列及 80 欄，完整資料請下載' : '');
      } else {
        const pre = element('pre', 'mv-text', str); area.replaceChildren(pre);
        sizing(() => { pre.style.fontSize = (14 * zoom) + 'px'; }, false); status('');
      }
    }
    message('載入中…');
    Promise.resolve().then(() => {
      if (stopped) return;
      if (ext === 'pdf') return pdf();
      if (images.has(ext)) return photo();
      if (video.has(ext) || audio.has(ext)) return av();
      if (office.has(ext)) return officeFile();
      if (text.has(ext)) return textFile();
      message('此檔案格式暫不支援線上預覽，請下載原檔。', true);
    }).catch(e => { if (!stopped) message((e && e.message || '無法載入預覽') + '，請使用下載功能。', true); });
    return function close() {
      if (stopped) return;
      stopped = true; epoch++; abort.abort(); clearTimeout(resizeTimer);
      if (resize) resize.disconnect();
      if (renderTask) { try { renderTask.cancel(); } catch (_) {} }
      if (loading) Promise.resolve(loading.destroy()).catch(() => {});
      if (media) { media.pause(); media.removeAttribute('src'); media.load(); }
      root.remove();
    };
  }
  window.TronMaterialPreview = { open };
})();

/* ══════════════════════════════════════════════════════════════════════════
   教材雲端硬碟 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/files.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('files', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/files → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'files';
  let activePage = null;

  function createPage(ctx) {
    const root = ctx.root;
    const signal = ctx.signal;
    /* DYNAMIC_NODES_V1（強化版）：頁面自己用 JS 建立的 modal／toast 一律掛進
       root 內的專屬圖層 ownLayer，**不再** append 到 document.body。
       好處：(1) 不會誤操作宿主的同名節點（沒有 document fallback 了）；
             (2) 卸載時節點隨 outlet 一起消失，不需要額外清理清單；
             (3) 樣式仍留在 [data-tc6-page] 範圍內。 */
    const ownLayer = document.createElement('div');
    ownLayer.className = 'tc6-page-layer';
    ownLayer.setAttribute('data-tc6-page-layer', ROUTE_ID);
    root.appendChild(ownLayer);
    /* DYNAMIC_SAFE_Q_V1：原本的 `'#' + id` 遇到空字串／含特殊字元的動態 id
       （例如 `getElementById(location.hash.slice(1))` 在沒有 hash 時就是空的）
       會丟 SyntaxError，整個頁面初始化失敗。用屬性選擇器並先擋掉空值。 */
    const q = id => {
      const key = String(id == null ? '' : id);
      if (!key) return null;
      /* 內容區自己就是那個節點時（settings 的 q('appSettingsRoot')）要回 root 本身，
         否則頁面腳本會拿到 null。 */
      if (root.id === key) return root;
      return byId(root, key) || byId(ownLayer, key);
    };
    /* 以 id 屬性逐一比對，不用 `'#' + id` 組選擇器：動態 id 可能是空字串、
       含空白或引號，組選擇器會丟 SyntaxError（settings 的
       getElementById(location.hash.slice(1)) 就是這樣炸掉的）。 */
    function byId(host, key) {
      for (const el of host.querySelectorAll('[id]')) {
        if (el.id === key) return el;
      }
      return null;
    }

    /* OWN_DIALOGS_V1（files）：原生 confirm()／alert()／prompt() 會凍住整個宿主，
       而且無法跟著頁面樣式走。改用頁面自有的對話框（掛在 ownLayer，卸載時隨
       outlet 一起消失）。語意與原本一致：
         · askOwnConfirm → Promise<boolean>（確定 true、取消／ESC／點背景 false）
         · tc6Alert      → Promise<void>（只有「知道了」）
         · askOwnPrompt  → Promise<string|null>（取消回 null，等於原本 prompt 回 null）
       pendingDialogCloser 讓 dispose 時一次關掉，不會留下孤兒遮罩。 */
    let pendingDialogCloser = null;
    function tc6Dialog(kind, text, fallback) {
      return new Promise(resolve => {
        const wrap = document.createElement('div');
        wrap.className = 'tc6-confirm';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        const box = document.createElement('div');
        box.className = 'tc6-confirm-box';
        const p = document.createElement('p');
        p.className = 'tc6-confirm-text';
        p.textContent = String(text == null ? '' : text);
        const row = document.createElement('div');
        row.className = 'tc6-confirm-actions';
        let input = null;
        if (kind === 'prompt') {
          input = document.createElement('input');
          input.type = 'text';
          input.className = 'tc6-confirm-input';
          input.value = fallback == null ? '' : String(fallback);
        }
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'tc6-confirm-cancel';
        cancelBtn.textContent = kind === 'alert' ? '關閉' : '取消';
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'tc6-confirm-ok';
        okBtn.textContent = '確定';
        if (kind !== 'alert') row.append(cancelBtn);
        row.append(okBtn);
        if (input) box.append(p, input, row); else box.append(p, row);
        wrap.append(box);
        ownLayer.appendChild(wrap);
        function close(value) {
          if (!wrap.isConnected) return;
          wrap.remove();
          pendingDialogCloser = null;
          resolve(value);
        }
        cancelBtn.addEventListener('click', () => close(kind === 'prompt' ? null : false), { signal });
        okBtn.addEventListener('click', () => close(kind === 'prompt' ? input.value : true), { signal });
        wrap.addEventListener('click', event => { if (event.target === wrap) close(kind === 'prompt' ? null : (kind === 'alert' ? undefined : false)); }, { signal });
        wrap.addEventListener('keydown', event => {
          if (event.key === 'Escape') { close(kind === 'prompt' ? null : (kind === 'alert' ? undefined : false)); }
          else if (event.key === 'Enter' && kind === 'prompt') { close(input.value); }
        }, { signal });
        pendingDialogCloser = () => close(kind === 'prompt' ? null : (kind === 'alert' ? undefined : false));
        (input || okBtn).focus();
      });
    }
    const askOwnConfirm = text => tc6Dialog('confirm', text);
    const tc6Alert = text => tc6Dialog('alert', text);
    const askOwnPrompt = (text, fallback) => tc6Dialog('prompt', text, fallback);

    let disposed = false;
    function clearLifecycle() { /* 由各頁補上（timer／observer） */ }

/* ── INLINE SCRIPT 1/13 ── */

(function(){
  if(window.BAN_CRUDE_LOGIN_V1) return;
  window.BAN_CRUDE_LOGIN_V1 = true;
  function isCrude(card){
    if(!card) return false;
    if(card.querySelector('.animated-login-card-inner')) return false;
    var tx=(card.textContent||'').replace(/\s+/g,'');
    return !!(card.querySelector('.login-grid') || tx.indexOf('需要登入')>=0 || tx.indexOf('帳號 / account')>=0);
  }
  function kill(root){
    var scope=root&&root.querySelectorAll?root:document;
    var cards=[];
    if(root&&root.id==='loginCard') cards.push(root);
    try{ cards=cards.concat(Array.prototype.slice.call(scope.querySelectorAll('#loginCard,.login-card,#loginPanel'))); }catch(_){}
    cards.forEach(function(card){
      if(!isCrude(card)) return;
      card.innerHTML='';
      card.hidden=true;
      card.setAttribute('aria-hidden','true');
      card.style.display='none';
    });
  }
  kill(document);
  try{ new MutationObserver(function(ms){ ms.forEach(function(m){ Array.prototype.forEach.call(m.addedNodes||[], function(n){ if(n.nodeType===1) kill(n); }); }); }).observe(document.documentElement,{childList:true,subtree:true}); }catch(_){}
})();


/* ── INLINE SCRIPT 2/13 ── */

(function(){
  'use strict';
  if (window.HIDE_ADMIN_TOKEN_FROM_URL_EARLY_V1) return;
  window.HIDE_ADMIN_TOKEN_FROM_URL_EARLY_V1 = true;
  var LS_SESSION = 'tronclass_admin_session';
  var LS_LOGOUT = 'tronclass_dashboard_manual_logout';
  function sanitizeCurrentUrl(){
    try {
      var u = new URL(location.href);
      var changed = false;
      var token = u.searchParams.get('token') || '';
      if (u.searchParams.get('logout') === '1') {
        localStorage.removeItem(LS_SESSION);
        sessionStorage.removeItem(LS_SESSION);
        localStorage.removeItem(LS_LOGOUT); /* LOGOUT_SERVER_SIDE_V1 */
      } else if (token) {
        localStorage.removeItem(LS_SESSION);   /* SECURITY_F03_PURGE_V1（Phase 5.2 F-52-02）：token 只存在 HttpOnly cookie，來源端就不再落地 */
        sessionStorage.removeItem(LS_SESSION);  /* SECURITY_F03_PURGE_V1（Phase 5.2 F-52-02） */
        localStorage.removeItem(LS_LOGOUT);
      }
      if (u.searchParams.has('token')) { u.searchParams.delete('token'); changed = true; }
      if (changed) history.replaceState(null, document.title, u.pathname + (u.search ? u.search : '') + u.hash);
    } catch(_) {}
  }
  sanitizeCurrentUrl();
  window.tronAdminToken = function(){
    try {
      var u = '';
      if (u) return String(u).trim();
      return (localStorage.getItem(LS_SESSION) || sessionStorage.getItem(LS_SESSION) || '').trim();
    } catch(_) { return ''; }
  };
})();


/* ── INLINE SCRIPT 3/13 ── */

(function(){
  'use strict';
  if (window.COOKIE_SUBPAGE_AUTH_V1) return;
  window.COOKIE_SUBPAGE_AUTH_V1 = true;
  var LO = 'tronclass_dashboard_manual_logout';
  try {
    var p = new URLSearchParams(location.search);
    /* LOGOUT_SERVER_SIDE_V1：登出已改為伺服器端（POST /admin/logout 清 cookie）；
       不再以 ?logout=1 / tronclass_dashboard_manual_logout 判斷，只清掉遺留旗標。 */
    try { localStorage.removeItem(LO); } catch (_) {}
    if (p.has('logout')) { p.delete('logout'); history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p.toString() : '') + location.hash); }
    /* LOGIN_PERF_V1：這頁是伺服器驗證過 session 才送出的（pages::inject_auth_attrs 會在 <html>
       寫入 data-auth="ok" 與 data-account / data-admin / data-viewer）。有這個屬性就直接進入
       已登入版面，不再多打一次 /admin/api/status 當「開機驗證」——省一趟往返，第一幀不閃。
       沒有屬性（理論上不會發生）才退回舊的網路驗證。 */
    var authOk = document.documentElement.getAttribute('data-auth') === 'ok';
    if (authOk) {
      window.__tronAuthStatus = window.__tronAuthStatus || {
        current_account_id: document.documentElement.getAttribute('data-account') || '',
        is_admin: document.documentElement.getAttribute('data-admin') === '1',
        is_viewer: document.documentElement.getAttribute('data-viewer') === '1',
        __partial: true
      };
      window.__tronAuthState = 'ok';
      document.documentElement.classList.remove('tron-auth-pending','tron-auth-logged-out');
      document.documentElement.classList.add('tron-auth-ok','dash-auth-ok','auth-ok');
      if (document.body) document.body.classList.add('logged-in','auth-ok','dash-auth-ok');
      else document.addEventListener('DOMContentLoaded', function(){ document.body.classList.add('logged-in','auth-ok','dash-auth-ok'); }, { once: true });
    } else {
    document.documentElement.classList.add('tron-auth-pending');
    fetch('/admin/api/status', {credentials:'same-origin', cache:'no-store'}).then(function(r){
      if (r.ok) {
        document.documentElement.classList.remove('tron-auth-pending','tron-auth-logged-out');
        document.documentElement.classList.add('tron-auth-ok','dash-auth-ok','auth-ok');
        if (document.body) document.body.classList.add('logged-in','auth-ok','dash-auth-ok');
        return;
      }
      var next = encodeURIComponent(location.pathname + location.search + location.hash);
      location.replace('/admin?next=' + next);
    }).catch(function(){
      var next = encodeURIComponent(location.pathname + location.search + location.hash);
      location.replace('/admin?next=' + next);
    });
    }
  } catch(_) {
    location.replace('/admin');
  }
})();


/* ── INLINE SCRIPT 4/13 ── */

  (function(){
    'use strict';
    var mq=window.matchMedia('(prefers-color-scheme:dark)');
  var THEME_LS='tronclass_app_settings_v1';
  function themeChoice(){try{var s=JSON.parse(localStorage.getItem(THEME_LS)||'{}');var t=String(s.theme||'auto').toLowerCase();return(t==='light'||t==='dark')?t:'auto'}catch(_){return'auto'}}
  function applyTheme(){var c=themeChoice();document.documentElement.setAttribute('data-theme',c==='auto'?(mq.matches?'dark':'light'):c)}
  /* THEME_CHOICE_V1: 使用者設定（外觀設定頁）優先；auto 才跟隨系統，並同步跨分頁變更 */
  applyTheme();
  try{mq.addEventListener('change',applyTheme)}catch(e){mq.addListener(applyTheme)}
  try{window.addEventListener('storage',function(ev){if(!ev||!ev.key||ev.key===THEME_LS)applyTheme()})}catch(_){}
  window.__setTheme=function(t){document.documentElement.setAttribute('data-theme',t||'dark')};
    document.documentElement.classList.add('tron-auth-ok','dash-auth-ok','mobile-nav-final-auth');
    if(document.body) document.body.classList.add('auth-ok','dash-auth-ok','logged-in');
  })();
  

/* ── INLINE SCRIPT 5/13 ── */

(function(){
  'use strict';
  const LS_SESSION = 'tronclass_admin_session';
  let files = [], folders = [], currentFolder = '', isAdmin = false, listingTruncated = false, quotaBytes = 0;
  // MOBILE_VIEW_DEFAULT_V1（Phase 4.1.1）：預設仍是「格狀」（與既有驗收一致），
  // 但手機可以用工具列的「格狀／清單」自由切換，選擇會記在 localStorage。
  let view = localStorage.getItem('drive_view') || 'grid';
  let sort = 'modified_desc';
  function token(){
    try {
      const u = '';
      if (u) return String(u).trim();
      const keys = ['tronclass_admin_session','tronclass_admin_token','tronclass_dashboard_token','tronclass_session_token','adminToken','admin_token','token'];
      for (let i = 0; i < keys.length; i++) {
        const v = localStorage.getItem(keys[i]) || sessionStorage.getItem(keys[i]);
        if (v && String(v).trim()) return String(v).trim();
      }
    } catch(_) {}
    return '';
  }

  function withToken(path){
    try {
      const u = new URL(path, location.origin);
      const t = token();
      // F-03: token removed, auth via HttpOnly cookie
      return u.pathname + u.search + u.hash;
    } catch(_) { return path; }
  }

  function esc(v){
    return String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }

  function norm(p){
    return String(p || '').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/').trim();
  }

  function base(p){
    p = norm(p);
    return p ? p.split('/').pop() : '我的教材';
  }

  function parent(p){
    p = norm(p);
    if (!p || !p.includes('/')) return '';
    const a = p.split('/');
    a.pop();
    return a.join('/');
  }

  function toast(t, ok=true){
    const el = q('filesToast');
    if (!el) return;
    el.textContent = t;
    el.className = 'toast visible ' + (ok ? 'ok' : 'bad');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('visible'), 3200);
  }

  function sizeLabel(n){
    n = Number(n || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function ext(f){
    return String(f.extension || (f.name || '').split('.').pop() || '').toLowerCase();
  }

  function dl(path){
    return '/admin/api/files/download?path=' + encodeURIComponent(path);
  }

  function pv(path){
    return '/admin/api/files/preview?path=' + encodeURIComponent(path);
  }

  // NO_LIBREOFFICE_PREVIEW_V1: 雲端硬碟可預覽的格式。
  // ⚠️ 這幾份清單必須與後端 files.rs 的 `PREVIEWABLE_EXTS` 完全一致。
  //    兩邊不同步時會出現「按了預覽卻收到 400」——舊版的 gif/bmp/webp 就是這樣壞的。
  // 全部走瀏覽器原生或前端本機解析，伺服器不呼叫 LibreOffice 等任何轉檔程式。
  const IMAGE_PREVIEW_EXTS  = ['jpg','jpeg','png','gif','bmp','webp','avif','ico','svg'];
  const VIDEO_PREVIEW_EXTS  = ['mp4','webm','mov','m4v'];
  const AUDIO_PREVIEW_EXTS  = ['mp3','wav','ogg','m4a','flac'];
  // 純文字類：抓回來後一律經 esc() 跳脫再顯示，絕不當成 HTML 執行。
  const TEXT_PREVIEW_EXTS   = ['txt','text','md','markdown','log','json','xml','yaml','yml',
                               'ini','conf','cfg','toml','sql','sh','rs','js','ts','jsx','tsx',
                               'css','py','java','c','h','cpp','hpp','go','php','html','htm',
                               'srt','vtt'];
  // 前端本機解析的 Office 格式（OOXML / ODF / RTF）
  const OFFICE_PREVIEW_EXTS = ['docx','pptx','xlsx','odt','ods','odp','rtf'];
  // 舊二進位：伺服器會回原始位元組，前端顯示「請下載查看」
  const LEGACY_OFFICE_EXTS  = ['doc','ppt','xls'];
  // OFFICE_ONLINE_V1: 這些格式可交給 Microsoft Office Online 檢視器（OneDrive 同款）。
  // 舊版 .doc/.ppt/.xls 本機無法解析，一律走線上；新版則本機優先、可切線上。
  const OFFICE_ONLINE_EXTS  = ['doc','ppt','xls','docx','pptx','xlsx'];

  function canPreview(e){
    return IMAGE_PREVIEW_EXTS.includes(e) || e === 'pdf' || e === 'url' ||
           VIDEO_PREVIEW_EXTS.includes(e) || AUDIO_PREVIEW_EXTS.includes(e) ||
           TEXT_PREVIEW_EXTS.includes(e) || e === 'csv' || e === 'tsv' ||
           OFFICE_PREVIEW_EXTS.includes(e) || LEGACY_OFFICE_EXTS.includes(e);
  }
  // URL_SHORTCUT_V1: 解析 Internet Shortcut（.url）內容，取出目標網址。
  // 支援 [InternetShortcut] 區的 URL= 行，或整份內容就是一個 http(s) 連結。
  function parseShortcutUrl(txt){
    txt = txt || '';
    let m = /(?:^|[\r\n])\s*URL\s*=\s*([^\s\r\n]+)/i.exec(txt);
    let u = m ? m[1].trim() : '';
    if (!u) {
      const t = txt.trim();
      if (/^https?:\/\//i.test(t)) u = t.split(/\s+/)[0];
    }
    if (!u) return null;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }
  // URL_SHORTCUT_V1: .url 的「預覽」＝跳轉到該網站。先同步開新分頁（about:blank）
  // 以避免被浏览器的彈窗阻擋器擋下，fetch 完再把位址指過去；若新分頁開不成，
  // 退為同分頁跳轉。解析失敗才退回彈窗顯示原始內容。
  async function previewUrlFile(path, f){
    const win = window.open('about:blank', '_blank');
    let txt = '';
    try {
      const res = await fetch(pv(path), { cache: 'no-store' });
      txt = await res.text();
      const target = parseShortcutUrl(txt);
      if (!target) throw new Error('找不到 URL=');
      // URL_SHORTCUT_OPENER_NULL_V1：跳到外部站前切斷 opener，避免 tabnabbing。
      if (win) {
        try { win.opener = null; } catch (_) {}
        win.location.replace(target);
      } else window.location.href = target;
      return;
    } catch (err) {
      if (win) win.close();
      reportPreview(path, 'url', 'url', 'shortcut jump failed: ' + (err && err.message));
      if (q('previewTitle')) q('previewTitle').textContent = f.name || path;
      if (q('previewDownload')) q('previewDownload').href = dl(path);
      setPreviewOpen(true);
      q('previewBody').innerHTML = '<div class="empty">此 .url 檔沒有可跳轉的網址，原始內容如下：</div><pre>' + esc(txt) + '</pre>';
    }
  }
  function isOfficePreview(e){ return OFFICE_PREVIEW_EXTS.includes(e) || LEGACY_OFFICE_EXTS.includes(e); }

  async function api(path, opts={}, timeout=12000){
    const t = token();
    const c = new AbortController();
    const timer = setTimeout(() => c.abort(), timeout);
    opts.signal = c.signal;
    opts.credentials = opts.credentials || 'same-origin';
    const sep = path.includes('?') ? '&' : '?';
    try {
      const res = await fetch(path, opts);
      if (res.status === 401 || res.status === 403) {
        localStorage.removeItem(LS_SESSION);
        sessionStorage.removeItem(LS_SESSION);
        const next = encodeURIComponent(location.pathname + location.search + location.hash);
        location.replace('/admin?next=' + next);
        throw new Error('登入失效，跳轉至核心登入頁');
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  // MATERIALS_IMPORT_V1 + SHARED: 從 iClass 自動匯入當學期教材(共用雲端硬碟)。
  // 後端改為背景 job：這端立即發起，再輪詢 /import/status 顯示進度，避免 502。
  //
  // IMPORT_CONST_MSG_FIX_V1（fix64）：舊版在「完成訊息」用 `const msg` 卻又 `msg += …`
  // 去附加錯誤清單——只要這次匯入有任何錯誤（例如有檔案的副檔名不被允許），
  // 這行就丟出 TypeError: Assignment to constant variable，使用者看到的
  // 就是「匯入失敗：Assignment to constant variable.」，摘要與清單全部不見、
  // 也不會重新載入檔案列表。改成 let。
  //
  // IMPORT_ALL_TYPES_V1（fix64）：匯入時若遇到「不是許可的檔名（副檔名不在白名單）」，
  // 以前是默默跳過；現在完成後會列出檔名並詢問使用者是否仍要匯入，確定就帶
  // all_types=1 再跑一次（後端這次不套用白名單）。這個選擇會記在 localStorage，
  // 之後的匯入直接沿用，不再每次問。
  var LS_IMPORT_ALL_TYPES = 'tronclass_materials_import_all_types';

  function importAllTypesRemembered(){
    try { return localStorage.getItem(LS_IMPORT_ALL_TYPES) === '1'; } catch (_) { return false; }
  }
  function rememberImportAllTypes(){
    try { localStorage.setItem(LS_IMPORT_ALL_TYPES, '1'); } catch (_) {}
  }

  // 跑一次匯入並輪詢到結束。回傳最後一次 status；逾時（仍在背景跑）回傳 null；失敗丟例外。
  async function runImportOnce(allTypes, btn){
    // 注意：這個端點在路由表是 GET（舊版就靠 GET 觸發），帶 method:'POST' 會 405。
    const start = await api('/admin/api/files/import' + (allTypes ? '?all_types=1' : ''), {}, 60000);
    if (!start.ok){ throw new Error(start.error || start.message || '匯入無法開始'); }
    if (start.accepted === false){ throw new Error(start.error || start.message || '匯入無法開始'); }
    // 輪詢進度(最多約 10 分鐘)。
    const maxWait = 600000;
    const began = Date.now();
    let lastMsg = '';
    while (Date.now() - began < maxWait) {
      await new Promise(r => setTimeout(r, 2500));
      const st = await api('/admin/api/files/import/status', {}, 60000);
      if (st && st.message && st.message !== lastMsg) { lastMsg = st.message; if (btn) btn.textContent = st.message.slice(0, 24); }
      if (st && st.done) return st;
    }
    return null;
  }

  function importSummary(st, allTypes){
    let msg = '匯入完成' + (allTypes ? '（含所有檔案類型）' : '') + '：\n' +
      '課程 ' + (st.courses_scanned||0) + ' 門\n' +
      '教材 ' + (st.materials_found||0) + ' 項\n' +
      '已儲存 ' + (st.files_saved||0) + '、已跳過 ' + (st.files_skipped||0) +
      '、連結 ' + (st.links_created||0) + '、未開放 ' + (st.pending||0) +
      '、失敗 ' + (st.failed||0);
    // MATERIALS_MATERIAL_FOLDER_V1（fix101）：多檔案教材現在有自己的資料夾；舊的攤平檔案
    // 會在重新匯入時被搬進去（不是重新下載、也不算跳過）→ 單獨回報，否則使用者不知道
    // 「東西被搬到哪去了」。
    if (st.files_moved){
      msg += '\n\n已整理 ' + st.files_moved + ' 個既有檔案：移入各自的教材資料夾（不用重新下載）';
    }
    if (st.disallowed){
      msg += '\n\n非允許的檔案類型（本次未匯入）：' + st.disallowed + ' 個';
      const sample = (Array.isArray(st.disallowed_files) ? st.disallowed_files : []).slice(0, 10);
      if (sample.length){
        msg += '\n' + sample.join('\n') +
          (st.disallowed > sample.length ? ('\n…以及另外 ' + (st.disallowed - sample.length) + ' 個') : '');
      }
    }
    if (Array.isArray(st.errors) && st.errors.length){
      msg += '\n\n錯誤（最多顯示 10 筆）：\n' + st.errors.slice(0,10).join('\n');
    }
    return msg;
  }

  // 有被白名單擋下的檔案時詢問使用者；確定 → 記住選擇並立刻再匯入一次（含全部類型）。
  async function askImportAllTypes(st, btn){
    const blocked = Number(st && st.disallowed || 0);
    if (blocked <= 0) return null;
    const sample = (Array.isArray(st.disallowed_files) ? st.disallowed_files : []).slice(0, 10);
    const rest = blocked > sample.length ? ('\n…以及另外 ' + (blocked - sample.length) + ' 個') : '';
    const question =
      '有 ' + blocked + ' 個教材的檔案不在預設允許清單（PDF／Word／PowerPoint／圖片以外的類型，例如影片、音檔、壓縮檔、Excel）：\n\n' +
      (sample.length ? sample.join('\n') + rest + '\n\n' : '') +
      '要把它們也一起匯入嗎？\n\n' +
      '按「確定」= 立刻再匯入一次（含這些檔案），之後的匯入也會自動包含所有類型。\n' +
      '按「取消」= 維持現狀（只匯入 PDF／Word／PowerPoint／圖片）。\n\n' +
      '提醒：影片等大檔會花比較久，也會佔用雲端硬碟容量。';
    if (!await askOwnConfirm(question)) return null;
    rememberImportAllTypes();
    if (btn) btn.textContent = '匯入全部類型…';
    return await runImportOnce(true, btn);
  }

  async function importMaterials(){
    const btn = q('importHere');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '匯入中…'; }
    try {
      const allTypes = importAllTypesRemembered();
      let st = await runImportOnce(allTypes, btn);
      if (!st){ await tc6Alert('匯入仍在背景執行中，請稍後回到此頁查看「全部教材」'); return; }
      await tc6Alert(importSummary(st, allTypes));

      // 只在使用者還沒選過「全部類型」時詢問一次。
      if (!allTypes){
        const again = await askImportAllTypes(st, btn);
        if (again){ await tc6Alert(importSummary(again, true)); }
        else if (again === null && Number(st.disallowed || 0) > 0){ /* 使用者選擇維持現狀 */ }
      }
      loadFiles();
    } catch (e) {
      await tc6Alert('匯入失敗：' + (e && e.message ? e.message : e));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old; }
    }
  }
  function folderSet(){
    const set = new Set();
    folders.forEach(f => {
      const n = norm(f);
      if (n) set.add(n);
    });
    files.forEach(f => {
      const p = norm(f.folder || parent(f.path || ''));
      if (p) set.add(p);
    });
    return Array.from(set).sort((a,b) => a.localeCompare(b, 'zh-Hant'));
  }

  function childFolders(){
    const all = folderSet();
    const prefix = currentFolder ? currentFolder + '/' : '';
    const out = new Set();
    all.forEach(f => {
      if (!currentFolder) {
        const first = f.split('/')[0];
        if (first) out.add(first);
      } else if (f.startsWith(prefix)) {
        const rest = f.slice(prefix.length);
        const first = rest.split('/')[0];
        if (first) out.add(prefix + first);
      }
    });
    const needle = (q('search') ? q('search').value : '').trim().toLowerCase();
    return Array.from(out).filter(f => f !== currentFolder && (!needle || f.toLowerCase().includes(needle))).sort((a,b) => base(a).localeCompare(base(b), 'zh-Hant'));
  }

  function directFiles(){
    const needle = (q('search') ? q('search').value : '').trim().toLowerCase();
    let list = files.filter(f => norm(f.folder || parent(f.path || '')) === currentFolder);
    if (needle) {
      list = files.filter(f => ((f.path||'') + ' ' + (f.name||'') + ' ' + (f.folder||'')).toLowerCase().includes(needle));
    }
    list.sort(sortCompare);
    return list;
  }

  function renderNav(){
    const all = folderSet();
    if (q('navAll')) q('navAll').classList.toggle('active', currentFolder === '');
    if (q('folderNav')) {
      q('folderNav').innerHTML = all.slice(0, 60).map(f =>
        '<button type="button" class="' + (f === currentFolder ? 'active' : '') + '" data-folder="' + esc(f) + '" data-drop-folder="' + esc(f) + '">' + esc(base(f)) + '</button>'
      ).join('') || '<div class="small subfolder-empty">無子資料夾</div>';
    }
  }

  function renderBreadcrumb(){
    const parts = currentFolder ? currentFolder.split('/') : [];
    let acc = '', html = '<button type="button" data-folder="" data-drop-folder="">我的教材</button>';
    parts.forEach(part => {
      acc = acc ? acc + '/' + part : part;
      html += '<span>/</span><button type="button" data-folder="' + esc(acc) + '" data-drop-folder="' + esc(acc) + '">' + esc(part) + '</button>';
    });
    document.body.classList.toggle('drive-root', !currentFolder);
    if (q('breadcrumb')) q('breadcrumb').innerHTML = html;
    if (q('pageTitle')) q('pageTitle').textContent = currentFolder ? base(currentFolder) : '我的教材';
  }

  function renderStorage(){
    const used = files.reduce((s, f) => s + Number(f.size || 0), 0);
    const quota = quotaBytes;
    const p = quota ? Math.min(100, Math.round(used * 100 / quota)) : 0;
    if (q('storageBar')) q('storageBar').style.width = p + '%';
    const storageLabel = (listingTruncated ? '全站清單已截斷，已列檔案至少 ' : '全站已列檔案合計 ') + sizeLabel(used) + (quota ? '；上傳總額限制 ' + sizeLabel(quota) : '；未提供配額資訊');
    if (q('storageText')) q('storageText').textContent = storageLabel;
    if (q('mobileStorageText')) q('mobileStorageText').textContent = storageLabel;
  }

  function folderCard(f){
    return '<div class="folder-card' + (isSelected('folder', f) ? ' is-selected' : '') + '" data-open-folder="' + esc(f) + '" data-drop-folder="' + esc(f) + '" data-drag-kind="folder" data-drag-path="' + esc(f) + '" draggable="true">' +
      '<button type="button" class="drive-menu" aria-label="資料夾操作" aria-expanded="false">⋯</button>' +
      '<div class="folder-icon"></div>' +
      '<div class="folder-name">' + esc(base(f)) + '</div>' +
      '<div class="ops-tools">' + itemTools('folder', f) + '</div>' +
      '<button class="button danger folder-del" data-delete-folder="' + esc(f) + '" title="刪除資料夾">刪除</button>' +
    '</div>';
  }

  function fileCard(f){
    const e = ext(f);
    const isImg = IMAGE_PREVIEW_EXTS.includes(e);
    const name = f.name || f.path;
    // BADGE_INLINE_V1: 非圖片檔左側只放色塊縮圖，副檔名改以小標籤放在檔名欄內，
    // 不再用左側大格放徽章，徹底避免遮擋檔名。
    const thumb = isImg
      ? '<img class="file-thumb-img" src="' + pv(f.path) + '" alt="" loading="lazy" decoding="async">'
      : '<div class="file-thumb-ph" data-type="' + esc(e.slice(0,4)) + '"></div>';
    const chip = isImg ? '' : '<span class="file-chip">' + esc(e || 'FILE') + '</span>';
    return '<div class="file-card' + (isSelected('file', f.path) ? ' is-selected' : '') + '" data-drag-kind="file" data-drag-path="' + esc(f.path) + '" draggable="true">' +
      '<button type="button" class="drive-menu" aria-label="檔案操作" aria-expanded="false">⋯</button>' +
      '<div class="file-head" role="button" tabindex="0" aria-label="' + esc(name) + '">' +
        '<div class="file-thumb">' + thumb + '</div>' +
        '<div class="file-info">' + chip +
          '<div class="file-name">' + esc(name) + '</div>' +
          '<div class="file-meta">' + '<span class="file-date">' + esc(f.modified || '-') + ' ｜ </span>' + esc(f.size_label || sizeLabel(f.size)) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="file-actions">' +
        '<a class="button secondary download-link" href="' + dl(f.path) + '" download="' + esc(name) + '" data-download="' + esc(f.path) + '" data-size="' + Number(f.size || 0) + '" data-name="' + esc(name) + '">下載</a>' +
        (canPreview(e) ? '<button class="button secondary" data-preview="' + esc(f.path) + '">預覽</button>' : '') +
        '<button type="button" class="button secondary file-more-btn" data-more-toggle aria-expanded="false">更多</button>' +
      '</div>' +
      '<div class="file-more" hidden>' +
        '<button class="button secondary" data-share="' + esc(f.path) + '" title="分享">分享</button>' +
        itemTools('file', f.path) +
        '<button class="button danger remove-btn" data-delete-file="' + esc(f.path) + '" title="刪除檔案">刪除</button>' +
      '</div>' +
    '</div>';
  }

  function folderRow(f){
    return '<tr class="' + (isSelected('folder', f) ? 'is-selected' : '') + '" data-drop-folder="' + esc(f) + '" data-drag-kind="folder" data-drag-path="' + esc(f) + '" draggable="true">' +
      '<td>' + '<button type="button" class="button secondary btn-compact" data-folder="' + esc(f) + '">' + esc(base(f)) + '</button></td>' +
      '<td>' + esc(parent(f) || '我的教材') + '</td><td>-</td><td>資料夾</td>' +
      '<td>' + itemTools('folder', f) + ' <button class="button danger" data-delete-folder="' + esc(f) + '" title="刪除資料夾">刪除</button></td></tr>';
  }

  function fileRow(f){
    const name = f.name || f.path;
    return '<tr class="' + (isSelected('file', f.path) ? 'is-selected' : '') + '" data-drag-kind="file" data-drag-path="' + esc(f.path) + '" draggable="true">' +
      '<td><b>' + esc(name) + '</b></td>' +
      '<td>' + esc(f.folder || '我的教材') + '</td>' +
      '<td>' + esc(f.modified || '-') + '</td>' +
      '<td>' + esc(f.size_label || sizeLabel(f.size)) + '</td>' +
      '<td><a class="button secondary" href="' + dl(f.path) + '" download="' + esc(name) + '" data-download="' + esc(f.path) + '" data-size="' + Number(f.size || 0) + '" data-name="' + esc(name) + '">下載</a>' +
      (canPreview(ext(f)) ? ' <button class="button secondary" data-preview="' + esc(f.path) + '">預覽</button>' : '') +
      ' <button class="button secondary" data-share="' + esc(f.path) + '" title="分享">分享</button> ' +
      itemTools('file', f.path) +
      ' <button class="button danger" data-delete-file="' + esc(f.path) + '" title="刪除檔案">刪除</button></td></tr>';
  }

  function renderListTable(folds, fList){
    const tbody = q('listBody');
    if (!tbody) return;
    tbody.innerHTML = folds.map(folderRow).join('') + fList.map(fileRow).join('')
      || '<tr><td colspan="5" class="empty">目前資料夾為空</td></tr>';
    for(const row of tbody.querySelectorAll('tr[data-drag-path]')){
      const menu=document.createElement('button');
      menu.type='button';menu.className='drive-menu';menu.textContent='⋯';
      menu.setAttribute('aria-label',row.dataset.dragPath+' 的操作');
      menu.setAttribute('aria-expanded','false');
      row.lastElementChild.append(menu);
    }
  }

  function render(){
    renderNav();
    renderBreadcrumb();
    renderStorage();
    pruneSelection();

    const knownFolders = folderSet();
    const folderUnknown = !!currentFolder && !knownFolders.some(f => f === currentFolder || f.startsWith(currentFolder + '/'));
    const folds = childFolders();
    if (sort === 'name_desc') folds.reverse();
    const fList = directFiles();
    const searching = !!q('search').value.trim();
    if (searching) q('pageTitle').textContent = '搜尋結果';

    if (q('summary')) q('summary').textContent = '資料夾 ' + folds.length + ' 個 ｜ 檔案 ' + fList.length + ' 個';

    q('folderCount').textContent = folds.length + ' 個資料夾';
    if (q('folderSection')) q('folderSection').style.display = folds.length ? 'flex' : 'none';
    if (q('folderGrid')) q('folderGrid').innerHTML = folds.map(folderCard).join('');

    if (q('fileGrid')) {
      q('fileGrid').innerHTML = fList.length ? fList.map(fileCard).join('') : (searching && !folds.length ? '<div class="empty">找不到符合的教材或資料夾</div>' : !folds.length ? '<div class="empty">目前資料夾沒有教材檔案。請點擊「上傳檔案」或拖曳檔案至此。</div>' : '');
    }

    renderListTable(folds, fList);
    if (folderUnknown) {
      const message = listingTruncated ? '清單已截斷，無法確認此資料夾；請重新整理或返回上層。' : '找不到此資料夾，可能已移動或刪除。';
      if (q('fileGrid')) q('fileGrid').innerHTML = '<div class="empty">' + esc(message) + '</div>';
      if (q('listBody')) q('listBody').innerHTML = '<tr><td colspan="5" class="empty">' + esc(message) + '</td></tr>';
    }

    // MOBILE_VIEW_TOGGLE_V1（Phase 4.1.1）：手機原本被強制成格狀，導致「清單」鈕點了沒反應。
    // 改為完全尊重使用者的檢視選擇；手機的預設值在下面 view 初始化時設為 list。
    const isGrid = view === 'grid';
    if (q('fileGrid')) q('fileGrid').style.display = isGrid ? 'grid' : 'none';
    if (q('listTable')) q('listTable').classList.toggle('visible', !isGrid);
    if (q('gridView')) q('gridView').classList.toggle('active', isGrid);
    if (q('listView')) q('listView').classList.toggle('active', !isGrid);
  }

  matchMedia('(max-width:820px)').addEventListener('change', render);
  async function loadFiles(){
    q('fileGrid').setAttribute('aria-busy','true');
    q('refresh').setAttribute('aria-busy','true');
    try {
      const body = await api('/admin/api/files/list', { cache: 'no-store' });
      // PREVIEW_FETCH_ONCE_V1（fix52）：清單重新載入＝伺服器端內容可能已變動，
      // 前端快取的位元組不能再信任（同檔名覆蓋時會顯示舊內容）。
      previewCacheClear();
      isAdmin = !!body.is_admin;
      files = (body.files || []).map(f => typeof f === 'string' ? { path: f, name: f } : f);
      folders = body.folders || [];
      listingTruncated = !!body.truncated;
      quotaBytes = Number(body.max_total_size_mb || 0) * 1024 * 1024;
      // CLOUD_LIST_CACHE_SINGLE_SCAN_V1：超過 5000 項時後端截斷，提醒使用者列表不完整。
      if (body.truncated) {
        toast('教材超過 ' + (body.max_list_entries || 5000) + ' 項，僅顯示部分列表', false);
      }
      render();
    } catch(e) {
      toast(e.message || '讀取教材失敗', false);
      q('summary').textContent='無法更新教材清單，請稍後重新整理';
      if (q('fileGrid')) q('fileGrid').innerHTML = '<div class="empty">讀取教材失敗：' + esc(e.message || e) + '</div>';
    } finally {
      q('fileGrid').removeAttribute('aria-busy');
      q('refresh').removeAttribute('aria-busy');
    }
  }

  function setFolder(f){
    currentFolder = norm(f);
    document.body.classList.remove('drive-searching');
    q('driveFind').setAttribute('aria-expanded','false');
    if (q('search')) q('search').value = '';
    const u = new URL(location.href);
    if (currentFolder) u.searchParams.set('folder', currentFolder);
    else u.searchParams.delete('folder');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
    render();
  }

  async function mkdir(){
    const name = await askOwnPrompt('請輸入新資料夾名稱：');
    if (!name) return;
    let path = norm(name);
    if (!path) return;
    if (currentFolder && !path.includes('/')) path = currentFolder + '/' + path;
    try {
      const b = await api('/admin/api/files/mkdir', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path })
      });
      currentFolder = norm(b.path || path);
      toast('資料夾建立成功');
      await loadFiles();
    } catch(e) {
      toast(e.message || '建立資料夾失敗', false);
    }
  }

  function showProgress(p, t){
    if (q('uploadProgress')) q('uploadProgress').classList.add('visible');
    if (q('uploadProgressBar')) q('uploadProgressBar').style.width = Math.max(0, Math.min(100, p || 0)) + '%';
    if (q('uploadProgressText')) q('uploadProgressText').textContent = t || '';
  }

  function hideProgress(delay){
    setTimeout(() => {
      if (q('uploadProgress')) q('uploadProgress').classList.remove('visible');
      if (q('uploadProgressText')) q('uploadProgressText').style.color = '';
    }, delay || 1600);
  }
  function progressError(t){
    if (q('uploadProgress')) q('uploadProgress').classList.add('visible');
    if (q('uploadProgressText')) q('uploadProgressText').style.color = 'var(--bad,#b42318)';
    if (q('uploadProgressText')) q('uploadProgressText').textContent = t || '';
    if (q('uploadProgressBar')) q('uploadProgressBar').style.width = '0%';
  }

  // UPLOAD_DESKTOP_FIX_V1（fix50）：電腦版「選了檔案卻完全沒動靜」強化。
  //
  // 症狀：/admin/files 桌面版點「上傳檔案」→ 選檔視窗有開、選完之後沒有任何反應
  //       （進度列沒出現、console 沒有紅字），同一支手機版卻正常。
  // 由於桌面與手機共用同一個 <input id="fileInput">、同一個 onchange，
  // 唯一能造成「完全安靜」的位置就是「change 事件沒有回到我們的處理函式」。
  // 因此這裡不再假設事件一定會到，改成：
  //   1) 所有入口（工具列／側欄選單／手機底部列／拖放區點擊）統一走 pickFiles()。
  //   2) pickFiles() 開檔前先 armUploadWatch()：開檔後 60 秒內每 700ms 檢查一次
  //      fileInput.files；只要「有檔案但 change 沒來」，就自動接手直接上傳。
  //   3) 以「檔名|大小|修改時間」簽章去重，change 與 watchdog 不會重複上傳同一批。
  //   4) 選到檔案立刻顯示進度列＋toast，之後不會再出現「選完看起來像沒反應」的狀態。
  //   5) 失敗訊息一律經過 uploadStatusMessage()，把 401/403/413/429/5xx 講成人話，
  //      並把伺服器回的 error 原文一起顯示，方便回報。
  let _pickWatchTimer = 0;
  let _pickArmedAt = 0;
  let _pickSig = '';
  let _uploading = false;

  function filesSig(fileList){
    try {
      return Array.prototype.map.call(fileList || [], f => [f.name, f.size, f.lastModified].join('|')).join('§');
    } catch(_) { return ''; }
  }

  function armUploadWatch(){
    _pickArmedAt = Date.now();
    _pickSig = '';
    if (_pickWatchTimer) return;
    _pickWatchTimer = setInterval(() => {
      if (Date.now() - _pickArmedAt > 60000) {
        clearInterval(_pickWatchTimer);
        _pickWatchTimer = 0;
        return;
      }
      const inp = q('fileInput');
      if (!inp || !inp.files || !inp.files.length) return;
      const sig = filesSig(inp.files);
      if (!sig || sig === _pickSig) return; // change 已經處理過這一批
      _pickSig = sig;
      console.info('[upload] change 事件未觸發，watchdog 接手：' + inp.files.length + ' 個檔案');
      uploadFiles(inp.files);
    }, 700);
  }

  // 唯一的上傳入口：開選檔視窗。桌面／手機／拖放區點擊都走這裡。
  function pickFiles(){
    const inp = q('fileInput');
    if (!inp) {
      progressError('找不到上傳欄位，請重新整理頁面後再試');
      hideProgress(8000);
      return;
    }
    armUploadWatch();
    try { inp.value = ''; } catch(_) {}
    try {
      inp.click();
    } catch(e) {
      const msg = (e && e.message) ? e.message : String(e);
      progressError('無法開啟選檔視窗：' + msg);
      hideProgress(8000);
      toast('無法開啟選檔視窗：' + msg, false);
    }
  }

  // UPLOAD_STATUS_MESSAGE_V1（fix50）：把 HTTP 狀態碼翻成看得懂的說明。
  function uploadStatusMessage(status, body){
    const server = body && body.error ? String(body.error) : '';
    const map = {
      400: '伺服器不接受這次上傳（請求內容不合法）',
      401: '登入狀態已過期，請重新整理頁面後再試',
      403: '瀏覽器阻擋了這次上傳（來源驗證失敗），請用同一個網域重新整理後再試',
      404: '找不到上傳端點（伺服器版本可能過舊，請重新部署）',
      408: '伺服器等不到上傳資料（連線太慢或中途斷線）',
      413: '超過硬碟總容量（或外層反向代理的大小上限）',
      429: '已有其他檔案正在上傳，請稍後再試',
      500: '伺服器內部錯誤',
      502: '伺服器暫時無法處理（可能正在重新啟動）',
      503: '伺服器忙碌中或儲存空間不足',
      504: '伺服器回應逾時'
    };
    const friendly = map[status] || '';
    if (server && friendly) return 'HTTP ' + status + '（' + friendly + '）：' + server;
    if (server) return 'HTTP ' + status + '：' + server;
    return 'HTTP ' + status + (friendly ? '（' + friendly + '）' : '');
  }

  // 回報問題時可在 console 打 __TRON_UPLOAD_DIAG() 看目前狀態。
  window.__TRON_UPLOAD_DIAG = function(){
    const inp = q('fileInput');
    return {
      build: 'UPLOAD_DESKTOP_FIX_V1',
      endpoint: '/admin/api/files/upload',
      hasInput: !!inp,
      multiple: !!inp && inp.multiple === true,
      pickedFiles: (inp && inp.files) ? inp.files.length : 0,
      watchActive: !!_pickWatchTimer,
      lastSig: _pickSig,
      uploading: _uploading,
      // UPLOAD_PARALLEL_V1（fix61）：目前一次送幾個檔案（與後端
      // MATERIAL_UPLOAD_CONCURRENCY 對齊）；回報「上傳卡住」時先看這個數字。
      parallel: UPLOAD_PARALLEL,
      online: navigator.onLine !== false,
      // UPLOAD_NO_FILE_CAP_V1（fix54）：單檔不限大小，只受硬碟總容量限制。
      maxBytes: null,
      maxTotalBytes: 10 * 1024 * 1024 * 1024
    };
  };

  // UPLOAD_QUEUE_SPEED_V1（fix51）：上傳佇列、即時速度與預估剩餘時間。
  //
  // 這一版把「一次一個檔案、任一檔失敗就整批停住」換成真正的佇列：
  //   1. 每個檔案一列，各自顯示進度、已傳／總量、速度（EMA 平滑）與預估剩餘時間；
  //      最上面另有整批的百分比、總速度與總預估。
  //   2. 429（伺服器同時只收 3 條上傳，配額以保留量守住）與 5xx、網路中斷
  //      會自動重試（0.9s／1.8s／3.6s 退避，最多 3 次），不再立刻判死。
  //   3. 單一檔案失敗不再中斷整批——舊版會 throw，後面還沒送的檔案就那樣消失。
  //   4. 失敗的檔案在列表下方集中成「重試失敗的檔案」一鍵重送。
  const UPLOAD_RETRY_LIMIT = 3;
  const UPLOAD_RETRY_BASE_MS = 900;
  // UPLOAD_PARALLEL_V1（fix61）：伺服器端同時可收 3 條上傳（10 GiB 配額改以「保留量」
  // 守住，不再靠序列化），前端就用 3 個 worker 把佇列送出去——選三個大檔的總時間
  // 從「相加」變成「取最慢的那個」。上限與後端 MATERIAL_UPLOAD_CONCURRENCY 對齊。
  const UPLOAD_PARALLEL = 3;

  let _uploadRows = [];
  // 進度事件的節流時間戳：事件可能每秒數十次，逐次重建 DOM 會拖慢上傳本身。
  let _uqLastPaint = 0;

  function fmtEta(seconds){
    if (!isFinite(seconds) || seconds <= 0) return '';
    if (seconds < 60) return Math.ceil(seconds) + ' 秒';
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return s ? (m + ' 分 ' + s + ' 秒') : (m + ' 分');
  }

  function renderUploadQueue(){
    const box = q('uploadQueue');
    if (!box) return;
    if (!_uploadRows.length) { setHTMLSafe(box, ''); return; }
    const rows = _uploadRows.map(r => {
      const total = r.total || (r.file && r.file.size) || 0;
      const sent = Math.min(r.sent || 0, total);
      const pct = total ? Math.min(100, Math.round(sent * 100 / total)) : (r.status === 'done' ? 100 : 0);
      let meta;
      if (r.status === 'done') {
        meta = sizeLabel(total) + ' · 完成 ✓';
      } else if (r.status === 'failed') {
        meta = '✕ ' + esc(r.error || '上傳失敗');
      } else if (r.status === 'waiting') {
        meta = (r.attempts > 1) ? ('等待重試（第 ' + r.attempts + ' 次）') : '等待中…';
      } else {
        const speed = r.speed > 0 ? ' · ' + sizeLabel(r.speed) + '/s' : '';
        const eta = r.eta > 0 ? ' · 剩 ' + fmtEta(r.eta) : '';
        meta = pct + '% · ' + sizeLabel(sent) + '/' + sizeLabel(total) + speed + eta;
      }
      const cls = r.status === 'done' ? ' done' : (r.status === 'failed' ? ' failed' : '');
      return '<div class="uq-row' + cls + '">'
        + '<div class="uq-name">' + esc(r.file.name) + '</div>'
        + '<div class="uq-meta">' + meta + '</div>'
        + '<div class="uq-track"><span class="uq-fill" style="width:' + pct + '%"></span></div>'
        + '</div>';
    }).join('');
    const failed = _uploadRows.filter(r => r.status === 'failed').length;
    const retry = (!_uploading && failed > 0)
      ? '<div class="uq-actions"><button type="button" class="button secondary" data-uq-retry="1">重試失敗的檔案（' + failed + '）</button></div>'
      : '';
    setHTMLSafe(box, rows + retry);
  }

  // 整批的進度：總百分比、總速度、預估剩餘時間。
  function uploadAggregate(){
    const totalBytes = _uploadRows.reduce((s, r) => s + (r.total || (r.file && r.file.size) || 0), 0);
    const sentBytes = _uploadRows.reduce((s, r) => s + Math.min(r.sent || 0, r.total || (r.file && r.file.size) || 0), 0);
    const done = _uploadRows.filter(r => r.status === 'done').length;
    const failed = _uploadRows.filter(r => r.status === 'failed').length;
    const actives = _uploadRows.filter(r => r.status === 'uploading');
    const active = actives[0];
    const speed = _uploadRows.reduce((s, r) => s + (r.status === 'uploading' ? (r.speed || 0) : 0), 0);
    const pct = totalBytes ? Math.min(100, Math.round(sentBytes * 100 / totalBytes)) : 0;
    const idx = Math.min(_uploadRows.length, done + failed + actives.length);
    let text = '上傳中 ' + idx + '/' + _uploadRows.length;
    // UPLOAD_PARALLEL_V1（fix61）：一次可能有三個檔在同一時間跑，講「並行 N 個」比
    // 只報第一個檔名誠實；只有一個在跑時仍然顯示檔名（原本的行為）。
    if (actives.length > 1) text = '並行上傳 ' + actives.length + ' 個檔案（' + idx + '/' + _uploadRows.length + '）';
    else if (active) text = '上傳 ' + active.file.name + '（' + idx + '/' + _uploadRows.length + '）';
    if (speed > 0) {
      text += ' · ' + sizeLabel(speed) + '/s';
      const eta = (totalBytes - sentBytes) / speed;
      if (eta > 0) text += ' · 預估剩 ' + fmtEta(eta);
    }
    if (q('uploadProgressText')) q('uploadProgressText').textContent = text;
    if (q('uploadProgressBar')) q('uploadProgressBar').style.width = pct + '%';
    return { pct, done, failed };
  }

  function uploadFileOnce(row, index, total){
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      uploadOne(row.file, index, total, row.file.name, (loaded, tot) => {
        row.status = 'uploading';
        row.sent = loaded;
        if (tot) row.total = tot;
        const secs = (Date.now() - startedAt) / 1000;
        if (secs > 0.2) {
          const instant = loaded / secs;
          row.speed = row.speed > 0 ? (row.speed * 0.6 + instant * 0.4) : instant;
          const left = (row.total || row.file.size) - loaded;
          row.eta = row.speed > 0 ? Math.max(0, left / row.speed) : 0;
        }
        if (Date.now() - _uqLastPaint >= 120) {
          _uqLastPaint = Date.now();
          renderUploadQueue();
          uploadAggregate();
        }
      }, row.folder).then(resolve, reject);
    });
  }

  // 一個檔案（含自動重試）。回傳 true＝成功。
  async function uploadRowWithRetry(row, index, total){
    for (let attempt = 1; attempt <= UPLOAD_RETRY_LIMIT; attempt++) {
      row.attempts = attempt;
      row.status = 'uploading';
      row.error = '';
      row.sent = 0;
      row.speed = 0;
      row.eta = 0;
      renderUploadQueue();
      try {
        await uploadFileOnce(row, index, total);
        row.status = 'done';
        row.sent = row.total || row.file.size;
        renderUploadQueue();
        uploadAggregate();
        return true;
      } catch(e) {
        const msg = (e && e.message) ? e.message : String(e);
        // 429＝伺服器正在處理另一個檔案（一次只收一個，才守得住 10 GB 配額）；
        // 5xx 與連線中斷也可能只是一時，都值得再試。
        const retryable = /HTTP (429|5\d\d)/.test(msg) || /網路連線中斷/.test(msg);
        if (retryable && attempt < UPLOAD_RETRY_LIMIT) {
          row.status = 'waiting';
          row.error = '';
          renderUploadQueue();
          await new Promise(r => setTimeout(r, UPLOAD_RETRY_BASE_MS * Math.pow(2, attempt - 1)));
          continue;
        }
        row.status = 'failed';
        row.error = msg;
        renderUploadQueue();
        uploadAggregate();
        return false;
      }
    }
    return false;
  }

  // 送完 pending：UPLOAD_PARALLEL 條並行（伺服器端同時收 3 條，超過會回 429 並自動退避）。
  // 每個 worker 從共用索引取下一件，所以「有人失敗」不會拖住其他還在排隊的檔案。
  async function runUploadQueue(pending, label){
    if (_uploading) return pending.length;
    _uploading = true;
    if (_pickWatchTimer) { clearInterval(_pickWatchTimer); _pickWatchTimer = 0; }
    showProgress(0, label);
    renderUploadQueue();
    uploadAggregate();
    let failedNow = 0;
    let next = 0;
    const worker = async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= pending.length) return;
        const ok = await uploadRowWithRetry(pending[index], index + 1, pending.length);
        if (!ok) failedNow++;
        uploadAggregate();
      }
    };
    try {
      const workers = [];
      const slots = Math.min(UPLOAD_PARALLEL, pending.length);
      for (let i = 0; i < slots; i++) workers.push(worker());
      await Promise.all(workers);
    } finally {
      _uploading = false;
      // UPLOAD_DESKTOP_FIX_V1（fix50）：不論成功失敗都要解鎖，否則之後選檔會被擋。
      renderUploadQueue();
      uploadAggregate();
    }
    return failedNow;
  }

  function uploadOne(file, i, total, displayName, onProgress, folder){
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      fd.append('folder', folder === undefined ? currentFolder : folder);
      // UPLOAD_ANY_TYPE_V1（fix39）：原檔名原樣送出（後端不再判斷格式、也不改名）
      fd.append('file', file, displayName || file.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/admin/api/files/upload', true);
      xhr.withCredentials = true;
      xhr.upload.onprogress = ev => {
        if (onProgress) {
          onProgress(ev.loaded, ev.lengthComputable ? ev.total : (file.size || 0));
          return;
        }
        if (ev.lengthComputable) {
          showProgress(ev.loaded / ev.total * 100, '上傳 ' + i + '/' + total + '：' + file.name + ' (' + Math.round(ev.loaded / ev.total * 100) + '%)');
        } else {
          showProgress(30, '上傳 ' + i + '/' + total + '：' + file.name);
        }
      };
      xhr.onerror = () => {
        console.warn('[upload] 網路錯誤', { name: file.name, size: file.size });
        reject(new Error('網路連線中斷（訊號不穩或連線被中斷；大檔案請確認連線穩定後再試）'));
      };
      xhr.onabort = () => reject(new Error('上傳已取消'));
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText || '{}'); } catch(_) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          console.info('[upload] 成功', { name: file.name, status: xhr.status });
          resolve(body);
          return;
        }
        // UPLOAD_STATUS_MESSAGE_V1（fix50）：不再只顯示「HTTP 500」這種看不懂的字。
        const msg = uploadStatusMessage(xhr.status, body);
        console.warn('[upload] 失敗', { name: file.name, status: xhr.status, body: String(xhr.responseText || '').slice(0, 300) });
        reject(new Error(msg));
      };
      showProgress(0, '準備上傳 ' + i + '/' + total + '：' + file.name);
      xhr.send(fd);
    });
  }

  // UPLOAD_ROBUST_V1: 上傳流程強化（手機白畫面/沒上傳修復）
  // 1) 立即清空 fileInput——失敗後重選同一個檔案仍會觸發 change
  // 2) 錯誤訊息停留在進度條 8 秒並標紅，不再一閃即逝
  //（舊版還有一條「用戶端預先檢查 50 MB 上限」與 `UPLOAD_MAX_BYTES` 常數，
  //  UPLOAD_NO_FILE_CAP_V1（fix54）之後已移除：教材單檔不限大小，容量由伺服器
  //  在收檔迴圈裡逐片段檢查硬碟總量。）
  // UPLOAD_ANY_TYPE_V1（fix39）：不再有格式白名單，也不再做「無副檔名就依 MIME
  // 補副檔名」的改名行為——送出的檔名與使用者選的完全一致。伺服器同樣不檢查
  // 副檔名，只檢查檔名安全性（長度／路徑字元）與硬碟總容量。
  async function uploadFiles(fileList){
    // UPLOAD_DESKTOP_FIX_V1（fix50）：讀不到檔案也要講話，不再安靜結束。
    let arr = [];
    try { arr = Array.from(fileList || []); } catch(e) {
      progressError('無法讀取選取的檔案：' + ((e && e.message) ? e.message : e));
      hideProgress(8000);
      return;
    }
    if (!arr.length) return;
    if (_uploading) { toast('已有檔案正在上傳，請等它跑完再選', false); return; }
    if (q('fileInput')) q('fileInput').value = '';
    // UPLOAD_NO_FILE_CAP_V1（fix54）：不做格式預檢，也不做大小預檢——多大的檔案都
    // 直接送。能不能收下由伺服器依「硬碟總容量」逐片段決定（超過會回 413 並附原因）。
    const will = arr;
    // UPLOAD_FOLDER_PIN_V2: 每個項目記下「選檔當下」的資料夾；重試或切換資料夾後重試，仍上傳到原資料夾。
    _uploadRows = will.map(f => ({ file: f, folder: currentFolder, sent: 0, total: f.size, speed: 0, eta: 0, attempts: 0, status: 'waiting', error: '' }));
    // UPLOAD_DESKTOP_FIX_V1（fix50）：選到檔案就立刻顯示進度列與提示——
    // 之後不可能再出現「選完檔案卻看起來完全沒反應」的狀態。
    if (_pickWatchTimer) { clearInterval(_pickWatchTimer); _pickWatchTimer = 0; }
    showProgress(0, '已選擇 ' + _uploadRows.length + ' 個檔案，開始上傳…');
    toast('開始上傳 ' + _uploadRows.length + ' 個檔案…');
    try {
      const failed = await runUploadQueue(_uploadRows.slice(), '已選擇 ' + _uploadRows.length + ' 個檔案，開始上傳…');
      if (!failed) {
        if (q('uploadProgressText')) q('uploadProgressText').style.color = '';
        showProgress(100, '所有檔案上傳完成！');
        toast('教材上傳完成');
        hideProgress();
      } else {
        progressError('上傳失敗 ' + failed + ' 個檔案（可點下方「重試失敗的檔案」）');
        toast('上傳失敗：' + _uploadRows.filter(r => r.status === 'failed').map(r => r.file.name).join('、'), false);
      }
      await loadFiles();
    } catch(e) {
      progressError('上傳失敗：' + (e.message || e));
      toast('上傳失敗：' + (e.message || e), false);
      hideProgress(8000);
    }
  }

  function retryFailedUploads(){
    if (_uploading) { toast('還有檔案正在上傳，請稍等', false); return; }
    const failed = _uploadRows.filter(r => r.status === 'failed');
    if (!failed.length) return;
    toast('重試 ' + failed.length + ' 個檔案…');
    if (q('uploadProgressText')) q('uploadProgressText').style.color = '';
    (async () => {
      try {
        const still = await runUploadQueue(failed, '重試 ' + failed.length + ' 個檔案…');
        if (!still) {
          showProgress(100, '所有檔案上傳完成！');
          toast('教材上傳完成');
          hideProgress();
        } else {
          progressError('仍有 ' + still + ' 個檔案上傳失敗');
        }
        await loadFiles();
      } catch(e) {
        progressError('重試失敗：' + (e.message || e));
      }
    })();
  }

  async function delFile(path){
    if (!await askOwnConfirm('確定刪除檔案？\n' + path)) return;
    try {
      await api('/admin/api/files/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path })
      });
      toast('檔案已刪除');
      await loadFiles();
    } catch(e) {
      toast(e.message || '刪除檔案失敗', false);
    }
  }

  async function delFolder(path){
    if (!await askOwnConfirm('確定刪除資料夾及其所有內容？\n' + path)) return;
    try {
      await api('/admin/api/files/rmdir', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path })
      });
      if (currentFolder === path || currentFolder.startsWith(path + '/')) currentFolder = '';
      toast('資料夾已刪除');
      await loadFiles();
    } catch(e) {
      toast(e.message || '刪除資料夾失敗', false);
    }
  }


  // PREVIEW_LOG_V1: 把前端預覽/解析錯誤回報到後台日誌（fire-and-forget），
  // 讓管理者在 Pterodactyl console 看到「哪個檔、哪一步、什麼錯」。
  function reportPreview(path, ext, stage, msg){
    try {
      fetch('/admin/api/files/preview-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stage: stage }),
        cache: 'no-store'
      }).catch(function(){});
    } catch(_) {}
  }

  // ===== PREVIEW_FAST_V1（fix52）：預覽載入加速 =====
  // 目標：從點「預覽」到看到內容之間，不再做重複的事。
  //   ① previewBytes()：同一份教材的位元組只抓一次（前端快取＋後端 ETag 304）
  //   ② 下載時顯示百分比（有 Content-Length 時），大檔不再看起來像卡住
  //   ③ PDF 先畫第一頁（立刻有內容），其餘頁在背景以有限並行補齊
  //   ④ 關閉彈窗時取消未完成的渲染／下載，並釋放 PDF 文件與畫布
  //   ⑤ 滑過「預覽」按鈕就先暖引擎、預抓位元組（真的點下去幾乎立即出現）
  //   ⑥ 判斷「這是不是 PDF」改用 Range 抓前 8 bytes，不為了嗅探下載整檔
  const PREVIEW_BYTES_MAX = 24 * 1024 * 1024; // 超過此大小不快取（不佔記憶體）
  const PREVIEW_CACHE_MAX = 6;                // 最多保留 6 份位元組
  const PDF_RENDER_CONCURRENCY = 2;           // 首頁之外的並行渲染頁數
  // MATERIALS_MOBILE_V1（fix57）：手機版預覽（與公告附件預覽 fix56 同一套做法）。
  //   · 手機的裝置像素比常是 3 → 一頁 A4 畫布 ~8 MB，十幾頁就讓 iOS 重新載入整頁
  //   · 長講義先畫前幾頁就好，其餘捲到附近才畫（桌機完全不受影響）
  const PDF_RATIO_MAX_MOBILE = 2;             // 窄螢幕畫布倍率上限
  const PDF_EAGER_PAGES_MOBILE = 3;           // 窄螢幕先畫幾頁
  const PDF_LAZY_MARGIN = '700px 0px';        // 捲到距頁面多近就開始畫
  function previewNarrow(){
    return !!(window.matchMedia && window.matchMedia('(max-width:820px)').matches);
  }
  const PREVIEW_PREWARM_MS = 120;             // 滑過按鈕後多久才真的暖機
  const PREVIEW_RANGE_SNIFF_MIN = 3 * 1024 * 1024; // 大於此大小才用 Range 嗅探
  var _previewCache = [];        // [{ path, bytes }]，最近用過的排最後
  var _previewInflight = {};     // path -> { promise, listeners }：同檔只抓一次
  var _previewXhrs = [];         // 進行中的位元組下載（關閉時 abort）
  var _previewPdfTasks = [];     // 進行中的 PDF 頁面渲染（關閉時 cancel）
  var _previewPdf = null;        // 目前開啟中的 PDF 文件（關閉時 destroy）
  // MATERIALS_MOBILE_V1（fix57）：PDF 版面狀態（頁碼／翻頁／延遲渲染／轉向重畫）
  var _previewPdfWrap = null;    // 目前的 .tron-pdf 容器
  var _previewPdfSlots = [];     // 每頁一個插槽（頁碼／翻頁／延遲渲染都看這個）
  var _previewPdfWidth = 0;      // 目前畫的目標寬度（轉向後寬度差太多就重畫）
  var _previewPdfCur = 1;        // 目前看到第幾頁
  var _previewPdfObserver = null;// 延遲渲染用（捲到附近才畫那一頁）
  var _previewPdfBytes = null;   // 這一份的位元組（轉向重畫用，不重新下載）
  var _previewPdfTick = false;   // 捲動事件節流
  var _previewReflowTimer = null;// 轉向／改大小的去抖動
  var _previewToken = 0;         // 換檔／關閉就 +1，舊的非同步工作看到不同值即停手
  var _pdfWorkerReady = false;   // workerSrc 只需設定一次
  var _previewWarmTimer = null;
  var _previewWarmed = {};

  function previewCancelled(mine){ return mine !== _previewToken; }

  function previewCacheGet(path){
    for (let i = 0; i < _previewCache.length; i++){
      if (_previewCache[i].path === path){
        const hit = _previewCache.splice(i, 1)[0]; // 移到最後＝最近使用
        _previewCache.push(hit);
        return hit.bytes;
      }
    }
    return null;
  }
  function previewCacheDrop(path){
    _previewCache = _previewCache.filter(x => x.path !== path);
  }
  function previewCachePut(path, bytes){
    previewCacheDrop(path);
    if (!bytes || !bytes.length || bytes.length > PREVIEW_BYTES_MAX) return;
    _previewCache.push({ path: path, bytes: bytes });
    while (_previewCache.length > PREVIEW_CACHE_MAX) _previewCache.shift();
  }
  // FILE_LIST_REFRESH 時清快取：清單重讀代表伺服器端可能已被上傳／刪除改動，
  // 不能讓舊位元組留在前端（同檔名覆蓋就會看到舊內容）。
  function previewCacheClear(){ _previewCache = []; }

  // PREVIEW_FETCH_ONCE_V1（fix52）：取得預覽位元組的唯一入口。
  //   - 快取命中：同步回傳，完全不碰網路（重開同一份教材幾乎立即出現）。
  //   - 同檔同時被兩個地方要求（例如暖機＋真的點下去）：共用同一個下載。
  //   - 用 XHR 而非 fetch，是為了在長檔下載時拿到 lengthComputable 的進度。
  //   - 不快取超過 PREVIEW_BYTES_MAX 的檔案，避免手機記憶體被撐爆。
  function fetchPreviewBytes(path, onProgress){
    const cached = previewCacheGet(path);
    if (cached){
      if (onProgress) onProgress(cached.length, cached.length);
      return Promise.resolve(cached);
    }
    const job = _previewInflight[path];
    if (job){
      if (onProgress) job.listeners.push(onProgress);
      return job.promise;
    }
    const next = { listeners: onProgress ? [onProgress] : [], promise: null };
    next.promise = new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      _previewXhrs.push(xhr);
      const done = () => { _previewXhrs = _previewXhrs.filter(x => x !== xhr); };
      xhr.open('GET', pv(path), true);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = ev => {
        if (!ev || !ev.lengthComputable) return;
        next.listeners.forEach(fn => { try { fn(ev.loaded, ev.total); } catch(_) {} });
      };
      xhr.onload = () => {
        done();
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response){
          const bytes = new Uint8Array(xhr.response);
          previewCachePut(path, bytes);
          resolve(bytes);
        } else {
          reject(new Error('http ' + xhr.status));
        }
      };
      xhr.onerror = () => { done(); reject(new Error('network error')); };
      xhr.onabort = () => { done(); reject(new Error('aborted')); };
      xhr.send();
    }).then(bytes => { delete _previewInflight[path]; return bytes; },
            err => { delete _previewInflight[path]; throw err; });
    _previewInflight[path] = next;
    return next.promise;
  }

  // PREVIEW_CANCEL_V1（fix52）：換檔案時讓前一個還在跑的工作停手（不 abort 下載，
  // 讓暖機／進行中的位元組繼續完成並進快取——下一個畫面多半就是它）。
  function invalidatePreviewWork(){
    _previewToken++;
    _previewPdfTasks.forEach(task => { try { task.cancel(); } catch(_) {} });
    _previewPdfTasks = [];
    if (_previewPdf){ try { _previewPdf.destroy(); } catch(_){} _previewPdf = null; }
    // MATERIALS_MOBILE_V1（fix57）：版面狀態一起收乾淨（延遲渲染的觀察者、捲動監聽、
    // 轉向重畫用的位元組），否則關掉彈窗後還留著工作與記憶體。
    if (_previewPdfObserver){ try { _previewPdfObserver.disconnect(); } catch(_) {} _previewPdfObserver = null; }
    if (_previewPdfWrap){ try { _previewPdfWrap.removeEventListener('scroll', pdfOnScroll); } catch(_) {} }
    _previewPdfWrap = null;
    _previewPdfSlots = [];
    _previewPdfWidth = 0;
    _previewPdfCur = 1;
    _previewPdfBytes = null;
  }
  // 關閉彈窗：連下載一起停，並釋放畫布（大檔的 canvas 可能佔數百 MB）。
  function closePreviewTasks(){
    invalidatePreviewWork();
    _previewXhrs.forEach(xhr => { try { xhr.abort(); } catch(_) {} });
    _previewXhrs = [];
    _previewInflight = {};
    const body = q('previewBody');
    if (body) { body.innerHTML = ''; body.classList.remove('pdf-active'); }
  }

  function isPdfBytes(bytes){
    return !!bytes && bytes.length > 4 &&
      bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
  }

  // PREVIEW_SNIFF_RANGE_V1（fix52）：只用 Range 抓前 8 bytes 判斷「實際內容是不是
  // PDF」（後端支援 206／Accept-Ranges，見 fix51）。舊版 .doc/.ppt/.xls 因此不必先
  // 下載整份才發現「其實是 PDF」或「該交給 Office Online」。
  // 若伺服器／代理忽略 Range 而回整份，剛好可以放進快取，不算白抓。
  async function previewLooksLikePdf(path, size, forceRange){
    // 小檔（≤ 3 MB）且後續一定會用到整份內容時：直接抓整份並放進快取，少一次往返；
    // 舊版 Office（forceRange）之後不會用到內容，一律只用 Range 抓前 8 bytes。
    if (!forceRange && size && size <= PREVIEW_RANGE_SNIFF_MIN){
      try { return isPdfBytes(await fetchPreviewBytes(path)); } catch(_) { return false; }
    }
    try {
      const res = await fetch(pv(path), { headers: { 'Range': 'bytes=0-7' } });
      if (res.ok){
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (res.status === 200) previewCachePut(path, bytes);
        return isPdfBytes(bytes);
      }
    } catch(_) {}
    try { return isPdfBytes(await fetchPreviewBytes(path)); } catch(_) { return false; }
  }

  // PREVIEW_WARM_LIBS_V1（fix52）：先按需載入引擎（載入失敗不影響流程，真的要用時
  // 會再抓一次並依原邏輯顯示錯誤）。
  function ensurePreviewLib(name){
    try {
      if (!window.__tronEnsureFileLib) return Promise.resolve();
      const p = window.__tronEnsureFileLib(name);
      return p && p.catch ? p.catch(() => {}) : Promise.resolve(p);
    } catch(_) { return Promise.resolve(); }
  }

  // PREVIEW_PREWARM_V1（fix52）：滑鼠停在同一顆「預覽」按鈕上才暖機，避免滑過清單
  // 就一直抓檔。PDF → 暖引擎＋預抓位元組；Office → 暖本機解析引擎。
  function prewarmPreview(path){
    if (!path || _previewWarmed[path]) return;
    clearTimeout(_previewWarmTimer);
    _previewWarmTimer = setTimeout(() => {
      if (_previewWarmed[path]) return;
      _previewWarmed[path] = true;
      const f = files.find(x => x.path === path) || { path: path };
      const e = ext(f);
      if (e === 'pdf') { ensurePreviewLib('pdf'); fetchPreviewBytes(path).catch(() => {}); }
      else if (OFFICE_PREVIEW_EXTS.includes(e) || LEGACY_OFFICE_EXTS.includes(e)) ensurePreviewLib('office');
    }, PREVIEW_PREWARM_MS);
  }

  // PREVIEW_WARM_IDLE_V1（fix52）：進頁面後在閒置時把兩種引擎準備好，第一次點預覽
  // 不必等引擎下載。省流量模式或 2G 連線時不暖機。
  // PREVIEW_WARM_SKIP_MOBILE_V1：手機／減少動態效果也不預載 ~1MB PDF.js。
  function schedulePreviewWarmup(){
    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ''))) return;
      if (document.documentElement.getAttribute('data-motion') === 'reduced') return;
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      if (window.matchMedia && (matchMedia('(max-width: 700px)').matches || matchMedia('(hover: none) and (pointer: coarse)').matches)) return;
    } catch(_) {}
    const run = () => { ensurePreviewLib('pdf'); ensurePreviewLib('office'); };
    setTimeout(() => {
      if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 3000 });
      else run();
    }, 1200);
  }

  // OFFICE_ONLINE_V1: OneDrive 同款。向後端索取「限時簽章公開連結」包成的
  // Office Online 嵌入 URL，用 <iframe> 顯示。微軟伺服器會自行抓取該連結。
  // 用於本機無法解析的舊版 .doc/.ppt/.xls。失敗時給明確訊息＋下載。
  async function renderOfficeOnline(path, ext){
    const body = q('previewBody');
    body.innerHTML = '<div class="empty">正在準備線上檢視…</div>';
    try {
      const res = await fetch('/admin/api/files/office-embed?path=' + encodeURIComponent(path), { cache: 'no-store' });
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      if (!data.public_path) throw new Error('no public path');
      // OFFICE_ONLINE_HOST_V1: 絕對 URL 用瀏覽器實際 origin 組（後端猜的 host
      // 在 Pterodactyl/Tunnel 後是內部位址，微軟抓不到）。簽章不含 host，安全不變。
      const absolute = location.origin + data.public_path;
      const embed = 'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(absolute);
      body.innerHTML =
        '<div class="tron-online-wrap">' +
          '<div class="tron-online-note">線上檢視由 Microsoft Office Online 提供（連結 15 分鐘內有效）。若持續空白，代表外網抓不到此連結，請改用上方「下載」。</div>' +
          '<iframe class="tron-online" src="' + esc(embed) + '" allowfullscreen></iframe>' +
        '</div>';
    } catch(err) {
      reportPreview(path, ext, 'office-online', err && err.message);
      body.innerHTML = '<div class="empty">無法啟動線上檢視（' + esc((err && err.message) || String(err)) + '），請按上方「下載」查看。</div>';
    }
  }

  // PDFJS_PREVIEW_V1: 用 PDF.js 把「已取得的 PDF 位元組」逐頁渲染成 canvas（fit-width 堆疊）。
  // PDF_FIRST_PAGE_FIRST_V1（fix52）：先把第一頁畫出來（使用者立刻看到內容），其餘頁在
  // 背景以有限並行補齊；換檔或關閉彈窗時（PREVIEW_CANCEL_V1）停止並取消渲染。
  async function renderPdfData(data, options){
    const opts = options || {};
    const mine = (opts.token === undefined) ? _previewToken : opts.token;
    const body = q('previewBody');
    // FILES_LAZY_LIB_V1: PDF.js 改為按需載入（只在真的開 PDF 時才抓 ~320KB）。
    if (window.__tronEnsureFileLib) await window.__tronEnsureFileLib('pdf');
    if (previewCancelled(mine)) return;
    if (!window.pdfjsLib) throw new Error('pdfjsLib missing');
    // WORKER_SRC_ONCE_V1（fix52）：workerSrc 只需設定一次（每次預覽都重設等於讓
    // PDF.js 重新比對 worker 位址）。
    if (!_pdfWorkerReady){
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/admin/static/js/pdf.worker.min.js?v=5.6.205';
      _pdfWorkerReady = true;
    }
    // DETACHED_BUFFER_GUARD_V1（fix52）：PDF.js 會把傳入的 ArrayBuffer 轉移（detach）給
    // worker，直接傳快取裡的位元組會讓第二次預覽拿到「已失效的緩衝區」而整份壞掉。
    // 這裡傳副本（一次 memcpy，遠比重新下載整檔便宜）。
    const doc = await window.pdfjsLib.getDocument({ data: data.slice(), isEvalSupported: false, useWasm: false }).promise;
    if (previewCancelled(mine)){ try { doc.destroy(); } catch(_){} return; }
    if (_previewPdf && _previewPdf !== doc){ try { _previewPdf.destroy(); } catch(_){} }
    _previewPdf = doc;

    const wrap = document.createElement('div');
    wrap.className = 'tron-pdf'; wrap.tabIndex = 0; wrap.setAttribute('aria-label', 'PDF 文件，使用方向鍵或 Page Down 捲動');
    body.innerHTML = '';
    body.classList.add('pdf-active');
    body.appendChild(wrap);
    // MATERIALS_MOBILE_V1（fix57）：留一份位元組 —— 轉向／改視窗大小時要用同一份
    // 以新寬度重畫（不重新下載）。關閉或換檔時在 invalidatePreviewWork() 清掉。
    _previewPdfBytes = data;
    const narrow = previewNarrow();
    // 手機把頁面用滿整個螢幕寬（桌機沿用原本的 28px 內縮）。
    const wrapStyle = getComputedStyle(wrap);
    const horizontalPadding = (parseFloat(wrapStyle.paddingLeft) || 0) + (parseFloat(wrapStyle.paddingRight) || 0);
    const targetWidth = Math.max(1, (wrap.clientWidth || body.clientWidth || 800) - horizontalPadding);
    let ratio = window.devicePixelRatio || 1;
    if (narrow) ratio = Math.min(ratio, PDF_RATIO_MAX_MOBILE);
    // 工具列（CSS 只在手機尺寸顯示）：頁碼＋上一頁／下一頁。
    // 長講義在手機上捲到一半最需要知道「還有多長、怎麼跳」。
    const bar = document.createElement('div');
    bar.className = 'tron-pdf-bar';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button'; prevBtn.className = 'tron-pdf-btn'; prevBtn.textContent = '↑ 上一頁';
    prevBtn.addEventListener('click', () => pdfStep(-1));
    const info = document.createElement('span');
    info.className = 'tron-pdf-info'; info.id = 'tronPdfPage'; info.textContent = '第 1 頁';
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button'; nextBtn.className = 'tron-pdf-btn'; nextBtn.textContent = '↓ 下一頁';
    nextBtn.addEventListener('click', () => pdfStep(1));
    const jump = document.createElement('input');
    jump.type = 'number'; jump.min = '1'; jump.max = String(doc.numPages); jump.placeholder = '頁碼'; jump.setAttribute('aria-label', '跳至頁碼');
    const go = document.createElement('button'); go.type = 'button'; go.className = 'tron-pdf-go'; go.textContent = '跳至';
    const jumpToPage = () => { const n = Math.floor(Number(jump.value)); if (n >= 1 && n <= slots.length) slots[n-1].scrollIntoView({block:'start'}); };
    go.addEventListener('click', jumpToPage); jump.addEventListener('keydown', e => { if (e.key === 'Enter') jumpToPage(); });
    bar.appendChild(prevBtn); bar.appendChild(info); bar.appendChild(nextBtn); bar.appendChild(jump); bar.appendChild(go);
    wrap.appendChild(bar);
    // 每頁一個插槽（真元素）：canvas 置中，且「捲到某一頁」有可靠的定位點——
    // 之前的 display:contents 沒有自己的盒，翻頁與頁碼都無法定到特定頁。
    const slots = [];
    for (let i = 0; i < doc.numPages; i++){
      const slot = document.createElement('div');
      slot.className = 'tron-pdf-page';
      wrap.appendChild(slot);
      slots.push(slot);
    }
    _previewPdfWrap = wrap; _previewPdfSlots = slots; _previewPdfWidth = targetWidth;
    const painted = [];
    const paint = async (pageNo) => {
      const slot = slots[pageNo - 1];
      if (previewCancelled(mine) || painted[pageNo - 1] || !slot) return;
      painted[pageNo - 1] = true;   // 同步先占位：同一頁不會被並行的兩路各畫一次
      const page = await doc.getPage(pageNo);
      if (previewCancelled(mine)) return;
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: targetWidth / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = Math.floor(vp.width) + 'px';
      canvas.style.height = 'auto';
      // 還沒畫的頁面先佔好高度：捲軸長度與頁碼不會在背景補頁時跳動。
      slot.style.minHeight = Math.floor(vp.height) + 'px';
      slot.appendChild(canvas);
      const task = page.render({
        canvas: canvas, canvasContext: canvas.getContext('2d'),
        viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null
      });
      _previewPdfTasks.push(task);
      try { await task.promise; } finally { _previewPdfTasks = _previewPdfTasks.filter(t => t !== task); }
    };
    // 第一頁優先：使用者視線就在最上面，先給它內容，後面的頁面慢慢補。
    await paint(1);
    // MATERIALS_MOBILE_V1（fix57）：**還沒畫的頁面也要佔位**。
    // 先用第一頁量到的比例給其他插槽一個估計高度；真的畫到那一頁時會被實際值覆蓋。
    // 少了這一步，背景補頁時整份文件的長度會一直變長 —— 捲軸位置與頁碼都會跳。
    const estSlotHeight = parseFloat(slots[0] && slots[0].style.minHeight) || 0;
    if (estSlotHeight > 0){
      for (let i = 1; i < slots.length; i++){
        if (!slots[i].style.minHeight) slots[i].style.minHeight = Math.floor(estSlotHeight) + 'px';
      }
    }
    if (doc.numPages > 1 && !previewCancelled(mine)){
      // 手機：先畫到 PDF_EAGER_PAGES_MOBILE，其餘捲到附近才畫（長講義不必一次畫完）。
      let eagerEnd = Math.min(doc.numPages, PDF_EAGER_PAGES_MOBILE);
      let cursor = 2;
      const fill = async () => {
        while (!previewCancelled(mine) && cursor <= eagerEnd){
          const pageNo = cursor++;
          try { await paint(pageNo); } catch(_) { if (previewCancelled(mine)) return; }
        }
      };
      const workers = [];
      const workerCount = Math.min(PDF_RENDER_CONCURRENCY, doc.numPages - 1);
      const eagerWorkers = (eagerEnd < doc.numPages)
        ? Math.min(PDF_RENDER_CONCURRENCY, Math.max(0, eagerEnd - 1))
        : workerCount;
      for (let i = 0; i < eagerWorkers; i++) workers.push(fill());
      // 背景補頁不阻塞呼叫端（第一頁已經在畫面上），失敗也不影響已顯示的內容。
      Promise.all(workers).catch(() => {});
      if (eagerEnd < doc.numPages) paintLazyPages(mine, slots, paint, eagerEnd);
    }
    // 頁碼跟著捲動更新（.tron-pdf 自己就是捲動容器）。
    _previewPdfCur = 1;
    wrap.addEventListener('scroll', pdfOnScroll, { passive: true });
    pdfSyncPage();
  }

  // MATERIALS_MOBILE_V1（fix57）：手機上只先畫前幾頁，剩下的捲到附近才畫。
  // 沒有 IntersectionObserver 就照舊全部補齊（不因新功能而少畫）。
  function paintLazyPages(mine, slots, paint, from){
    if (previewCancelled(mine)) return;
    if (window.IntersectionObserver){
      if (_previewPdfObserver){ try { _previewPdfObserver.disconnect(); } catch(_) {} }
      _previewPdfObserver = new window.IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (!en.isIntersecting || previewCancelled(mine)) return;
          const idx = slots.indexOf(en.target);
          if (idx < 0) return;
          _previewPdfObserver.unobserve(en.target);
          paint(idx + 1).catch(() => {});
        });
      }, { root: _previewPdfWrap || null, rootMargin: PDF_LAZY_MARGIN });
      for (let i = from; i < slots.length; i++) _previewPdfObserver.observe(slots[i]);
      return;
    }
    let rest = from + 1;
    const fill = async () => {
      while (!previewCancelled(mine) && rest <= slots.length){
        const pageNo = rest++;
        try { await paint(pageNo); } catch(_) { if (previewCancelled(mine)) return; }
      }
    };
    const ws = [];
    const count = Math.min(PDF_RENDER_CONCURRENCY, slots.length - from);
    for (let i = 0; i < count; i++) ws.push(fill());
    Promise.all(ws).catch(() => {});
  }

  // 捲動時更新「第 n / N 頁」：手機工具列顯示的就是這一行。
  function pdfSyncPage(){
    if (!_previewPdfSlots.length || !_previewPdfWrap) return;
    const info = q('tronPdfPage');
    if (!info) return;
    // 黏著工具列會蓋住頂端約 54px，判定線往下挪才不會慢一頁。
    const bar = _previewPdfWrap.querySelector('.tron-pdf-bar');
    const line = _previewPdfWrap.getBoundingClientRect().top + (bar ? bar.getBoundingClientRect().height : 0) + 4;
    let cur = 1;
    for (let i = 0; i < _previewPdfSlots.length; i++){
      const el = _previewPdfSlots[i];
      if (el && el.getBoundingClientRect().top <= line) cur = i + 1;
    }
    _previewPdfCur = cur;
    info.textContent = '第 ' + cur + ' / ' + _previewPdfSlots.length + ' 頁';
  }
  function pdfOnScroll(){
    if (_previewPdfTick) return;   // 捲動事件非常密集，一格動畫最多更新一次
    _previewPdfTick = true;
    const run = () => { _previewPdfTick = false; pdfSyncPage(); };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run); else setTimeout(run, 60);
  }
  // 上一頁／下一頁：直接捲到目標頁開頭（首／末頁不越界、也不白捲一次）。
  function pdfStep(delta){
    if (!_previewPdfSlots.length) return;
    pdfSyncPage();
    let target = _previewPdfCur + delta;
    if (target < 1) target = 1;
    if (target > _previewPdfSlots.length) target = _previewPdfSlots.length;
    if (target === _previewPdfCur) return;
    const el = _previewPdfSlots[target - 1];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    _previewPdfCur = target;
    pdfSyncPage();
  }
  // 轉向／改視窗大小：用同一份位元組以新寬度重畫（不重新下載）。
  // 只有「寬度差超過 48px」才動 —— iOS 網址列伸縮造成的小幅變動不重畫。
  function pdfReflowPreview(){
    if (!_previewPdfBytes || !_previewPdfWrap) return;
    if (_previewReflowTimer) clearTimeout(_previewReflowTimer);
    _previewReflowTimer = setTimeout(() => {
      _previewReflowTimer = null;
      const body = q('previewBody');
      if (!_previewPdfBytes || !_previewPdfWrap || !body) return;
      const narrow = previewNarrow();
      const style = getComputedStyle(_previewPdfWrap);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const want = Math.max(1, (_previewPdfWrap.clientWidth || body.clientWidth || 800) - padding);
      if (Math.abs(want - _previewPdfWidth) < 48) return;
      renderPdfData(_previewPdfBytes, { token: _previewToken }).catch(() => {});
    }, 260);
  }
  window.addEventListener('resize', pdfReflowPreview);
  window.addEventListener('orientationchange', pdfReflowPreview);

  async function renderPdfPreview(url, path, ext){
    const body = q('previewBody');
    const mine = _previewToken;
    const fallbackIframe = () => {
      if (previewCancelled(mine)) return;
      body.textContent = 'PDF 預覽無法載入，請使用上方「下載」開啟。';
    };
    body.innerHTML = '<div class="empty">正在載入 PDF 檢視器…</div>';
    // FILES_LAZY_LIB_V1: 先按需載入 PDF.js，否則下方的 `!window.pdfjsLib` 會誤判為
    // 「引擎缺失」而退回原生 iframe（首次開 PDF 就降級）。
    // PREVIEW_PARALLEL_START_V1（fix52）：引擎與檔案位元組同時開抓，不互相等待。
    const libPromise = (window.__tronEnsureFileLib
      ? window.__tronEnsureFileLib('pdf')
      : Promise.resolve()
    ).catch(() => {}); // 引擎載入失敗不讓整段流程中斷（下方會走明確的降級訊息）
    // PDF_DOWNLOAD_PROGRESS_V1（fix52）：邊下載邊顯示百分比（幾十 MB 的講義一眼看出
    // 有在動，而不是空白等半天）。
    const bytesPromise = fetchPreviewBytes(path, (loaded, total) => {
      if (previewCancelled(mine)) return;
      const pct = total ? Math.floor(loaded * 100 / total) : 0;
      body.innerHTML = '<div class="empty">正在載入 PDF… ' + pct + '%（' +
        sizeLabel(loaded) + ' / ' + sizeLabel(total) + '）</div>';
    });
    await libPromise;
    if (previewCancelled(mine)){ bytesPromise.catch(() => {}); return; }
    if (!window.pdfjsLib){
      bytesPromise.catch(() => {});
      reportPreview(path, ext, 'pdf-noengine', 'pdfjsLib missing');
      fallbackIframe();
      return;
    }
    try {
      const bytes = await bytesPromise;
      if (previewCancelled(mine)) return;
      await renderPdfData(bytes, { token: mine });
    } catch(err) {
      if (previewCancelled(mine)) return;
      reportPreview(path, ext, 'pdf', err && err.message);
      fallbackIframe();
    }
  }

  // SINGLE_CONTAINER_V1: Office 預覽智能分流。
  //  回應是 PDF（未來若接轉換服務）→ PDF.js；舊版二進位→Office Online；
  //  現代格式→office-view.js 本機解析（單一 container、無 LibreOffice 下最穩）。
  // SINGLE_CONTAINER_V1: 本機解析（office-view.js）。單一 container、無 LibreOffice
  // 時，現代格式（docx/pptx/xlsx/odf/rtf）唯一可靠的預覽方式。
  async function renderOfficeLocal(buf, ext, path){
    const body = q('previewBody');
    const html = await window.TronOfficeView.preview(buf, ext);
    if (!html) throw new Error('empty');
    // 解析器回傳「錯誤卡片」時，把卡片文字＋zip 零件清單送進後台日誌，
    // 讓後台能直接看到這個 Office 檔的內部結構，一次定位問題。
    if (html.indexOf('tron-office-error') !== -1) {
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      let diag = '';
      try {
        const z = await JSZip.loadAsync(buf);
        const names = Object.keys(z.files).filter(n => !z.files[n].dir);
        diag = ' | parts(' + names.length + '): ' + names.slice(0, 15).join(', ');
        // 深入診斷：XML 是否被 DOMParser 接受、關鍵節點是否存在。
        const PNS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
        // XML_ENCODING_V1 驗證：直接讀 bytes，回報十六進位開頭與 NUL 數量，
        // 確認 XML part 是否為 UTF-16（夾 0x00）導致 DOMParser "Document is empty"。
        const hex = (u) => Array.from(u.slice(0, 16)).map(b => b.toString(16).padStart(2, '0')).join(' ');
        const nulCount = (u) => { let c = 0; const n = Math.min(u.length, 256); for (let i = 1; i < n; i += 2) if (u[i] === 0) c++; return c; };
        const pbytes = z.file('ppt/presentation.xml') ? await z.file('ppt/presentation.xml').async('uint8array') : new Uint8Array(0);
        diag += ' | presHex[' + hex(pbytes) + '] presNul:' + nulCount(pbytes) + ' len:' + pbytes.length;
        const sfile = z.file('ppt/slides/slide1.xml');
        if (sfile) {
          const sbytes = await sfile.async('uint8array');
          diag += ' | slideHex[' + hex(sbytes) + '] slideNul:' + nulCount(sbytes) + ' len:' + sbytes.length;
        }
      } catch(e) { diag = ' | zip reload failed: ' + (e && e.message); }
      reportPreview(path, ext, 'office-parse', (tmp.textContent || '').trim() + diag);
    }
    if (window.TronOfficeView.mount) window.TronOfficeView.mount(body, html);
    else body.innerHTML = html;
  }

  // 預覽分流：PDF→PDF.js；舊版二進位→Office Online；現代→本機解析。
  async function renderOfficeSmart(url, path, ext, size){
    const body = q('previewBody');
    const mine = _previewToken;
    body.innerHTML = '<div class="empty">正在載入…</div>';
    const progress = (loaded, total) => {
      if (previewCancelled(mine)) return;
      const pct = total ? Math.floor(loaded * 100 / total) : 0;
      body.innerHTML = '<div class="empty">正在載入檔案… ' + pct + '%（' +
        sizeLabel(loaded) + ' / ' + sizeLabel(total) + '）</div>';
    };
    try {
      // PREVIEW_SNIFF_RANGE_V1（fix52）：先確認實際內容是不是 PDF。舊版程式碼是
      // 「先下載整份 → 再判斷」，20 MB 的 .ppt 等於白抓 20 MB；現在只抓前 8 bytes。
      if (await previewLooksLikePdf(path, size, LEGACY_OFFICE_EXTS.includes(ext))){
        if (previewCancelled(mine)) return;
        await renderPdfData(await fetchPreviewBytes(path, progress), { token: mine });
        return;
      }
      if (previewCancelled(mine)) return;
      // 舊版二進位（.doc/.ppt/.xls）本機與 PDF.js 都無法解析 → 直接交給 Office
      // Online 檢視器，瀏覽器不必先把整份檔案抓下來。
      if (LEGACY_OFFICE_EXTS.includes(ext)) { await renderOfficeOnline(path, ext); return; }
      const buf = await fetchPreviewBytes(path, progress);
      if (previewCancelled(mine)) return;
      // FILES_LAZY_LIB_V1: 現代 Office 格式才按需載入 jszip + office-view（~145KB），
      // 其餘情況退回 Office Online，避免進頁就抓。
      if (window.__tronEnsureFileLib) await window.__tronEnsureFileLib('office');
      if (previewCancelled(mine)) return;
      if (window.TronOfficeView && window.JSZip){
        body.innerHTML = '<div class="empty">正在解析 Office 文件…</div>';
        // 先讓瀏覽器把提示畫出來，再開始在主執行緒上解析（大檔解析會佔用幾百 ms）。
        await new Promise(r => setTimeout(r, 0));
        if (previewCancelled(mine)) return;
        await renderOfficeLocal(buf, ext, path);
        return;
      }
      if (OFFICE_ONLINE_EXTS.includes(ext)) { await renderOfficeOnline(path, ext); return; }
      reportPreview(path, ext, 'unsupported', 'no engine for ext');
      body.innerHTML = '<div class="empty">此格式（.' + esc(ext) + '）不支援線上預覽，請按上方「下載」查看。</div>';
    } catch(err) {
      if (previewCancelled(mine)) return;
      reportPreview(path, ext, 'office', err && err.message);
      body.innerHTML = '<div class="empty">無法預覽（' + esc((err && err.message) || String(err)) + '），請按上方「下載」。</div>';
    }
  }

  // CSV/TSV 轉成表格顯示。純前端 split，所有字串都經 esc() 跳脫。
  function csvToTable(text, sep){
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) return '';
    const rows = lines.map(line => {
      const cells = []; let cur = '', quoted = false;
      for (let i = 0; i < line.length; i++){
        const ch = line[i];
        if (quoted){
          if (ch === '"' && line[i + 1] === '"'){ cur += '"'; i++; }
          else if (ch === '"'){ quoted = false; }
          else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === sep) { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      return cells;
    });
    const MAX = 300;
    const head = rows[0];
    let html = '<table class="tron-csv-table"><thead><tr>';
    for (let c = 0; c < head.length; c++) html += '<th>' + esc(head[c]) + '</th>';
    html += '</tr></thead><tbody>';
    for (let r = 1; r < Math.min(rows.length, MAX); r++){
      html += '<tr>';
      for (let c = 0; c < head.length; c++) html += '<td>' + esc(rows[r][c] || '') + '</td>';
      html += '</tr>';
    }
    html += '</tbody></table>';
    if (rows.length > MAX) html += '<div class="tron-office-note">檔案過大，僅顯示前 ' + MAX + ' 列。完整內容請下載。</div>';
    return html;
  }

  // PREVIEW_HIDE_NAV_V1: 預覽彈窗開/關時同步切換 body class，隱藏手機導覽列。
  let activeMaterialPreview = null;
  let previewReturnFocus = null;
  function setPreviewOpen(open){
    // PREVIEW_CANCEL_V1（fix52）：關閉預覽時停掉還在跑的下載／渲染並釋放畫布，
    // 不讓關掉視窗後手機還在背景燒 CPU。
    if (!open) {
      if (activeMaterialPreview) { activeMaterialPreview(); activeMaterialPreview = null; }
      closePreviewTasks();
    } else { previewReturnFocus = document.activeElement; }

    if (q('previewModal')) q('previewModal').classList.toggle('visible', open);
    document.body.classList.toggle('tron-preview-open', open);
    if (open) q('previewClose').focus();
    else if (previewReturnFocus && previewReturnFocus.isConnected) { previewReturnFocus.focus(); previewReturnFocus = null; }
  }

  // SHARE_V1: 分享按鈕＝向後端核發「免登入、可預覽」的公開連結（7 天時效），
  // 優先用 Web Share API 分享該連結（手機可傳 LINE/訊息），否則複製到剪貼簿。
  // 連結指向 /pub/share 預覽頁，不是下載頁；對方不用登入即可預覽。
  // QR_SHARE_V1: 按「分享」→ 彈窗顯示「分享連結 + QR code」，可複製或掃描。
  async function shareFile(path){
    // SHARE_V2: 先打開分享設定（有效期／密碼／次數），再由後端建立連結。
    openShareConfig(path);
  }

  // TRUSTED_TYPES_V1: 後台 CSP require-trusted-types-for 'script'，innerHTML 字串會經過
  // 頁面既有的 default policy（消毒型，見 M1）。本頁不再自建 identity policy：
  // 重複建立 'default' 會失敗，若成功則會覆寫消毒器。
  function setHTMLSafe(el, html) { el.innerHTML = html; }

  async function openShareModal(link, hint){
    const old = q('share-modal'); if (old) old.remove();
    const ov = document.createElement('div'); ov.id = 'share-modal';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;color:#111;border-radius:14px;max-width:420px;width:100%;padding:20px;box-shadow:0 10px 40px rgba(0,0,0,.35);text-align:center;';
    setHTMLSafe(box,
      '<div class="share-modal-title">分享連結</div>'
      + '<div id="share-qr" class="share-qr-box"></div>'
      + '<div class="share-modal-hint">' + esc(hint || '免登入可預覽 · 7 天有效') + '</div>'
      + '<div id="share-link" class="share-link-box"></div>'
      + '<div class="share-modal-actions">'
      + '<button id="share-copy" type="button" class="share-btn-primary">複製連結</button>'
      + '<button id="share-close" type="button" class="share-btn-ghost">關閉</button>'
      + '</div>');
    ov.appendChild(box);
    ownLayer.appendChild(ov);
    q('share-link').textContent = link;
    const qrBox = q('share-qr');
    try {
      // FILES_LAZY_LIB_V1: QR 產生器改為按需載入（~20KB），只有按「分享」才抓。
      if (window.__tronEnsureFileLib) await window.__tronEnsureFileLib('qrcode');
      if (typeof qrcode === 'function') {
        const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
        setHTMLSafe(qrBox, qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }));
        const svg = qrBox.querySelector('svg'); if (svg) { svg.style.width = '220px'; svg.style.height = '220px'; }
      } else { qrBox.textContent = '（QR 需 qrcode.min.js）'; }
    } catch (_) { qrBox.textContent = 'QR 產生失敗'; }
    q('share-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link); toast('已複製分享連結'); }
      catch (_) { window.prompt('複製分享連結：', link); }
    });
    q('share-close').addEventListener('click', () => ov.remove());
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.remove(); });
  }

  async function preview(path){
    const f = files.find(x => x.path === path) || { path, name: path };
    const e = ext(f);
    const url = pv(path);
    // PREVIEW_CANCEL_V1（fix52）：讓上一個還在跑的預覽工作（PDF 背景補頁、下載）停手。
    invalidatePreviewWork();
    if (q('previewBody')) q('previewBody').classList.remove('pdf-active');
    // URL_SHORTCUT_V1: .url 不開彈窗，直接跳轉到檔案內的網址。
    if (e === 'url') { await previewUrlFile(path, f); return; }
    if (q('previewTitle')) q('previewTitle').textContent = f.name || path;
    if (q('previewDownload')){
      const link = q('previewDownload');
      link.href = dl(path);
      link.setAttribute('download', f.name || path);
      /* CLOUD_DOWNLOAD_ACCEL_V1：讓彈窗的「下載」也能走同一條加速路徑（size 只有清單裡有）。 */
      link.dataset.download = path;
      link.dataset.size = String(Number(f.size || 0));
      link.dataset.name = f.name || path;
    }
    setPreviewOpen(true);

    if (activeMaterialPreview) activeMaterialPreview();
    activeMaterialPreview = window.TronMaterialPreview.open(q('previewBody'), {
      url, ext: e, name: f.name || path, size: Number(f.size || 0),
      worker: '/admin/static/js/pdf.worker.min.js?v=5.6.205',
      ensurePdf: () => window.__tronEnsureFileLib('pdf'),
      ensureOffice: () => window.__tronEnsureFileLib('office')
    });
  }

  function syncLinks(){
    if (q('dashboardLink')) q('dashboardLink').href = withToken('/admin#overview');
    if (q('contentHeadBackDashboard')) q('contentHeadBackDashboard').href = withToken('/admin');
    if (q('sidebarBackDashboard')) q('sidebarBackDashboard').href = withToken('/admin');
    if (q('sidebarDashboardLink')) q('sidebarDashboardLink').href = withToken('/admin#overview');
    if (q('mBackDashboardBtn')) q('mBackDashboardBtn').href = withToken('/admin');
    if (q('mDashboard')) q('mDashboard').href = withToken('/admin');
  }

  function driveHome(){
    // MOBILE_FILES_BACK_BUTTON_V1: 手機版改為「回上一層」資料夾(而非硬碟首頁)。
    const parts = (currentFolder || '').split('/').filter(Boolean);
    parts.pop();
    setFolder(parts.join('/'));
  }

  /* ===== DRIVE_OPS_V2：改名、拖曳／選單移動、批次操作、分享設定 =====
     後端端點：/admin/api/files/rename、/admin/api/files/move、/admin/api/files/share-link2。
     拖曳只在桌機瀏覽器有效；手機與觸控裝置一律用每列／卡片上的「移動」選單（同一套規則）。 */
  const MOVE_MIME = 'application/x-tron-move';
  const SHARE_TTL_OPTIONS = [
    { v: 3600, t: '1 小時' }, { v: 86400, t: '1 天' }, { v: 259200, t: '3 天' },
    { v: 604800, t: '7 天（預設）' }, { v: 2592000, t: '30 天' }
  ];
  const SHARE_VIEW_OPTIONS = [1, 3, 5, 10, 20, 50, 100];
  const _selected = new Map();   // key -> { kind: 'file'|'folder', path }
  let _dragItems = [];

  function selKey(kind, path){ return kind + ':' + path; }
  function isSelected(kind, path){ return _selected.has(selKey(kind, path)); }
  function setSelected(kind, path, on){
    const k = selKey(kind, path);
    if (on) _selected.set(k, { kind: kind, path: path }); else _selected.delete(k);
  }
  function selectedItems(){ return Array.from(_selected.values()); }
  function clearSelection(){ _selected.clear(); }

  function pruneSelection(){
    const live = new Set();
    files.forEach(f => live.add(selKey('file', f.path || '')));
    folderSet().forEach(f => live.add(selKey('folder', f)));
    Array.from(_selected.keys()).forEach(k => { if (!live.has(k)) _selected.delete(k); });
  }

  // 與後端 validate_material_item_name 相同的規則（前端先擋，後端仍會再驗）。
  function nameProblem(name){
    if (!name) return '名稱不可為空';
    if (Array.from(name).length > 200) return '名稱過長（上限 200 字）';
    if (name === '.' || name === '..') return '名稱不合法';
    if (/[\/\\:*?"<>|\u0000-\u001f\u007f]/.test(name)) return '名稱不可包含 / \\ : * ? " < > | 或控制字元';
    return '';
  }

  // 回傳空字串代表可以移動到 dest；否則為原因（同時供按鈕停用與拖曳判斷）。
  function moveBlockReason(items, dest){
    for (const it of items) {
      if (it.kind === 'folder' && (dest === it.path || dest.startsWith(it.path + '/'))) {
        return '不能移動到自己或其子資料夾';
      }
    }
    if (items.every(it => parent(it.path) === dest)) return '已在該資料夾中';
    return '';
  }

  function remapPath(p, renames){
    for (const r of renames) {
      if (p === r.from) return r.to;
      if (p.startsWith(r.from + '/')) return r.to + p.slice(r.from.length);
    }
    return p;
  }

  function hasMovePayload(e){
    const types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
    return types.indexOf(MOVE_MIME) !== -1;
  }

  function sortCompare(a, b){
    const na = String(a.name || a.path || ''), nb = String(b.name || b.path || '');
    switch (sort) {
      case 'name_asc': return na.localeCompare(nb, 'zh-Hant');
      case 'name_desc': return nb.localeCompare(na, 'zh-Hant');
      case 'size_desc': return Number(b.size || 0) - Number(a.size || 0);
      case 'size_asc': return Number(a.size || 0) - Number(b.size || 0);
      case 'modified_asc': return String(a.modified || '').localeCompare(String(b.modified || ''));
      default: return String(b.modified || '').localeCompare(String(a.modified || ''));
    }
  }

  function itemTools(kind, path){
    return '<button type="button" class="ops-mini" data-rename="' + esc(path) + '" data-rename-kind="' + kind + '" title="改名">改名</button> '
      + '<button type="button" class="ops-mini" data-move="' + esc(path) + '" data-move-kind="' + kind + '" title="移動到…">移動</button>';
  }

  function opsOverlay(id){
    const old = q('ops-' + id);
    if (old) old.remove();
    const ov = document.createElement('div');
    ov.id = 'ops-' + id;
    ov.className = 'ops-backdrop';
    const box = document.createElement('div');
    box.className = 'ops-box';
    ov.appendChild(box);
    ownLayer.appendChild(ov);
    ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
    return ov;
  }

  async function postJson(url, body){
    return api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  async function performMove(items, dest){
    const todo = items.filter(it => !moveBlockReason([it], dest));
    if (!todo.length) { toast('沒有可移動的項目（已在該資料夾或不可移入）', false); return; }
    const renames = [];
    const failed = [];
    let ok = 0;
    for (const it of todo) {
      try {
        const b = await postJson('/admin/api/files/move', { path: it.path, dest_folder: dest });
        ok++;
        _selected.delete(selKey(it.kind, it.path));
        if (it.kind === 'folder' && b && b.path) renames.push({ from: it.path, to: b.path });
      } catch (e) {
        failed.push(base(it.path) + '：' + (e.message || '失敗'));
      }
    }
    if (renames.length) currentFolder = remapPath(currentFolder, renames);
    await loadFiles();
    if (failed.length) toast('已移動 ' + ok + ' 項；失敗：' + failed.join('、'), false);
    else toast('已移動 ' + ok + ' 項到「' + (dest ? base(dest) : '我的教材') + '」');
  }

  function openMovePicker(items){
    if (!items.length) return;
    const ov = opsOverlay('move-picker');
    const box = ov.firstChild;
    const title = items.length === 1 ? ('移動「' + base(items[0].path) + '」到…') : ('移動 ' + items.length + ' 項到…');
    const row = (dest, label, depth) => {
      const reason = moveBlockReason(items, dest);
      const isCur = currentFolder === dest;
      return '<button type="button" data-dest="' + esc(dest) + '"' + (reason ? ' disabled title="' + esc(reason) + '"' : '')
        + ' class="' + (isCur ? 'current' : '') + '" style="padding-left:' + (12 + depth * 16) + 'px">'
        + (dest ? '📁 ' : '🏠 ') + esc(label) + (isCur ? '（目前位置）' : '') + '</button>';
    };
    let html = '<div class="ops-title">' + esc(title) + '</div>'
      + '<div class="ops-hint">選擇目的資料夾（不能移入自己或子資料夾）</div><div class="ops-list">'
      + row('', '我的教材（根目錄）', 0);
    folderSet().forEach(f => { html += row(f, base(f), f.split('/').length - 1); });
    html += '</div><div class="ops-actions"><button type="button" data-ops-close>取消</button></div>';
    setHTMLSafe(box, html);
    box.querySelector('[data-ops-close]').addEventListener('click', () => ov.remove());
    box.querySelectorAll('[data-dest]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dest = btn.getAttribute('data-dest') || '';
        ov.remove();
        performMove(items, dest);
      });
    });
  }

  async function renameItem(kind, path){
    const oldName = base(path);
    const input = window.prompt(kind === 'folder' ? '輸入新的資料夾名稱：' : '輸入新的檔案名稱：', oldName);
    if (input === null) return;
    const newName = input.trim();
    if (!newName || newName === oldName) return;
    const problem = nameProblem(newName);
    if (problem) { toast(problem, false); return; }
    try {
      const b = await postJson('/admin/api/files/rename', { path: path, new_name: newName });
      if (kind === 'folder' && b && b.path) currentFolder = remapPath(currentFolder, [{ from: path, to: b.path }]);
      _selected.delete(selKey(kind, path));
      await loadFiles();
      setFolder(currentFolder);
      toast('已改名為「' + newName + '」');
    } catch (e) {
      toast(e.message || '改名失敗', false);
    }
  }

  async function runBatch(action){
    if (action === 'clear') { clearSelection(); render(); return; }
    const items = selectedItems();
    if (!items.length) return;
    if (action === 'delete') {
      if (!await askOwnConfirm('確定刪除選取的 ' + items.length + ' 項？\n（資料夾會連同內容一起刪除）')) return;
      let ok = 0;
      const failed = [];
      for (const it of items) {
        try {
          await postJson(it.kind === 'folder' ? '/admin/api/files/rmdir' : '/admin/api/files/delete', { path: it.path });
          ok++;
          _selected.delete(selKey(it.kind, it.path));
          if (it.kind === 'folder' && (currentFolder === it.path || currentFolder.startsWith(it.path + '/'))) currentFolder = '';
        } catch (e) {
          failed.push(base(it.path));
        }
      }
      await loadFiles();
      if (failed.length) toast('已刪除 ' + ok + ' 項；失敗：' + failed.join('、'), false);
      else toast('已刪除 ' + ok + ' 項');
    }
  }

  // SHARE_V2 分享設定：有效期 ／ 密碼（選填）／ 檢視次數上限。
  function openShareConfig(path){
    const ov = opsOverlay('share-config');
    const box = ov.firstChild;
    const ttlHtml = SHARE_TTL_OPTIONS.map(o => '<option value="' + o.v + '"' + (o.v === 604800 ? ' selected' : '') + '>' + esc(o.t) + '</option>').join('');
    const viewHtml = '<option value="0">不限</option>'
      + SHARE_VIEW_OPTIONS.map(n => '<option value="' + n + '">' + n + ' 次</option>').join('')
      + '<option value="custom">自訂…</option>';
    setHTMLSafe(box,
      '<div class="ops-title">分享設定</div>'
      + '<div class="ops-hint">' + esc(base(path)) + '</div>'
      + '<label class="ops-field">有效期限<select id="shcfgTtl">' + ttlHtml + '</select></label>'
      + '<label class="ops-field">分享密碼（選填，12–64 字）<input id="shcfgPw" type="password" maxlength="64" autocomplete="new-password" placeholder="留空代表不設密碼"></label>'
      + '<label class="ops-field">檢視次數上限<select id="shcfgViews">' + viewHtml + '</select></label>'
      + '<label class="ops-field" id="shcfgCustomWrap" hidden>自訂次數（1–10000）<input id="shcfgCustom" type="number" min="1" max="10000" step="1"></label>'
      + '<div class="ops-note">次數只計算「開啟預覽頁」的次數，超過後不能再開啟預覽頁。下載按鈕不受此限制。</div>'
      + '<div class="ops-actions"><button type="button" id="shcfgCancel">取消</button><button type="button" id="shcfgOk" class="primary">產生連結</button></div>');
    const views = box.querySelector('#shcfgViews');
    const custom = box.querySelector('#shcfgCustom');
    const wrap = box.querySelector('#shcfgCustomWrap');
    views.addEventListener('change', () => {
      wrap.hidden = views.value !== 'custom';
      if (!wrap.hidden) custom.focus();
    });
    box.querySelector('#shcfgCancel').addEventListener('click', () => ov.remove());
    const ok = box.querySelector('#shcfgOk');
    ok.addEventListener('click', async () => {
      const ttl = Number(box.querySelector('#shcfgTtl').value);
      const pw = box.querySelector('#shcfgPw').value;
      const pwChars = Array.from(pw).length;
      if (pwChars && (pwChars < 12 || pwChars > 64)) { toast('分享密碼需為 12–64 字元', false); return; }
      let maxViews = 0;
      if (views.value === 'custom') {
        maxViews = Math.floor(Number(custom.value));
        if (!(maxViews >= 1 && maxViews <= 10000)) { toast('自訂次數需介於 1–10000', false); return; }
      } else {
        maxViews = Number(views.value);
      }
      ok.disabled = true;
      try {
        const b = await postJson('/admin/api/files/share-link2', { path: path, ttl_secs: ttl, password: pw, max_views: maxViews });
        ov.remove();
        const hint = '有效至 ' + new Date(b.exp * 1000).toLocaleString()
          + ' ｜ ' + (b.has_password ? '需要密碼' : '無密碼')
          + ' ｜ ' + (b.max_views ? ('最多開啟 ' + b.max_views + ' 次') : '次數不限');
        await openShareModal(location.origin + b.public_path, hint);
      } catch (e) {
        ok.disabled = false;
        toast(e.message || '產生分享連結失敗', false);
      }
    });
  }

  // 拖曳移動、勾選、批次列與點擊委派（綁定一次）。
  function showDriveSheet(card,toggle){
    const sheet = q('driveSheet');
    if(sheet.open)return;
    const list = q('driveChoices');
    q('driveItem').textContent = card.querySelector('.file-name,.folder-name,td:first-child').textContent;
    list.replaceChildren();
    const actions = [
      ['[data-preview]', '預覽', 'M2 12Q12 -4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'],
      ['[data-download]', '下載', 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'],
      ['[data-share]', '分享', 'M12 14V2m-5 5 5-5 5 5M7 10H4v11h16V10h-3'],
      ['[data-rename]', '重新命名', 'M4 16 16 4l4 4L8 20H4zM14 6l4 4'],
      ['[data-move]', '移動到…', 'M2 19V5h7l2 3h11v11zM8 14h8m-3-3 3 3-3 3'],
      ['[data-delete-file],[data-delete-folder]', '刪除', 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7']
    ];
    for (const [selector,label,path] of actions) {
      const source = card.querySelector(selector);
      if (!source || source.disabled || source.hidden) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.innerHTML = '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="'+path+'"/></svg>';
      btn.append(label);
      if (label === '刪除') btn.className = 'drive-remove';
      btn.onclick = () => {
        sheet.close();
        if (source.isConnected) source.click();
      };
      list.append(btn);
    }
    toggle.setAttribute('aria-expanded','true');
    sheet.onclose = () => {
      toggle.setAttribute('aria-expanded','false');
      list.replaceChildren();
    };
    sheet.showModal();
  }

  document.addEventListener('keydown',event=>{
    if(event.target.matches('.file-head') && (event.key==='Enter'||event.key===' ')){
      event.preventDefault();
      const card=event.target.closest('.file-card');
      (card.querySelector('[data-preview]') || card.querySelector('[data-download]')).click();
    }
  });
  document.addEventListener('contextmenu',event=>{
    const card=event.target.closest('.folder-card,.file-card,#listBody tr[data-drag-path]');
    if(!card || !matchMedia('(min-width:1000px)').matches || event.shiftKey)return;
    event.preventDefault();
    showDriveSheet(card,card.querySelector('.drive-menu'));
  });
  function bindDriveOps(){
    if (q('navAll')) q('navAll').setAttribute('data-drop-folder', '');
    document.addEventListener('dragstart', e => {
      const src = e.target && e.target.closest ? e.target.closest('[data-drag-path]') : null;
      if (!src || !e.dataTransfer) return;
      const kind = src.getAttribute('data-drag-kind');
      const path = src.getAttribute('data-drag-path');
      const items = (isSelected(kind, path) && _selected.size > 1) ? selectedItems() : [{ kind: kind, path: path }];
      _dragItems = items;
      e.dataTransfer.effectAllowed = 'move';
      try {
        e.dataTransfer.setData(MOVE_MIME, JSON.stringify(items));
        e.dataTransfer.setData('text/plain', items.map(i => i.path).join('\n'));
      } catch (_) {}
      src.classList.add('dragging');
    });
    document.addEventListener('dragover', e => {
      if (!hasMovePayload(e)) return;
      const t = e.target && e.target.closest ? e.target.closest('[data-drop-folder]') : null;
      root.querySelectorAll('.drop-target').forEach(el => { if (el !== t) el.classList.remove('drop-target'); });
      if (!t) return;
      const dest = t.getAttribute('data-drop-folder') || '';
      if (!_dragItems.length || _dragItems.every(it => moveBlockReason([it], dest))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      t.classList.add('drop-target');
    });
    document.addEventListener('drop', e => {
      if (!hasMovePayload(e)) return;
      root.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
      const t = e.target && e.target.closest ? e.target.closest('[data-drop-folder]') : null;
      if (!t) return;
      e.preventDefault();
      const items = _dragItems.slice();
      _dragItems = [];
      if (items.length) performMove(items, t.getAttribute('data-drop-folder') || '');
    });
    document.addEventListener('dragend', () => {
      _dragItems = [];
      root.querySelectorAll('.dragging,.drop-target').forEach(el => el.classList.remove('dragging', 'drop-target'));
    });
  }

  // 點擊委派：改名／移動／批次列。回傳 true 表示已處理。
  function handleOpsClick(e){
    const batch = e.target.closest ? e.target.closest('[data-batch]') : null;
    if (batch) { runBatch(batch.getAttribute('data-batch')); return true; }
    const ren = e.target.closest ? e.target.closest('[data-rename]') : null;
    if (ren) { renameItem(ren.getAttribute('data-rename-kind'), ren.getAttribute('data-rename')); return true; }
    const mv = e.target.closest ? e.target.closest('[data-move]') : null;
    if (mv) { openMovePicker([{ kind: mv.getAttribute('data-move-kind'), path: mv.getAttribute('data-move') }]); return true; }
    return false;
  }

  function init(){
    syncLinks();
    bindDriveOps();
    
    if (q('newBtn')) q('newBtn').onclick = () => q('newMenu').classList.toggle('open');
    // UPLOAD_DESKTOP_FIX_V1（fix50）：上傳入口一律走 pickFiles()（含 watchdog）。
    if (q('newUpload')) q('newUpload').onclick = () => { q('newMenu').classList.remove('open'); pickFiles(); };
    if (q('newFolder')) q('newFolder').onclick = () => { q('newMenu').classList.remove('open'); mkdir(); };
    if (q('uploadHere')) q('uploadHere').onclick = pickFiles;
    if (q('importHere')) q('importHere').onclick = importMaterials;
    if (q('mImportTop')) q('mImportTop').onclick = importMaterials; // MOBILE_IMPORT_TOP_V1
    if (q('mkdirHere')) q('mkdirHere').onclick = mkdir;
    if (q('refresh')) q('refresh').onclick = loadFiles;
    // SHARE_ADMIN_V1（手機）：管理員→「連結管理」跳 /admin/shares；
    // 一般使用者→「重新整理」重載清單。
    if (q('filesMRefresh')) {
      var setRefresh = function(){
        setHTMLSafe(q('filesMRefresh'), '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-14.6 4.6"></path><path d="M4 12A8 8 0 0 1 18.6 7.4"></path><path d="M18 3v5h-5"></path><path d="M6 21v-5h5"></path></svg><span>重新整理</span>');
        q('filesMRefresh').onclick = loadFiles;
      };
      var setShares = function(){
        setHTMLSafe(q('filesMRefresh'), '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg><span>連結管理</span>');
        q('filesMRefresh').onclick = function(){ location.href = withToken('/admin/shares'); };
      };
      setRefresh();
      fetch('/admin/api/shares', { credentials:'same-origin', cache:'no-store' })
        .then(function(r){ if(r.ok){ setShares(); } })
        .catch(function(){});
    }
    // MOBILE_FILES_BACK_BUTTON_V2: 頂欄「回上一頁」→ 上一層資料夾；底部「返回控制台」→ 控制台
    if (q('filesBackDashboardBtn')) q('filesBackDashboardBtn').onclick = driveHome;
    if (q('mDriveHome')) q('mDriveHome').onclick = () => location.href = withToken('/admin');
    if (q('mUpload')) q('mUpload').onclick = pickFiles;
    if (q('mFolder')) q('mFolder').onclick = mkdir;

    if (q('navAll')) q('navAll').onclick = () => setFolder('');
    if (q('gridView')) q('gridView').onclick = () => { view = 'grid'; localStorage.setItem('drive_view', view); render(); };
    if (q('listView')) q('listView').onclick = () => { view = 'list'; localStorage.setItem('drive_view', view); render(); };
    if (q('sortBy')) q('sortBy').onchange = e => { sort = e.target.value; render(); };
    const sheet = q('driveSheet');
    q('closeSheet').onclick = () => sheet.close();
    sheet.onclick = e => {
      if (e.target === sheet && e.clientY < sheet.getBoundingClientRect().top) sheet.close();
    };
    function searchMode(open){
      document.body.classList.toggle('drive-searching',open);
      q('driveFind').setAttribute('aria-expanded',String(open));
      if (open) q('search').focus();
      else {
        q('search').value = '';
        q('driveFind').focus();
        render();
      }
    }
    q('driveFind').onclick = () => searchMode(true);
    q('cancelFind').onclick = () => searchMode(false);
    q('search').addEventListener('keydown',e => {
      if(e.key === 'Escape' && document.body.classList.contains('drive-searching')) searchMode(false);
    });
    q('driveInfo').onclick = function(){
      this.setAttribute('aria-expanded', String(this.parentElement.classList.toggle('show-info')));
    };
    var _filesDebounce = null;
    if (q('search')) q('search').oninput = () => {
      clearTimeout(_filesDebounce);
      _filesDebounce = setTimeout(render, 120);
    };
    // UPLOAD_DESKTOP_FIX_V1（fix50）：change 進來時先記下簽章（避免 watchdog 重複上傳）
    // 並留一行 console 線索；真正的上傳流程仍由 uploadFiles() 統一處理。
    // UPLOAD_QUEUE_SPEED_V1（fix51）：失敗清單下方的「重試失敗的檔案」。
    if (q('uploadQueue')) q('uploadQueue').onclick = e => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-uq-retry]') : null;
      if (btn) retryFailedUploads();
    };

    if (q('fileInput')) q('fileInput').onchange = e => {
      const picked = e.target && e.target.files ? e.target.files : null;
      if (picked && picked.length) {
        _pickSig = filesSig(picked);
        console.info('[upload] 已選擇 ' + picked.length + ' 個檔案');
      }
      uploadFiles(picked);
    };
    // UPLOAD_DESKTOP_FIX_V1（fix50）保險：若頁面上冒出第二個 file input（擴充套件、
    // 舊快取頁面片段、未來改版）而 change 沒有走到 #fileInput，也在這裡接住並上傳。
    document.addEventListener('change', e => {
      const t = e.target;
      if (!t || t === q('fileInput')) return;
      if (!t.files || !t.files.length) return;
      const sig = filesSig(t.files);
      if (!sig || sig === _pickSig) return;
      _pickSig = sig;
      console.info('[upload] 接到其他 file input 的 change，改走本頁上傳流程');
      uploadFiles(t.files);
    }, true);

    if (q('previewClose')) q('previewClose').onclick = () => setPreviewOpen(false);
    document.addEventListener('keydown', e => {
      const modal = q('previewModal');
      if (!modal || !modal.classList.contains('visible')) return;
      if (e.key === 'Escape') { e.preventDefault(); setPreviewOpen(false); }
      if (e.key === 'Tab') {
        const focusable = Array.from(modal.querySelectorAll('button:not([disabled]),a[href],input,[tabindex="0"]')).filter(el => el.getClientRects().length);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    if (q('previewModal')) q('previewModal').onclick = e => { if (e.target === q('previewModal')) setPreviewOpen(false); };

    // PREVIEW_PREWARM_V1（fix52）：滑過／聚焦「預覽」按鈕時先暖引擎、預抓位元組，
    // 真的點下去時幾乎立即出現內容。
    const onPreviewHover = e => {
      const t = e.target;
      const btn = t && t.closest ? t.closest('[data-preview]') : null;
      if (btn) { const file = files.find(f => f.path === btn.dataset.preview); if (file) { const e = ext(file); if (e === 'pdf') ensurePreviewLib('pdf'); else if (isOfficePreview(e)) ensurePreviewLib('office'); } }
    };
    document.body.addEventListener('pointerover', onPreviewHover, true);
    document.body.addEventListener('focusin', onPreviewHover, true);

  /* ===== CLOUD_DOWNLOAD_ACCEL_V1（fix111）：大檔改用多條連線分段下載 =====
     為什麼要做：面板→使用者的檔案原本是「單一 TCP 連線」的原生下載。單一連線的吞吐量受
     頻寬延遲乘積（BDP）與路徑上的排隊／丟包限制——自己的頻寬再寬，單一大檔常常只跑到
     其中一小部分。影音教材動輒幾百 MB，這裡的差距最有感（雲端硬碟回報的「單一大檔慢」）。

     怎麼做：只在大檔（≥ DL_ACCEL_MIN_BYTES）且瀏覽器支援「串流寫檔」
     （File System Access API：桌機 Chrome／Edge）時，把檔案切成 DL_ACCEL_STREAMS 段，
     每段由一條連線以 DL_ACCEL_FETCH_BYTES 的 Range 請求連續抓取，邊抓邊按順序寫進
     使用者選定的檔案。Range 由後端既有實作支援（RANGE_STREAM_V1：206 ＋ Content-Range），
     所以伺服器端一行都不用改。

     不影響既有功能的地方（這是重點）：
       * 小檔、手機瀏覽器、Safari／Firefox、省流量模式、離線 → **完全不攔截**，
         照舊走 <a href> 的原生下載。
       * 使用者在儲存對話框按取消 → 什麼都不做（不會偷偷改成原生下載）。
       * 任何一段失敗（本段重試 DL_ACCEL_RETRY 次仍失敗）、伺服器不支援分段（回 200）、
         檔案在過程中變動（416）→ **自動退回原生下載**，使用者一定拿得到檔案。
       * 完成後才 close()；中途失敗或取消一定 abort()，不留下半個檔案假裝成功。 */
  const DL_ACCEL_MIN_BYTES = 32 * 1024 * 1024;      // 小於此大小不值得（原生下載本來就快）
  const DL_ACCEL_STREAMS = 4;                      // 4 條連線（再多對通道／學校端沒幫助）
  const DL_ACCEL_FETCH_BYTES = 8 * 1024 * 1024;    // 每條連線一次抓 8 MB，失敗只要重抓這一段
  const DL_ACCEL_RETRY = 2;                        // 單段重試次數
  const DL_ACCEL_QUEUE_MAX = 16 * 1024 * 1024;     // 單一 worker 先在記憶體排隊的上限（背壓）
  /* 寫入緩衝：`FileSystemWritableFileStream.write()` 每一次呼叫都有固定成本（跨行程、可能伴隨
     磁碟 flush），而 fetch 串流給的塊常常只有 16～64 KB。照原樣「一塊寫一次」會讓寫入端變成
     速度天花板（實測：57.7 MB 的檔案只跑到 117 KB/s）。累積到 1 MB 再寫，把呼叫次數砍掉
     一到兩個數量級；順序完全不變（同一個段內依序 append）。 */
  const DL_ACCEL_WRITE_BYTES = 1024 * 1024;
  /* DL_ACCEL_DIAG：`?dlaccel=0` 強制走原生下載（同一顆檔案做 A/B 對照）；
     `?dlaccel=1` 連小檔也走加速（測試用）。也可以寫進 localStorage 的 tron_dl_accel。 */
  const DL_ACCEL_PREF_KEY = 'tron_dl_accel';

  function dlAccelSupported(){
    return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
  }
  function dlAccelOverride(){
    try {
      const q = new URLSearchParams(location.search).get('dlaccel');
      if (q === '0' || q === '1') return q;
      const stored = localStorage.getItem(DL_ACCEL_PREF_KEY);
      if (stored === '0' || stored === '1') return stored;
    } catch (_) {}
    return '';
  }
  function dlAccelWanted(size){
    if (!dlAccelSupported()) return false;
    const override = dlAccelOverride();
    if (override === '0') return false;                       // 使用者要對照原生下載
    if (override === '1') return true;                        // 測試用：小檔也加速
    if (!(Number(size) >= DL_ACCEL_MIN_BYTES)) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (navigator.connection && navigator.connection.saveData) return false;
    return true;
  }

  /* 進度面板：一律用 DOM API 建立（這頁的 CSP 有 require-trusted-types-for 'script'，
     不去碰 innerHTML 最保險）。 */
  let _dlAccelPanel = null;
  function dlAccelPanel(){
    if (_dlAccelPanel) return _dlAccelPanel;
    const box = document.createElement('div');
    box.className = 'dl-accel';
    box.id = 'dlAccelPanel';
    box.hidden = true;
    const top = document.createElement('div'); top.className = 'dl-accel-top';
    const name = document.createElement('div'); name.className = 'dl-accel-name';
    const cancel = document.createElement('button'); cancel.type = 'button';
    cancel.className = 'dl-accel-cancel'; cancel.textContent = '取消';
    const bar = document.createElement('div'); bar.className = 'dl-accel-bar';
    const fill = document.createElement('span');
    const note = document.createElement('div'); note.className = 'dl-accel-note';
    /* DL_ACCEL_DIAG：第二行給「診斷用」的數字（每條連線的速度、協定、寫入速度）。
       平常使用者不必看懂，但「下載很慢」時這一行能直接指出是網路還是寫檔的問題。 */
    const diag = document.createElement('div'); diag.className = 'dl-accel-diag';
    bar.appendChild(fill);
    top.appendChild(name); top.appendChild(cancel);
    box.appendChild(top); box.appendChild(bar); box.appendChild(note); box.appendChild(diag);
    ownLayer.appendChild(box);
    _dlAccelPanel = { box, name, cancel, fill, note, diag };
    return _dlAccelPanel;
  }

  /* 每一條連線一個佇列：worker 抓到的位元組排隊等寫入，寫入端按「段」順序消耗。
     佇列會計數**還沒被寫入**的位元組（room()），滿了就讓 worker 暫停——記憶體不會被吃掉。

     ⚠️ 這裡的位元組數只能在「真的進佇列」時累加、在「真的被取走」時扣掉。第一版寫成
     「push 就先加、直接交給等在門口的消費者時忘了扣」→ 計數愈滾愈大 → worker 被 room()
     永久擋住、寫入端也在等下一塊（互相等死，實測會停在寫入兩塊的地方）。
     `checks/materials_download_check.py` 的大檔案例（比對 sha256）就是抓這個的。 */
  function dlAccelQueue(){
    const items = [];
    let bytes = 0, ended = false, failure = null, waiter = null;
    const room = [];
    function releaseRoom(){
      if (bytes <= DL_ACCEL_QUEUE_MAX && room.length) room.splice(0).forEach(fn => fn());
    }
    return {
      push(chunk){
        // 消費者在等 → 直接交給它（這塊沒有進佇列，不能計入未寫入的量）。
        if (waiter){ const w = waiter; waiter = null; w(chunk); return; }
        bytes += chunk.byteLength;
        items.push(chunk);
      },
      end(){ ended = true; if (waiter){ const w = waiter; waiter = null; w(null); } },
      fail(err){ if (!failure) failure = err; if (waiter){ const w = waiter; waiter = null; w(null); } },
      room(){ if (bytes <= DL_ACCEL_QUEUE_MAX) return Promise.resolve(); return new Promise(r => room.push(r)); },
      take(){
        if (failure) return Promise.reject(failure);
        if (items.length){ const v = items.shift(); bytes -= v.byteLength; releaseRoom(); return Promise.resolve(v); }
        if (ended) return Promise.resolve(null);
        return new Promise(resolve => { waiter = resolve; });
      }
    };
  }

  /* DL_ACCEL_NAME_V1（fix113）：存檔對話框的建議名稱**一定要帶原本的副檔名**。
     為什麼：`.exe` 這種檔案少了 `.exe` 就不能執行（Windows 靠副檔名決定怎麼開），
     而使用者上傳的可執行檔正是最在意「下載回來能不能用」的一類。
     來源順序：清單給的 name → 沒有的話從路徑取檔名；兩者都沒有副檔名就補上路徑的副檔名。 */
  function dlAccelSafeName(path, name){
    const raw = String(name || '').trim();
    const fromPath = String(path || '').split('/').pop() || '';
    let out = raw || fromPath || 'download';
    out = out.split(/[\\/]/).pop().trim();          // 不讓路徑分隔字元混進檔名
    if (!out || out === '.' || out === '..') out = fromPath || 'download';
    const ext = (fromPath.match(/\.[^./\\]+$/) || [''])[0];
    if (ext && !out.toLowerCase().endsWith(ext.toLowerCase())) out += ext;
    return out;
  }

  let _dlAccelBusy = false;

  /* 退回原生下載：另建一個「沒有 data-download」的 <a> 點下去 —— 上面那支委派監聽
     因此不會再攔一次，行為與原本的 <a href> 完全相同。 */
  /* IPHONE_BLOB_DOWNLOAD_V1：手機 PWA（iOS）上 <a href download> 會把整個 App 導航到檔案網址，
     iOS 以全螢幕檢視器打開且沒有返回鍵，使用者找不到下載按鈕。改成：先 fetch 成 blob，
     完成後直接叫出系統分享（iOS 可「儲存到檔案」）；若被擋，再按一次下載即可。
     只在 iOS 或 standalone（主畫面 App）啟用；桌機與 Android 維持原生下載。 */
  function dlBlobPreferred(){
    try {
      const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
      if (/iPhone|iPad|iPod/.test(ua)) return true;
      // iPadOS 13+ 的 Safari 預設送出 Macintosh UA，要用觸控點數分辨。
      if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
    } catch (_) {}
    return false;
  }
  function dlSaveBlob(blob, label){
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = label;
    a.rel = 'noopener';
    a.style.display = 'none';
    ownLayer.appendChild(a);
    try { a.click(); } finally {
      setTimeout(() => { a.remove(); URL.revokeObjectURL(objUrl); }, 4000);
    }
  }
  /* 把 blob 交給系統分享選單（iOS：「儲存到檔案」）。
     iOS 只允許在點擊手勢內叫出分享；若等待下載後被擋（NotAllowedError），
     不再顯示按鈕，而是把檔案留在記憶體，使用者再按一次「下載」就直接分享。 */
  let _dlPending = null;   // { path, blob, label }：已備妥、等使用者再按一次的檔案
  function dlDeliverBlob(blob, label, path){
    let file = null;
    let canShareFile = false;
    try {
      file = new File([blob], label, { type: blob.type || 'application/octet-stream' });
      canShareFile = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch (_) { canShareFile = false; }
    if (!canShareFile) {
      dlSaveBlob(blob, label);
      toast('已開始下載：' + label, true);
      return;
    }
    navigator.share({ files: [file], title: label }).then(function(){
      _dlPending = null;
      toast('已開啟分享選單，選「儲存到檔案」即可保存。', true);
    }).catch(function(err){
      if (err && err.name === 'AbortError') return;   // 使用者自己關掉分享選單
      if (err && err.name === 'NotAllowedError') {
        _dlPending = { path: path, blob: blob, label: label };
        toast('「' + label + '」已準備好，請再按一次「下載」。', true);
        return;
      }
      dlSaveBlob(blob, label);
      toast('已開始下載：' + label, true);
    });
  }

  /* 抓檔案位元組：同一檔案只抓一次（進行中的工作會被共用），抓好就放進預覽快取。 */
  var _dlInflight = {};
  function dlFetchBytes(url, path){
    if (path){
      const cached = previewCacheGet(path);
      if (cached && cached.length) return Promise.resolve(cached);
      if (_dlInflight[path]) return _dlInflight[path];
    }
    const job = fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function(res){
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.arrayBuffer();
    }).then(function(buf){
      const bytes = new Uint8Array(buf);
      if (path) previewCachePut(path, bytes);
      return bytes;
    }).finally(function(){
      if (path) delete _dlInflight[path];
    });
    if (path) _dlInflight[path] = job;
    job.catch(function(){});   // 預抓失敗不該變成未處理的例外；點擊時會再報錯
    return job;
  }
  async function dlBlobDownload(url, name, path){
    const label = name || '檔案';
    // 上一次已備妥、被擋住的檔案：這一下點擊仍在手勢內，直接分享。
    if (_dlPending && _dlPending.path === path) {
      const r = _dlPending;
      _dlPending = null;
      dlDeliverBlob(r.blob, r.label, path);
      return;
    }
    // 已在記憶體（預抓或剛預覽過）：沒有任何 await，分享仍在點擊手勢內。
    const cached = path ? previewCacheGet(path) : null;
    if (cached && cached.length) {
      dlDeliverBlob(new Blob([cached]), label, path);
      return;
    }
    // 還沒抓完：點擊後等下載完成再分享（iOS 可能會擋，見 dlDeliverBlob）。
    toast('正在準備「' + label + '」…', true);
    let bytes = null;
    try {
      bytes = await dlFetchBytes(url, path);
    } catch (err) {
      toast('下載失敗（' + ((err && err.message) || '未知錯誤') + '）。可稍後再試。', false);
      return;
    }
    dlDeliverBlob(new Blob([bytes]), label, path);
  }

  function dlAccelNativeFallback(url, reason){
    if (reason) toast(reason, false);
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.style.display = 'none';
    ownLayer.appendChild(a);
    try { a.click(); } finally { setTimeout(() => a.remove(), 0); }
  }

  /* 回傳 true＝已處理（成功、取消，或已自行退回原生）；false＝請呼叫端退回原生下載。 */
  async function dlAccelStart(f, url){
    if (_dlAccelBusy){ toast('已經有一個加速下載在進行中', false); return true; }
    /* 儲存對話框必須在使用者手勢的當下開（await 之前不能插其他 await）。 */
    let handle = null;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: dlAccelSafeName(f.path, f.name),
        id: 'tronMaterialsDownload'
      });
    } catch (err) {
      if (err && err.name === 'AbortError') return true;   // 使用者按取消 → 尊重他
      return false;                                        // 其他原因（不支援／權限）→ 退回原生
    }

    const size = Number(f.size || 0);
    const per = Math.ceil(size / DL_ACCEL_STREAMS);
    const ranges = [];
    for (let start = 0; start < size; start += per) {
      ranges.push({ start: start, end: Math.min(size - 1, start + per - 1) });
    }
    if (!ranges.length) return false;

    let writable = null;
    try {
      writable = await handle.createWritable();
    } catch (err) {
      return false;
    }

    _dlAccelBusy = true;
    const panel = dlAccelPanel();
    panel.box.hidden = false;
    panel.box.classList.remove('dl-accel-done');
    panel.name.textContent = f.name || '下載中';
    panel.note.textContent = '準備中…';
    if (panel.diag) panel.diag.textContent = '';
    panel.fill.style.width = '0%';
    panel.cancel.hidden = false;

    const controller = new AbortController();
    const queues = ranges.map(() => dlAccelQueue());
    /* DL_ACCEL_DIAG：分開量「網路」與「寫入磁碟」兩種速度，並記每條連線各自的近況速度。
       為什麼要這個：只看到「合計 117 KB/s」無法判斷是網路慢、還是寫檔慢——
       四條連線都一樣慢＝路徑／伺服器端；只有寫入遠低於網路＝瀏覽器寫檔那一側。 */
    const state = { error: null, cancelled: false, written: 0, net: 0 };
    const conn = ranges.map(() => ({ net: 0, mark: Date.now(), markBytes: 0, speed: 0 }));
    let proto = '';
    const startedAt = Date.now();
    let lastPaint = 0;
    let winMark = startedAt, winNet = 0, winWritten = 0, netSpeed = 0, writeSpeed = 0;

    function noteLine2(){
      const parts = [];
      if (conn.length > 1){
        parts.push('連線 ' + conn.map(c => sizeLabel(c.speed) + '/s').join('・'));
      }
      if (proto) parts.push(proto === 'h2' ? 'HTTP/2' : (proto === 'http/1.1' ? 'HTTP/1.1' : proto));
      parts.push('寫入磁碟 ' + sizeLabel(writeSpeed) + '/s');
      return parts.join('　｜　');
    }
    function paint(force){
      const now = Date.now();
      if (!force && now - lastPaint < 200) return;
      const dt = (now - winMark) / 1000;
      if (dt >= 1){                       // 近況速度：每秒重算一次（不是從頭平均）
        netSpeed = (state.net - winNet) / dt;
        writeSpeed = (state.written - winWritten) / dt;
        winMark = now; winNet = state.net; winWritten = state.written;
      }
      conn.forEach(c => {
        const cdt = (now - c.mark) / 1000;
        if (cdt >= 2){ c.speed = (c.net - c.markBytes) / cdt; c.mark = now; c.markBytes = c.net; }
      });
      lastPaint = now;
      const pct = size > 0 ? Math.min(100, Math.round(state.written / size * 100)) : 0;
      panel.fill.style.width = pct + '%';
      /* 剩餘時間用「近況」估：剛開始那一瞬間資料量太少（例如只寫了 32 KB），
         用累積平均會算出「剩約 1072 秒」這種離譜數字。累積到 1 MB 之後才顯示。 */
      let rate = Math.max(netSpeed, writeSpeed);
      if (!(rate > 0)) rate = state.written / Math.max(0.25, (now - startedAt) / 1000);
      const eta = (pct < 100 && state.written >= 1024 * 1024 && rate > 0)
        ? '　剩約 ' + Math.ceil(Math.max(0, (size - state.written) / rate)) + ' 秒' : '';
      panel.note.textContent = pct + '%　' + sizeLabel(state.written) + '／' + sizeLabel(size)
        + '　' + sizeLabel(rate) + '/s' + eta;
      if (panel.diag) panel.diag.textContent = noteLine2();
    }
    function stop(err){
      if (state.error || state.cancelled) return;
      state.error = err || new Error('download stopped');
      try { controller.abort(); } catch (_) {}
      queues.forEach(q => q.fail(state.error));
    }
    panel.cancel.onclick = () => {
      if (state.error || state.cancelled) return;
      state.cancelled = true;
      try { controller.abort(); } catch (_) {}
      queues.forEach(q => q.fail(new Error('cancelled')));
    };

    async function worker(range, index){
      const queue = queues[index];
      try {
        let off = range.start;
        while (off <= range.end){
          if (state.error || state.cancelled) return;
          const last = Math.min(off + DL_ACCEL_FETCH_BYTES - 1, range.end);
          let attempt = 0, advanced = false;
          while (!advanced){
            attempt += 1;
            try {
              const res = await fetch(url, {
                headers: { 'Range': 'bytes=' + off + '-' + last },
                credentials: 'same-origin',
                cache: 'no-store',
                signal: controller.signal
              });
              /* DL_ACCEL_DIAG：記下實際走哪一種協定（HTTP/2 是**同一條連線**多工，
                 所以「4 條連線」在 h2 下不等於 4 條獨立連線——這件事對判斷很重要）。 */
              if (!proto){
                try {
                  /* performance entry 的 name 是**絕對網址**（我們傳進 fetch 的是相對路徑）。 */
                  const abs = new URL(url, location.href).href;
                  const entries = performance.getEntriesByName(abs);
                  const lastEntry = entries[entries.length - 1];
                  if (lastEntry && lastEntry.nextHopProtocol) proto = lastEntry.nextHopProtocol;
                } catch (_) {}
              }
              if (res.status !== 206){
                try { if (res.body) await res.body.cancel(); } catch (_) {}
                throw new Error('伺服器回 HTTP ' + res.status + '（沒有分段內容）');
              }
              const reader = res.body.getReader();
              let got = 0;
              for (;;){
                const part = await reader.read();
                if (part.done) break;
                if (part.value && part.value.byteLength){
                  queue.push(part.value);
                  got += part.value.byteLength;
                  state.net += part.value.byteLength;
                  conn[index].net += part.value.byteLength;
                  await queue.room();          // 背壓：寫入端還沒追上就先停手
                }
              }
              if (got !== last - off + 1) throw new Error('分段長度不符（收到 ' + got + '，預期 ' + (last - off + 1) + '）');
              off = last + 1;
              advanced = true;
            } catch (err) {
              if (state.error || state.cancelled || (err && err.name === 'AbortError')) return;
              if (attempt > DL_ACCEL_RETRY){ stop(err); return; }
              await new Promise(r => setTimeout(r, 400 * attempt));
            }
          }
        }
        queue.end();
      } catch (err) {
        stop(err);
      }
    }

    try {
      paint(true);
      const workers = ranges.map((range, i) => worker(range, i));
      for (let i = 0; i < queues.length; i++){
        let buf = [], bufBytes = 0;
        const flush = async () => {
          if (!bufBytes) return;
          let out = buf[0];
          if (buf.length > 1){                 // 合併成一塊再寫（見 DL_ACCEL_WRITE_BYTES 的說明）
            out = new Uint8Array(bufBytes);
            let at = 0;
            for (const piece of buf){ out.set(piece, at); at += piece.byteLength; }
          }
          buf = []; bufBytes = 0;
          await writable.write(out);
        };
        for (;;){
          const chunk = await queues[i].take();
          if (chunk === null){ await flush(); if (state.error) throw state.error; break; }
          if (state.cancelled) throw new Error('cancelled');
          buf.push(chunk);
          bufBytes += chunk.byteLength;
          state.written += chunk.byteLength;
          if (bufBytes >= DL_ACCEL_WRITE_BYTES) await flush();
          paint(false);
        }
      }
      await Promise.all(workers);
      if (state.error) throw state.error;
      if (state.cancelled) throw new Error('cancelled');
      if (state.written !== size) throw new Error('寫入長度不符（' + state.written + '／' + size + '）');
      await writable.close();
      paint(true);
      const secs = Math.max(0.25, (Date.now() - startedAt) / 1000);
      panel.box.classList.add('dl-accel-done');
      panel.cancel.hidden = true;
      panel.name.textContent = '✓ 已儲存 ' + (f.name || '');
      panel.note.textContent = sizeLabel(size) + '　平均 ' + sizeLabel(size / secs) + '/s'
        + '（' + DL_ACCEL_STREAMS + ' 條連線' + (proto ? '・' + (proto === 'h2' ? 'HTTP/2' : proto) : '') + '）';
      setTimeout(() => { if (!_dlAccelBusy) panel.box.hidden = true; }, 8000);
      return true;
    } catch (err) {
      try { if (writable.abort) await writable.abort(); } catch (_) {}
      if (state.cancelled){
        panel.cancel.hidden = true;
        panel.name.textContent = '已取消下載';
        panel.note.textContent = '沒有儲存任何內容';
        setTimeout(() => { panel.box.hidden = true; }, 4000);
        return true;
      }
      console.warn('[materials] 加速下載失敗，改用一般下載', err);
      panel.box.hidden = true;
      return false;
    } finally {
      _dlAccelBusy = false;
    }
  }

    /* IPHONE_BLOB_DOWNLOAD_V1：手指一按下就開始抓檔案（比 click 早約 100～300 ms），
       讓點擊當下檔案多半已在記憶體，分享就能一鍵叫出。 */
    document.body.addEventListener('pointerdown', e => {
      if (!dlBlobPreferred()) return;
      const dlLink = e.target.closest ? e.target.closest('a[data-download]') : null;
      if (!dlLink || dlAccelOverride() === '0' || dlAccelWanted(dlLink.dataset.size)) return;
      dlFetchBytes(dlLink.getAttribute('href'), dlLink.dataset.download || '').catch(() => {});
    }, { passive: true });

    document.body.addEventListener('click', e => {
      /* CLOUD_DOWNLOAD_ACCEL_V1（fix111）：大檔＋支援串流寫檔 → 多連線分段下載；
         其餘情況完全不攔截（照舊原生下載）。 */
      const accelLink = e.target.closest ? e.target.closest('a[data-download]') : null;
      /* IPHONE_BLOB_DOWNLOAD_V1：iOS／主畫面 App 不走原生 <a> 導航（會跳全螢幕檢視器）。 */
      if (accelLink && !e.defaultPrevented && dlAccelOverride() !== '0' &&
          !dlAccelWanted(accelLink.dataset.size) && dlBlobPreferred()){
        e.preventDefault();
        dlBlobDownload(accelLink.getAttribute('href'), accelLink.dataset.name || accelLink.dataset.download || '', accelLink.dataset.download || '');
        return;
      }
      if (accelLink && !e.defaultPrevented && dlAccelWanted(accelLink.dataset.size)){
        const accelUrl = accelLink.getAttribute('href');
        e.preventDefault();
        dlAccelStart({
          name: accelLink.dataset.name || accelLink.dataset.download || '下載',
          path: accelLink.dataset.download,
          size: Number(accelLink.dataset.size || 0)
        }, accelUrl).then(ok => {
          if (ok === false) dlAccelNativeFallback(accelUrl, '加速下載未完成，改用一般下載');
        });
        return;
      }
      if (handleOpsClick(e)) return;
      const toggle = e.target.closest('.drive-menu');
      if (toggle) {
        const card = toggle.closest('.file-card,.folder-card,#listBody tr[data-drag-path]');
        showDriveSheet(card,toggle);
        return;
      }
      const head = e.target.closest('.file-head');
      if (head && matchMedia('(max-width:820px), (min-width:1000px)').matches && !e.target.closest('button,input,label,a')) {
        const card = head.closest('.file-card');
        (card.querySelector('[data-preview]') || card.querySelector('.drive-menu')).click();
        return;
      }
      const moreBtn = e.target.closest ? e.target.closest('[data-more-toggle]') : null;
      if (moreBtn) {
        const card = moreBtn.closest('.file-card');
        const panel = card ? card.querySelector('.file-more') : null;
        if (panel) { panel.hidden = !panel.hidden; moreBtn.setAttribute('aria-expanded', String(!panel.hidden)); }
        return;
      }
      const open = e.target.closest('[data-open-folder]');
      if (open && !e.target.closest('button,a,input,label')) return setFolder(open.dataset.openFolder);
      const btn = e.target.closest('[data-folder],[data-delete-file],[data-delete-folder],[data-preview],[data-share]');
      if (!btn) return;
      if (btn.dataset.folder !== undefined) return setFolder(btn.dataset.folder);
      if (btn.dataset.deleteFile) return delFile(btn.dataset.deleteFile);
      if (btn.dataset.deleteFolder) return delFolder(btn.dataset.deleteFolder);
      if (btn.dataset.preview) return preview(btn.dataset.preview);
      if (btn.dataset.share) return shareFile(btn.dataset.share);
    });

    const drop = q('dropzone');
    if (drop) {
      // UPLOAD_DESKTOP_FIX_V1（fix50）：桌機常駐的拖放區也可以直接點擊（＝選檔）。
      drop.onclick = pickFiles;
      drop.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); pickFiles(); }
      };
      ['dragenter','dragover'].forEach(n => document.addEventListener(n, e => { if (hasMovePayload(e)) return; e.preventDefault(); drop.classList.add('dragover'); }));
      document.addEventListener('dragleave', e => { if (e.clientX === 0 && e.clientY === 0) drop.classList.remove('dragover'); });
      document.addEventListener('drop', e => {
        e.preventDefault();
        drop.classList.remove('dragover');
        if (e.dataTransfer && e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
      });
    }

    const folderParam = new URLSearchParams(location.search).get('folder');
    if (folderParam) currentFolder = norm(folderParam);

    loadFiles();
    // PREVIEW_WARM_IDLE_V1（fix52）：閒置時先把 PDF.js／office-view 準備好。
    /* Viewer loads files only on explicit preview. */
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 6/13 ── */

(function(){
  function tok(){
    return '';
  }
  function patch(){
    var t=tok();
    root.querySelectorAll('a[href="/admin"],a[href="/admin/"],a[href="/admin#overview"],a[href^="/admin?"]').forEach(function(a){
      try{
        var u=new URL(a.getAttribute('href'), location.origin);
        if(!(u.pathname==='/admin'||u.pathname==='/admin/'||u.pathname==='/admin/dashboard')) return;
        // F-03: token removed, auth via HttpOnly cookie
        if(!u.hash) u.hash='overview';
        a.setAttribute('href', u.pathname+u.search+u.hash);
      }catch(_){}
    });
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', patch);
  else patch();
  setTimeout(patch, 200);
})();


/* ── INLINE SCRIPT 7/13 ── */

(function(){
  if(window.FILES_MOBILE_HEADER_BACK_V1) return;
  window.FILES_MOBILE_HEADER_BACK_V1 = true;
  function tok(){
    return '';
  }
  function href(){
    var t=tok();
    return '/admin#overview';
  }
  function tidy(){
    // FILES_DESKTOP_DASH_BTN_V1：這段只整理手機頂欄，不要把電腦版「重新整理」藏掉。
    if(window.matchMedia && !window.matchMedia('(max-width:820px)').matches) return;
    var top=root.querySelector('.top-actions');
    if(top){
      Array.prototype.slice.call(top.children).forEach(function(n){
        if(n.id==='dashboardLink') return;
        n.style.display='none';
      });
      var a=q('dashboardLink');
      if(!a){
        a=document.createElement('a');
        a.id='dashboardLink';
        a.className='button primary';
        top.appendChild(a);
      }
      a.textContent='返回控制台';
      a.href=href();
      a.style.display='inline-flex';
    }
    var dash=q('mDashboard');
    if(dash){
      dash.style.display='none';
      dash.setAttribute('hidden','hidden');
    }
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', tidy);
  else tidy();
  setTimeout(tidy, 80);
  setTimeout(tidy, 400);
  try{ new MutationObserver(tidy).observe(document.documentElement,{childList:true,subtree:true}); }catch(_){}
})();


/* ── INLINE SCRIPT 8/13 ── */

(function(){
  if(window.FILES_TOP_BACK_V2) return;
  window.FILES_TOP_BACK_V2 = true;
  function tok(){
    try{
      return ''; // F-03: token removed
    }catch(_){ return ''; }
  }
  function ensure(){
    var header = root.querySelector('header.topbar, header, .topbar');
    if(!header) return;
    var btn = q('filesBackDashboardBtn');
    if(!btn){
      btn = document.createElement('button');
      btn.id = 'filesBackDashboardBtn';
      btn.type = 'button';
      header.appendChild(btn);
    }else if(btn.parentElement !== header){
      header.appendChild(btn);
    }
    // MOBILE_FILES_BACK_BUTTON_V2: 頂欄這顆為「回上一層」資料夾(非回控制台)。
    btn.className = 'button secondary';
    btn.setAttribute('type','button');
    btn.title = '回上一層資料夾';
    btn.innerHTML = '<svg class="btn-ico" viewBox="0 0 24 24"><path d="M12 19V5"></path><path d="m5 12 7-7 7 7"></path></svg>上一層';
    btn.removeAttribute('href');
    btn.removeAttribute('hidden');
    btn.style.display = '';

    // 手機版頂欄不需要右上角返回控制台按鈕（底部導覽列已有返回控制台）
    var dashBtn = q('mBackDashboardBtn');
    if(dashBtn) dashBtn.remove();
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensure);
  else ensure();
  setTimeout(ensure, 60);
  setTimeout(ensure, 300);
})();


/* ── INLINE SCRIPT 9/13 ── */

/* MATERIALS_PARTICLES_V1: 複製 dashboard 的粒子光點動畫 */
(function(){
  'use strict';
  if(window.FILES_PARTICLES_V1 || matchMedia('(max-width:820px), (min-width:1000px)').matches) return;
  window.FILES_PARTICLES_V1 = true;
  var raf = 0, particles = [];
  function darkMode(){
    return document.documentElement.getAttribute('data-theme')==='dark' ||
      document.documentElement.classList.contains('dark-mode') ||
      (window.matchMedia && matchMedia('(prefers-color-scheme:dark)').matches);
  }
  function resize(c){
    var dpr = Math.min(window.devicePixelRatio||1, 2);
    c.width = Math.floor(window.innerWidth*dpr);
    c.height = Math.floor(window.innerHeight*dpr);
    c.style.width = window.innerWidth+'px';
    c.style.height = window.innerHeight+'px';
    var ctx = c.getContext('2d'); if(ctx) ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  function init(c){
    particles = [];
    var count = Math.min(90, Math.floor((window.innerWidth*window.innerHeight)/16000));
    for(var i=0;i<count;i++){
      particles.push({
        x: Math.random()*window.innerWidth,
        y: Math.random()*window.innerHeight,
        s: Math.random()*2.2+.8,
        vx: (Math.random()-.5)*.36,
        vy: (Math.random()-.5)*.36,
        a: Math.random()*.18+.05
      });
    }
  }
  function loop(){
    var c = q('filesBgParticlesV1');
    if(!c){ raf = 0; return; }
    var ctx = c.getContext('2d');
    ctx.clearRect(0,0,window.innerWidth,window.innerHeight);
    var fill = darkMode() ? 'rgba(226,239,255,' : 'rgba(37,99,235,';
    for(var i=0;i<particles.length;i++){
      var p = particles[i];
      p.x += p.vx; p.y += p.vy;
      if(p.x<0) p.x=window.innerWidth; if(p.x>window.innerWidth) p.x=0;
      if(p.y<0) p.y=window.innerHeight; if(p.y>window.innerHeight) p.y=0;
      ctx.fillStyle = fill + p.a + ')';
      ctx.beginPath(); ctx.arc(p.x,p.y,p.s,0,Math.PI*2); ctx.fill();
    }
    raf = requestAnimationFrame(loop);
  }
  function start(){
    if(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var c = q('filesBgParticlesV1');
    if(!c){
      c = document.createElement('canvas');
      c.id = 'filesBgParticlesV1';
      c.setAttribute('aria-hidden','true');
      document.body.prepend(c);
    }
    var ctx = c.getContext('2d'); if(!ctx || raf) return;
    resize(c); init(c);
    raf = requestAnimationFrame(loop);
    window.addEventListener('resize', function(){ if(c){ resize(c); init(c); } }, {passive:true});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();


/* ── INLINE SCRIPT 10/13 ── */

(function(){
  function init(){
    var btn = q('manageShares'); if(!btn) return;
    btn.addEventListener('click', function(){ location.href = '/admin/shares'; });
    fetch('/admin/api/shares', { credentials:'same-origin', cache:'no-store' })
      .then(function(r){ if(r.ok){ btn.classList.remove('hidden-init'); } })
      .catch(function(){});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 11/13 ── */

(function(){
  function setup(){
    var bar = q('mobilebar'); if(!bar) return;
    bar.style.transition = 'transform .25s ease';
    var last = 0;
    function apply(y){
      var down = y > last + 4;
      var up = y < last - 4;
      if(down && y > 80){ bar.style.transform = 'translateY(calc(100% + 24px))'; }
      else if(up){ bar.style.transform = ''; }
      if(down || up) last = y;
    }
    window.addEventListener('scroll', function(){ apply(window.scrollY || document.documentElement.scrollTop); }, {passive:true});
    var c = root.querySelector('.content');
    if(c) c.addEventListener('scroll', function(){ apply(c.scrollTop); }, {passive:true});
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup);
  else setup();
})();


/* ── INLINE SCRIPT 12/13 ── */

(function(){
  function size(){
    var bar = q('mobilebar');
    var sp = q('mobileBottomSpacer');
    if(!sp) return;
    if(!bar){ sp.style.height='0px'; return; }
    var visible = getComputedStyle(bar).display !== 'none';
    sp.style.height = visible ? (bar.offsetHeight + 24) + 'px' : '0px';
  }
  function bind(){ size(); window.addEventListener('resize', size); window.addEventListener('load', size);
    setTimeout(size, 300); setTimeout(size, 1000); }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();


/* ── INLINE SCRIPT 13/13 ── */

(()=>{
 const get=id=>q(id);
 const wide=matchMedia('(min-width:1000px)');
 const nav=root.querySelector('.sidebar .nav');
 const moves=[
  [get('importHere'),nav,get('folderNav')],[get('manageShares'),nav,get('folderNav')],
  [get('summary'),get('pageTitle').parentElement],
  [get('sortBy').parentElement,get('filesHeading').parentElement]
 ].map(([node,parent,before])=>{
   const anchor=document.createComment(node.id);
   node.before(anchor);
   return ()=>wide.matches?parent.insertBefore(node,before||null):anchor.after(node);
 });
 const icons={
  navAll:'M2 19V5h8l2 3h10v11z',
  importHere:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  manageShares:'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2'
 };
 for(const [id,path] of Object.entries(icons)){
   get(id).insertAdjacentHTML('afterbegin','<svg class="drive-wide" width="22" height="22" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.7"><path d="'+path+'"/></svg>');
 }
 if(/Mac|iPhone|iPad/.test(navigator.platform))root.querySelector('.search-wrap kbd').textContent='⌘ K';
 function arrange(){moves.forEach(move=>move())}
 wide.addEventListener('change',arrange);
 arrange();
 document.addEventListener('keydown',e=>{
   if(!wide.matches)return;
   if(e.key==='Escape')get('newMenu').classList.remove('open');
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!root.querySelector('dialog[open],.modal.visible')){
     e.preventDefault();get('search').focus();get('search').select();
   }
 });
 document.addEventListener('click',e=>{
   if(!e.target.closest('.new-wrap'))get('newMenu').classList.remove('open');
 });
})();

    activePage = {
      dirty() { return false; },
      leave() {},
      dispose() { disposed = true; clearLifecycle(); },
    };
    return activePage;
  }

  if (window.TronclassWorkspacePages) {
    window.TronclassWorkspacePages.register(ROUTE_ID, ctx => createPage(ctx));
  }

  /* 獨立開啟（直接輸入網址或新分頁）：shell 掛載時不會走到這裡。 */
  function standaloneBoot() {
    if (document.documentElement.dataset.workspaceShell === '1') return;
    const region = document.querySelector('[data-workspace-content]');
    if (!region) return;
    const controller = new AbortController();
    createPage({ root: region, route: null, signal: controller.signal, standalone: true });
    window.addEventListener('pagehide', () => controller.abort(), { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', standaloneBoot, { once: true });
  } else {
    standaloneBoot();
  }
})();
