/* ══════════════════════════════════════════════════════════════════════════
   V6 App Shell navigation controller — PHASE 2.1
   --------------------------------------------------------------------------
   契約：只換主內容區；Header／Sidebar／背景光暈不變；不整頁重載、不閃白、
   不重複 Header、不產生多層捲動；頂層頁不顯示返回鈕與麵包屑；子頁走統一
   返回；簡單編輯用 Modal／Drawer；不使用 iframe；不引入框架。

   本檔是**唯一的**路由與生命週期正本。頁面不得自行實作導覽、自行攔截
   history 或自行重播 HTML 內的 <script>（CSP 會擋，且會重複初始化）。

   三層責任：
     1. Chrome   —— 背景光暈／麵包屑／返回／aria-current（全站共用）
     2. Router   —— 哪些 route 可在 shell 內掛載（routes.json 的 shell/host）
     3. Lifecycle—— AbortController／dirty／permitLeave／dispose／resume

   掛載流程（mountPage）刻意不使用 innerHTML 或任何 HTML 字串 sink：
   fetch → DOMParser 解析成惰性文件 → 只取 [data-workspace-content] →
   document.importNode 進 outlet。因此
     • CSP 的 script-src 'self' 不需要放寬，
     • Trusted Types 不需要新政策，
     • 被取回文件裡的 <script> 一律不會執行（腳本一律走 factory 白名單）。

   AUTHORIZATION 提醒：`permission` 只用來決定「顯示不顯示」。真正的授權
   永遠在 Rust handler（session／CSRF／admin／viewer）。前端判斷不得取代
   後端授權，也不得因為這裡的過濾而讓後端少檢查任何東西。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const root = document.documentElement;
  if (root.dataset.auth !== 'ok') return;
  if (window.TronclassWorkspace) return;

  /* ── 0. 常數 ─────────────────────────────────────────────────────────── */

  /** factory 與頁面專用 CSS 的唯一來源目錄；不接受任何其他路徑。 */
  const PAGE_ASSET_DIR = '/admin/static/workspace/pages/';
  /** 只允許 `name.js`／`name.css` 這種扁平檔名（杜絕 `..`、斜線、絕對路徑）。 */
  const PAGE_ASSET_NAME = /^[a-z0-9][a-z0-9-]*\.(js|css)$/;
  /** 內容區標記：遷移頁面必須把主內容包在這裡。 */
  const CONTENT_SELECTOR = '[data-workspace-content]';
  /** factory 註冊等待上限；逾時進入可重試的錯誤狀態。 */
  const FACTORY_TIMEOUT_MS = 8000;
  /** HTML 取回逾時；超時視為可重試的載入失敗。 */
  const FETCH_TIMEOUT_MS = 15000;

  /* ── 1. 純函式（無 DOM、無副作用；同時提供給離線自我測試） ───────────── */

  /** 去掉結尾斜線；空路徑視為 `/`。 */
  function normalizePath(path) {
    const trimmed = String(path || '').replace(/\/+$/, '');
    return trimmed || '/';
  }

  /**
   * 解析同源網址。跨來源、非 http(s)、或無法解析一律回 null（視為「不相符」，
   * 不拋錯、不修正）。保留 query 與 hash 給 router 比對。
   */
  function parseRouteUrl(raw, origin) {
    if (typeof raw !== 'string' || !raw) return null;
    try {
      const url = new URL(raw, origin);
      if (url.origin !== origin) return null;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return url;
    } catch {
      return null;
    }
  }

  /** 路由的「正規位址」：pathname(+search)(+hash)，用來當 history 與捲動的鍵。 */
  function canonicalKey(url) {
    if (!url) return '/';
    return normalizePath(url.pathname) + (url.search || '') + (url.hash || '');
  }

  /**
   * 以 pathname／hash 反查路由。同一條 pathname 可能對應多個 route
   * （`/admin` 底下 overview／accounts／attendance／maintenance 共用），
   * 因此先比 hash，再退回「沒有 hash 的那一個」。
   */
  function matchRoute(catalog, location, origin) {
    const path = normalizePath(location.pathname);
    const matches = [];
    for (const route of catalog) {
      const url = parseRouteUrl(route.url, origin);
      if (url && normalizePath(url.pathname) === path) matches.push({ route, url });
    }
    if (!matches.length) return null;
    const hash = location.hash || '';
    /* hash 為空時不可以拿 `'' === ''` 當「精確命中」——所有沒有 hash 的 route
       都會成立，實際選中的順序就變成 routes.json 的宣告順序。 */
    const exact = hash ? matches.find(entry => entry.url.hash === hash) : null;
    /* ROUTE_PLAIN_PREFERS_HOST_V1：`/admin` 同時對應 `entry`（登入入口，無 hash）
       與六個宿主分頁（各自帶 `#overview`…`#timetable`）。沒有 hash 時必須落在
       宿主頁的預設分頁——否則 shell 會把 `/admin` 當成未知 route，返回鍵、
       active 狀態與捲動還原就一起失效。 */
    const host = matches.find(entry => entry.route.host === true);
    const plain = matches.find(entry => !entry.url.hash);
    return (exact || host || plain || matches[0]).route;
  }

  /** 是否能在 shell 內掛載（需要 shell 旗標、factory 與可解析的網址）。 */
  function isMountable(route, origin) {
    return Boolean(
      route &&
      route.shell === true &&
      typeof route.factory === 'string' &&
      parseRouteUrl(route.url, origin)
    );
  }

  /** 是否為 shell 宿主（同一個 document 內以 data-view 分頁呈現）。 */
  function isHost(route) {
    return Boolean(route && route.host === true);
  }

  /* NATIVE_REDIRECT_V1：某些「分頁」實際上是整頁導向另一個網址（課表 →
     /admin/timetable）。這種分頁由**控制器**負責送出同一個 URL，而不是交給
     dashboard 自己的 legacy capture handler（它靠 textContent 比對「課表」，
     又用 stopImmediatePropagation 搶先），否則結果就取決於兩個 capture
     listener 誰先註冊。回傳整理過的絕對路徑字串，或 null。 */
  function nativeRedirectFor(route) {
    if (!route || !route.nativeRedirect) return null;
    const url = parseRouteUrl(route.nativeRedirect, location.origin);
    return url ? url.pathname + url.search + url.hash : null;
  }

  /* VIEW_TRIGGER_V1：`data-view` 只出現在 button 上（桌面 .tab 與手機底部導覽都是
     button），`data-switch` 則是舊版 dashboard 的分頁切換鈕。原本只認
     `.tab[data-view]`，手機底部導覽就整個被漏掉——那幾顆按鈕因此只走 dashboard
     自己的 switchView，控制器不 pushState、current() 也不更新。 */
  const VIEW_TRIGGER = '.tab[data-view], button[data-view], button[data-switch], [data-switch]';

  function viewTriggerOf(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const el = target.closest(VIEW_TRIGGER);
    if (!el) return null;
    const view = (el.dataset && (el.dataset.view || el.dataset.switch)) || null;
    return view ? { el, view } : null;
  }

  /** SHELL_REDIRECT_V1：由 view 名稱回推「要在 shell 內掛載的頁面」。
   *
   *  背景：課表（timetable）原本是 dashboard 的宿主分頁，用 nativeRedirect 整頁導向
   *  /admin/timetable。Phase 3.4 把課表遷進 shell 之後，這個分頁應該在 shell 內掛載，
   *  而不是整頁重載。做法是在 routes.json 給宿主分頁一個 shellRedirect（指向真正的
   *  shell 頁面路由），控制器看到就在原地導覽。
   *
   *  事件所有權：本檔的 click 監聽是 capture 階段（見檔案下方 addEventListener），
   *  一定比 dashboard 的 legacy bubble handler 先執行；接管時必須 preventDefault +
   *  stopImmediatePropagation，否則 legacy handler 仍會 location.href 把整頁帶走。 */
  function shellRedirectForView(view) {
    for (const route of catalog) {
      if (route.host === true && route.view === view && route.shellRedirect) {
        return catalog.find(r => r.id === route.shellRedirect) || null;
      }
    }
    return null;
  }

  /** 由 `data-view` / `data-switch` 的 view 名稱回推 nativeRedirect。 */
  function nativeRedirectForView(view) {
    if (!view) return null;
    for (const route of catalog) {
      if (route.host === true && route.view === view) return nativeRedirectFor(route);
    }
    return null;
  }

  /** 把 `"detection-schedule.js"` 變成可注入的 URL；不合法回 null。
   *  factory **只接受 .js**：`.css` 走 allowedStyleUrls，兩者不共用入口，
   *  避免哪天 routes.json 的 factory 被寫成 .css 還照樣注入 <script>。 */
  function pageAssetUrl(name) {
    if (typeof name !== 'string' || !PAGE_ASSET_NAME.test(name)) return null;
    if (!name.endsWith('.js')) return null;
    return PAGE_ASSET_DIR + name;
  }

  /** 頁面專用 CSS 只接受白名單目錄下的扁平檔名（不信任 routes.json 的任意字串）。 */
  function allowedStyleUrls(route) {
    const list = Array.isArray(route && route.styles) ? route.styles : [];
    const seen = new Set();
    const out = [];
    for (const href of list) {
      if (typeof href !== 'string' || href.indexOf(PAGE_ASSET_DIR) !== 0) continue;
      const name = href.slice(PAGE_ASSET_DIR.length);
      if (!PAGE_ASSET_NAME.test(name) || !name.endsWith('.css')) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      out.push(href);
    }
    return out;
  }

  /**
   * 把一次 fetch 的結果分類。這是 P1-05 的核心：只有真正的 HTML、
   * 且沒有被重導到別的頁面時才允許掛載。
   *   auth     → 401/403：導回登入，不得掛載
   *   redirect → 被重導（session 過期／封禁頁）：跟隨伺服器的決定，不得掛載
   *   error    → 其他失敗
   *   not-html → JSON／圖片／下載等：不得掛載
   *   ok       → 可掛載
   */
  function classifyFetch({ status, ok, isHtml, finalPath, wantPath }) {
    if (status === 401 || status === 403) return 'auth';
    if (!ok) return 'error';
    if (typeof finalPath === 'string' && typeof wantPath === 'string' &&
        normalizePath(finalPath) !== normalizePath(wantPath)) return 'redirect';
    if (!isHtml) return 'not-html';
    return 'ok';
  }

  /** 由 host route 取得要啟用的 dashboard `data-view`。 */
  function hostViewOf(route) {
    if (!route) return null;
    if (typeof route.view === 'string' && route.view) return route.view;
    return route.id === 'dashboard' ? 'overview' : route.id;
  }

  /** 比對用：忽略結尾斜線的完整 URL（含 query 與 hash）。 */
  function normalizeHref(href) {
    return String(href || '').replace(/\/+$/, '');
  }

  /**
   * POP_DIRECTION_V1：判斷這次 `popstate` 是「上一頁」還是「下一頁」。
   *
   * 瀏覽器不會告訴我們方向，但我們自己維護了一份造訪堆疊，所以只要看落點
   * 是堆疊的前一格還是後一格就知道。判斷錯方向的代價是「取消離頁後反而真的
   * 離開了」，所以兩個都對不上時一律當成「上一頁」（最常見的操作），並由呼叫
   * 端把堆疊重設成單一元素。
   *
   * @returns {'back'|'forward'|'unknown'}
   */
  function classifyPop(href, stack, position) {
    if (!Array.isArray(stack) || typeof position !== 'number') return 'unknown';
    const target = normalizeHref(href);
    if (!target) return 'unknown';
    if (position > 0 && normalizeHref(stack[position - 1]) === target) return 'back';
    if (position < stack.length - 1 && normalizeHref(stack[position + 1]) === target) return 'forward';
    return 'unknown';
  }

  /**
   * 保留目前的 query string。
   *
   * 舊版 `writeHistory()` 一律寫入 routes.json 的 `url.href`，會把使用者手上
   * 的 `?token=…`、`?account_id=…` 之類參數默默丟掉。只有在「同一個 pathname」
   * 時才沿用（跨 pathname 的 query 屬於另一個頁面，沿用反而是錯的）。
   */
  function urlWithSearch(target, current) {
    if (!target) return null;
    if (!current || !current.search) return target;
    if (normalizePath(target.pathname) !== normalizePath(current.pathname)) return target;
    const next = new URL(target.href);
    next.search = current.search;
    return next;
  }

  const HELPERS = Object.freeze({
    normalizePath, parseRouteUrl, canonicalKey, matchRoute, isMountable, isHost,
    pageAssetUrl, allowedStyleUrls, classifyFetch, hostViewOf,
    normalizeHref, classifyPop, urlWithSearch,
  });

  /* ── 2. Factory 註冊表（頁面模組唯一的接入點） ───────────────────────── */

  const factories = new Map();      // routeId → factory
  const factoryWaiters = new Map(); // routeId → Set<{resolve, reject, timer}>

  function settleFactory(id, factory) {
    factories.set(id, factory);
    const waiters = factoryWaiters.get(id);
    if (!waiters) return;
    factoryWaiters.delete(id);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(factory);
    }
  }

  function waitForFactory(id, signal) {
    if (factories.has(id)) return Promise.resolve(factories.get(id));
    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const waiters = factoryWaiters.get(id);
          if (waiters) {
            waiters.delete(entry);
            if (!waiters.size) factoryWaiters.delete(id);
          }
          reject(new Error('頁面模組未註冊：' + id));
        }, FACTORY_TIMEOUT_MS),
      };
      entry.abandon = () => {
        clearTimeout(entry.timer);
        reject(new Error('aborted'));
      };
      if (!factoryWaiters.has(id)) factoryWaiters.set(id, new Set());
      factoryWaiters.get(id).add(entry);
      if (signal) {
        if (signal.aborted) entry.abandon();
        else signal.addEventListener('abort', () => entry.abandon(), { once: true });
      }
    });
  }

  /**
   * TronclassWorkspacePages.register(id, factory)
   *
   * 遷移頁面的 factory 由**外部白名單檔案**註冊（routes.json 的 `factory`），
   * 一律不是頁面 HTML 裡的 inline <script>。這是 P0-01 的修正：控制器不重播
   * 任何被取回文件的腳本，只呼叫明確註冊過的 factory。
   */
  window.TronclassWorkspacePages = Object.freeze({
    register(id, factory) {
      if (typeof id !== 'string' || typeof factory !== 'function') return false;
      settleFactory(id, factory);
      return true;
    },
    has(id) { return factories.has(id); },
  });

  /* ── 3. 狀態 ─────────────────────────────────────────────────────────── */

  const routeScope = new AbortController();
  const positions = new Map();     // canonicalKey → scrollY
  const styleLinks = new Map();    // routeId → <link>
  const factoryLoads = new Map();  // file → Promise
  /* HOST_VIEWS_FROM_REGISTRY_V1：宿主分頁清單由 routes.json 的 `view` 欄位推導。
     原本手寫的清單漏了 timetable 與 materials，點那兩個分頁時不會 pushState、
     也不會問 dirty，是「看起來沒事但歷史上一頁」的隱性 bug。實際存在與否
     仍以 DOM（#view-<name>）為準，registry 只提供候選。 */
  function hostViews() {
    const views = new Set();
    for (const route of catalog) {
      if (route.host !== true || !route.view) continue;
      /* NATIVE_REDIRECT_V1：有些分頁其實是「整頁前往另一個網址」（課表就是），
         由 dashboard 自己的 legacy handler 負責。控制器若也把它當成本地分頁，
         結果就會取決於兩個 capture listener 誰先註冊。這裡直接不認領。 */
      if (route.nativeRedirect) continue;
      if (document.getElementById('view-' + route.view)) views.add(route.view);
    }
    return views;
  }

  /* HISTORY_STACK_V1：自己維護的造訪堆疊（只放 URL，不放資料）。
     用途只有一個：判斷 popstate 的方向，才能在「取消離頁」時回到原本那一格。
     不寫進 sessionStorage —— 沙箱／私密模式下存取會丟錯，而且重新載入後
     堆疊本來就該重來（此時 popstate 會被視為 unknown，退回保守處理）。 */
  const historyStack = [location.pathname + location.search + location.hash];
  let historyPos = 0;
  let revertGuard = 0;             // >0 表示正在回捲，忽略下一個 popstate
  let leavePending = false;        // 避免 confirm 疊開

  let catalog = [];
  let currentId = null;            // 目前 route id（含 host route）
  let mountedId = null;            // 目前在 outlet 內掛載的 route id
  let scope = null;                // 目前頁面的 AbortController
  let owner = null;                // 目前頁面的 lifecycle owner
  let mountSeq = 0;                // 每次掛載＋1；用來作廢過期請求
  let replaying = false;
  let disposed = false;
  let warningAttached = false;
  let hostDirtyProvider = () => false;
  let ambient;

  /* ── 4. Chrome（背景光暈／麵包屑／返回／active） ─────────────────────── */

  const chrome = document.createElement('div');
  chrome.className = 'tc6-page-head';
  const crumbs = document.createElement('nav');
  crumbs.className = 'tc6-breadcrumb';
  crumbs.setAttribute('aria-label', '頁面位置');
  chrome.append(crumbs);

  const NAV_LINK_SELECTOR = [
    'header a[href]',
    'aside.sidebar a[href]',
    'aside[data-panel] a[href]',
    '.rail a[href]',
    '.nav a[href]',
    '.mobile-nav a[href]',
    '.mobilebar a[href]',
    '.sheet a[href]',
    /* NAV_TABS_ACTIVE_V1：dashboard 的桌面膠囊列（點名排程／作業／公告…）
       也是 <a href>，必須跟 Sidebar 用同一個 aria-current 正本。 */
    'nav.tabs a[href]',
  ].join(',');

  function routeById(id) {
    return catalog.find(candidate => candidate.id === id) || null;
  }

  function resolveFromLocation() {
    return matchRoute(catalog, location, location.origin);
  }

  function markActive(route) {
    const target = route && route.url ? parseRouteUrl(route.url, location.origin) : null;
    let links;
    try {
      links = document.querySelectorAll(NAV_LINK_SELECTOR);
    } catch {
      return;
    }
    for (const link of links) {
      if (link.closest('.tc6-page-head')) continue;
      const url = parseRouteUrl(link.getAttribute('href'), location.origin);
      const same = Boolean(target && url) &&
        normalizePath(url.pathname) === normalizePath(target.pathname) &&
        url.hash === target.hash;
      if (same) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function display(id) {
    const route = routeById(id);
    if (!route) return;
    const chain = [route];
    const seen = new Set([route.id]);
    for (let parent = routeById(route.parent); parent && !seen.has(parent.id); parent = routeById(parent.parent)) {
      chain.unshift(parent);
      seen.add(parent.id);
    }

    const items = [];
    for (const entry of chain) {
      if (items.length) {
        const separator = document.createElement('span');
        separator.textContent = '/';
        separator.setAttribute('aria-hidden', 'true');
        items.push(separator);
      }
      const node = entry !== route && entry.url ? safeLink(entry) : document.createElement('span');
      if (!node) continue;
      node.textContent = entry.breadcrumb;
      if (entry === route) node.setAttribute('aria-current', 'page');
      items.push(node);
    }
    crumbs.replaceChildren(...items);

    chrome.querySelector('.tc6-back')?.remove();
    const parent = routeById(route.back);
    const back = parent && parent.url ? safeLink(parent, 'tc6-back') : null;
    if (back) {
      back.textContent = '← 返回' + parent.title;
      chrome.prepend(back);
    }
    /* 契約：頂層頁面不顯示多餘返回鈕或麵包屑。只有「單一節點且無返回目標」
       才隱藏，子頁一律保留返回。 */
    chrome.hidden = items.length <= 1 && !back;

    document.title = route.title + ' · TronClass Panel';
    markActive(route);

    /* dashboard 宿主內的 legacy 分頁也吃同一套 active 正本。 */
    if (route.host === true) {
      const view = hostViewOf(route);
      for (const tab of document.querySelectorAll('.tab[data-view]')) {
        if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page');
        else tab.removeAttribute('aria-current');
      }
    }
  }

  function safeLink(route, className) {
    const url = parseRouteUrl(route.url, location.origin);
    if (!url) return null;
    const link = document.createElement('a');
    if (className) link.className = className;
    link.href = url.href;
    link.textContent = route.title;
    return link;
  }

  function startAmbient() {
    ambient = document.createElement('div');
    ambient.className = 'tc6-ambient';
    ambient.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 3; index++) ambient.append(document.createElement('i'));
    document.body.prepend(ambient);
    try {
      const mode = localStorage.getItem('tc.golden.v3.ambient');
      root.dataset.workspaceAmbient = ['off', 'soft'].includes(mode) ? mode : 'subtle';
    } catch {
      root.dataset.workspaceAmbient = 'subtle';
    }
    const pause = () => root.toggleAttribute('data-workspace-paused', document.hidden);
    document.addEventListener('visibilitychange', pause, { signal: routeScope.signal });
    pause();
  }

  /* ── 5. 未儲存資料保護（dirty／permitLeave／beforeunload／popstate） ──── */

  function dirty() {
    try {
      if (owner && typeof owner.dirty === 'function' && owner.dirty() === true) return true;
    } catch {
      /* owner 的 dirty() 壞掉不應該擋住整個導覽；視為未變更並留給它自己的錯誤處理。 */
    }
    try {
      return hostDirtyProvider() === true;
    } catch {
      return false;
    }
  }

  function beforeUnload(event) {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  function updateDirty() {
    const needed = dirty();
    /* DIRTY_ATTR_V1：把狀態曝露成 `html[data-tc6-dirty="1"]`。
       用途：CSS 鉤子（例如未儲存提示）、端對端驗收的可觀察訊號。
       空白字串會被移除，所以「沒有這個屬性」就代表乾淨。 */
    if (needed) root.dataset.tc6Dirty = '1';
    else delete root.dataset.tc6Dirty;
    if (needed === warningAttached) return;
    warningAttached = needed;
    if (needed) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  /** 唯一的離頁許可判斷；click 攔截、popstate、程式化導覽都必須走這裡。 */
  function permitLeave(message) {
    if (!dirty()) return true;
    /* LEAVE_REENTRANT_V1：連按上一頁／連點連結時，瀏覽器事件仍會排隊；
       若上一個 confirm 還開著就直接視為「取消」，不要疊出第二個對話框。 */
    if (leavePending) return false;
    leavePending = true;
    try {
      return window.confirm(message || '尚未儲存變更，確定離開此頁面？');
    } finally {
      leavePending = false;
    }
  }

  /* ── 6. 資源載入（明確白名單／去重／可重試） ─────────────────────────── */

  function loadFactoryScript(file) {
    const url = pageAssetUrl(file);
    if (!url) return Promise.reject(new Error('factory 名稱不合法：' + file));
    if (factoryLoads.has(file)) return factoryLoads.get(file);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.async = true;
      script.dataset.tc6Factory = file;
      script.addEventListener('load', () => resolve(file), { once: true });
      script.addEventListener('error', () => {
        /* 失敗就從去重表移除，下一次導覽可以真的重試（不是永遠快取錯誤）。 */
        factoryLoads.delete(file);
        script.remove();
        reject(new Error('頁面模組載入失敗：' + file));
      }, { once: true });
      try {
        /* TT_SINK_GUARD_V1：CSP 有 `require-trusted-types-for 'script'`，所以
           `script.src = string` 是 Trusted Types 的 sink，會經過 default policy
           的 createScriptURL（trusted-types-init.js，只放行同源）。被擋下來時是
           丟例外而不是靜默失敗，這裡接住並轉成可重試的載入錯誤。 */
        script.src = url;
      } catch (error) {
        factoryLoads.delete(file);
        reject(new Error('頁面模組被 Trusted Types 拒絕：' + file));
        return;
      }
      document.head.append(script);
    });
    factoryLoads.set(file, promise);
    return promise;
  }

  /** 只啟用目前頁面的 CSS；其餘停用，確保頁面專用樣式不外洩（P1-03）。 */
  function syncStyles(route) {
    const wanted = new Set(route && route.shell === true ? allowedStyleUrls(route) : []);
    for (const [id, link] of styleLinks) {
      if (id !== (route && route.id) || !wanted.has(link.dataset.tc6PageCss)) link.disabled = true;
    }
    if (!wanted.size) return;
    for (const href of wanted) {
      let link = styleLinks.get(route.id);
      if (!link || link.dataset.tc6PageCss !== href) {
        link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.dataset.tc6PageCss = href;
        link.dataset.tc6PageStyle = route.id;
        document.head.append(link);
        styleLinks.set(route.id, link);
      }
      link.disabled = false;
    }
  }

  /* ── 7. 載入／錯誤狀態 ───────────────────────────────────────────────── */

  function showState(box, state, message, route) {
    box.setAttribute('data-state', state);
    const wrap = document.createElement('div');
    wrap.className = 'tc6-shell-state';
    wrap.dataset.state = state;
    const text = document.createElement('p');
    text.textContent = message;
    wrap.append(text);
    if (state === 'error' || state === 'not-html') {
      /* FAIL_STATE_CHROME_V1：掛載失敗時網址已經是新頁面了，chrome
         （breadcrumb／aria-current／返回鈕）要跟上，否則會出現
         「網址是 B、頁首寫 A」的錯亂。 */
      if (route) {
        currentId = route.id;
        display(route.id);
        markActive(route);
        syncStyles(route);
        updateDirty();
      }
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'tc6-shell-retry';
      retry.textContent = '重新載入';
      retry.addEventListener('click', () => { if (route) mountPage(route, { push: false }); });
      wrap.append(retry);
    }
    box.replaceChildren(wrap);
  }

  function outlet(create) {
    const host = document.querySelector('main');
    if (!host) return null;
    let box = host.querySelector(':scope > [data-tc6-outlet]');
    if (!box && create) {
      box = document.createElement('div');
      box.className = 'tc6-outlet';
      box.setAttribute('data-tc6-outlet', '');
      box.setAttribute('role', 'region');
      box.setAttribute('tabindex', '-1');
      host.prepend(box);
    }
    /* HOST_VIEW_HIDDEN_V1：有 outlet 時，宿主的 .protected（原本的六個分頁）
       必須整塊讓位；這是「只換內容區、Header／Sidebar 不動」的必要條件。
       屬性由控制器負責加與移除（而不是靠 CSS :has），回宿主時一定復原。 */
    if (box) host.setAttribute('data-tc6-outlet-host', '');
    else host.removeAttribute('data-tc6-outlet-host');
    return box || null;
  }

  /* ── 8. 生命週期 ─────────────────────────────────────────────────────── */

  /** 中止目前頁面、作廢進行中的掛載，並回傳新的序號。 */
  function teardown() {
    const seq = ++mountSeq;
    if (scope) {
      scope.abort();
      scope = null;
    }
    const previous = owner;
    owner = null;
    if (previous) {
      try { previous.leave?.(); } catch { /* 頁面自己的清理錯誤不影響導覽 */ }
      try { previous.dispose?.(); } catch { /* 同上 */ }
    }
    return seq;
  }

  /** 讓 dashboard 的既有 data-view 生效，且不重複初始化。 */
  function activateHostView(view) {
    if (!view) return;
    const tab = [...document.querySelectorAll('.tab[data-view]')]
      .find(candidate => candidate.dataset.view === view);
    if (!tab || tab.hidden || tab.disabled) return;
    /* 已經是 active 的分頁不再點一次：避免 dashboard 重新執行 loadHealth／
       refreshAttendance 等初始化（P0-02「不重複初始化」）。
       VIEW_STATE_IS_DOM_V1：判斷「已經在哪一頁」要看 dashboard 真正的畫面狀態
       （`#view-<name>.active`），不能看分頁按鈕的 `.active`——那個 class 本檔的
       markActive() 也會寫，於是「上一頁回到總覽」時分頁已經被 markActive 標成
       active，這裡就跳過點擊，結果網址是 #overview、畫面還停在帳號管理。 */
    const viewEl = document.getElementById('view-' + view);
    const alreadyActive = viewEl
      ? viewEl.classList.contains('active')
      : (tab.classList.contains('active') || tab.getAttribute('aria-current') === 'page');
    if (alreadyActive) return;
    replaying = true;
    try { tab.click(); } finally { replaying = false; }
  }

  function savePosition() {
    if (!currentId) return;
    const route = routeById(currentId);
    const url = route && route.url ? parseRouteUrl(route.url, location.origin) : null;
    if (url) positions.set(canonicalKey(url), scrollY);
  }

  function restorePosition(route) {
    const url = route && route.url ? parseRouteUrl(route.url, location.origin) : null;
    const key = url ? canonicalKey(url) : null;
    const top = key ? positions.get(key) : undefined;
    requestAnimationFrame(() => {
      try { scrollTo(0, top ?? 0); } catch { /* 舊瀏覽器沒有 scrollTo(x,y) 形式 */ }
    });
  }

  function writeHistory(route, push) {
    const target = route && route.url ? parseRouteUrl(route.url, location.origin) : null;
    if (!target) return;
    /* 沿用目前的 query string（例如 ?token=…），見 urlWithSearch。 */
    const url = urlWithSearch(target, new URL(location.href)) || target;
    const state = { tc6: { id: route.id } };
    if (push) {
      history.pushState(state, '', url.href);
      /* 使用者先前按過上一頁時，新的 push 會截斷「下一頁」那段；堆疊要同步。 */
      historyStack.length = historyPos + 1;
      historyStack.push(url.href);
      historyPos = historyStack.length - 1;
    } else {
      history.replaceState(state, '', url.href);
      historyStack[historyPos] = url.href;
    }
  }

  /**
   * POP_REVERT_V1：把「被取消的那次上一頁／下一頁」退回原本那一格。
   *
   * 舊版做法是 `history.pushState()` 把 URL 推回去，代價是：
   *   * 歷史紀錄多一格（使用者的「下一頁」被截斷，越按越亂）；
   *   * URL 對了但瀏覽器實際位置沒回去，下次按上一頁會跳到意料之外的頁面。
   * 正確做法是用 `history.go()` 走回原本那一格，並忽略自己造成的 popstate。
   */
  let revertTimer = 0;
  function revertPop(direction, reason) {
    revertGuard += 1;
    history.go(direction === 'forward' ? -1 : 1);
    if (reason) root.dataset.tc6LastCancel = reason;
    /* 若那個方向已經沒有紀錄，瀏覽器不會發 popstate，守衛會永遠卡住；
       給它一個到期時間，到期就放掉，避免下一次真正的 popstate 被吞掉。 */
    clearTimeout(revertTimer);
    revertTimer = setTimeout(() => { revertGuard = 0; }, 1000);
  }

  /** 回捲完成後把畫面與 chrome 重新對齊目前 route（DOM 從未拆掉，資料都還在）。 */
  function resyncAfterRevert() {
    const route = routeById(currentId);
    if (!route) return;
    display(route.id);
    markActive(route);
    syncStyles(route);
    restorePosition(route);
    updateDirty();
  }

  function finish(route, options) {
    currentId = route.id;
    display(route.id);
    markActive(route);
    syncStyles(route);
    if (options.push) writeHistory(route, true);
    restorePosition(route);
    updateDirty();
    /* SHELL_NAVIGATED_EVENT_V1：控制器攔截點擊後會 stopImmediatePropagation，宿主頁
       （例如手機底部導覽的「更多」面板）原本綁在連結上的收尾就永遠不會跑——面板會
       蓋在新掛載的頁面上。這裡在導覽完成後發一個事件，讓宿主自己收拾。 */
    try {
      document.dispatchEvent(new CustomEvent('tronclass:shell:navigated', {
        detail: { id: route.id },
      }));
    } catch { /* 舊環境沒有 CustomEvent 就算了 */ }
  }

  /* ── 9. 掛載（P0-01／P1-03／P1-05／P1-07） ───────────────────────────── */

  function fetchShellDocument(route, signal) {
    const url = parseRouteUrl(route.url, location.origin);
    if (!url) return Promise.reject(new Error('路由網址不合法'));
    const local = new AbortController();
    let timedOut = false;
    const onAbort = () => local.abort();
    if (signal) {
      if (signal.aborted) local.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => { timedOut = true; local.abort(); }, FETCH_TIMEOUT_MS);
    return fetch(url.href, {
      credentials: 'same-origin',
      redirect: 'follow',
      cache: 'no-store',
      signal: local.signal,
    }).then(response => {
      const finalUrl = parseRouteUrl(response.url, location.origin) || url;
      const type = response.headers.get('content-type') || '';
      const isHtml = /^text\/html\b/i.test(type.trim());
      const kind = classifyFetch({
        status: response.status,
        ok: response.ok,
        isHtml,
        finalPath: finalUrl.pathname,
        wantPath: url.pathname,
      });
      return { response, kind, finalUrl, isHtml };
    }).catch(error => {
      error.timedOut = timedOut;
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    });
  }

  async function mountPage(route, options) {
    if (disposed) return false;
    const opts = options || {};
    if (!isMountable(route, location.origin)) return false;

    savePosition();
    const seq = teardown();
    const controller = new AbortController();
    scope = controller;
    updateDirty();

    const box = outlet(true);
    if (!box) return false;
    mountedId = route.id;
    root.dataset.workspaceMounted = route.id;
    root.dataset.workspacePage = route.id;
    /* PAGE_SCOPE_ATTR_V1：頁面專用 CSS 的作用範圍。
       屬性標在 outlet 上，遷移頁面的樣式一律掛在它之下——被掛載與獨立開啟
       共用同一份 CSS，而頁面以外永遠不命中（P1-03）。 */
    box.dataset.tc6Page = route.id;
    /* NAV_ADDRESSABLE_V1：一旦決定要掛載就先寫 history。
       若之後載入失敗，網址仍然是指向使用者要去的那一頁 —— 重新整理就是重試，
       上一頁也一定回得去；不會出現「畫面是錯誤狀態、網址卻還停在舊頁」。 */
    if (opts.push) writeHistory(route, true);
    showState(box, 'loading', '載入中…', route);

    let fetched;
    try {
      fetched = await fetchShellDocument(route, controller.signal);
    } catch (error) {
      if (seq !== mountSeq || controller.signal.aborted) return false;
      showState(box, 'error',
        error && error.timedOut ? '載入逾時，請重試。' : '無法載入頁面（網路或伺服器沒有回應）。', route);
      return false;
    }
    if (seq !== mountSeq) return false;   // 舊請求不得覆蓋新頁面
    if (root.dataset.auth !== 'ok') return false;

    if (fetched.kind === 'auth') { location.assign('/admin'); return false; }
    if (fetched.kind === 'redirect') { location.assign(fetched.finalUrl.href); return false; }
    if (fetched.kind === 'not-html') {
      /* JSON／下載／圖片：不掛載，交給瀏覽器（P1-05）。 */
      location.assign(parseRouteUrl(route.url, location.origin).href);
      return false;
    }
    if (fetched.kind !== 'ok') {
      showState(box, 'error', '伺服器回應 ' + fetched.response.status + '，請重試。', route);
      return false;
    }

    let html;
    try {
      html = await fetched.response.text();
    } catch {
      if (seq !== mountSeq) return false;
      showState(box, 'error', '讀取頁面內容失敗，請重試。', route);
      return false;
    }
    if (seq !== mountSeq) return false;

    /* DOMParser 產生惰性文件：不執行腳本、不載入子資源、不觸發 Trusted Types。 */
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const authAttr = doc.documentElement.getAttribute('data-auth');
    if (authAttr && authAttr !== 'ok') {
      /* 登入頁／封鎖頁／地區限制頁被當成 200 回傳：一律不得掛進 App Shell。 */
      location.assign(fetched.finalUrl.href);
      return false;
    }
    const content = doc.querySelector(CONTENT_SELECTOR);
    if (!content) {
      showState(box, 'error', '此頁面尚未提供 shell 內容區，無法在此開啟。', route);
      return false;
    }

    if (route.factory) {
      try {
        await Promise.all([
          loadFactoryScript(route.factory),
          Promise.resolve(syncStyles(route)),
        ]);
      } catch {
        if (seq !== mountSeq) return false;
        showState(box, 'error', '頁面資源載入失敗，請重試。', route);
        return false;
      }
      if (seq !== mountSeq) return false;
    }

    let factory;
    try {
      factory = await waitForFactory(route.id, controller.signal);
    } catch {
      if (seq !== mountSeq) return false;
      showState(box, 'error', '頁面模組未就緒，請重試。', route);
      return false;
    }
    if (seq !== mountSeq) return false;

    box.removeAttribute('data-state');
    box.replaceChildren();
    box.append(document.importNode(content, true));

    let next = null;
    try {
      next = await factory({
        root: box,
        route,
        signal: controller.signal,
        navigate: navigateTo,
        standalone: false,
      });
    } catch (error) {
      if (seq !== mountSeq) return false;
      /* FACTORY_ERROR_TRACE_V1：factory 建構失敗原本完全靜默，只剩一句
         「頁面初始化失敗」，測試與維運都查不到原因。這裡補一行 console.error
         並發事件（不改任何控制流程，狀態機與 UI 行為與原本相同）。 */
      console.error('[workspace] factory failed:', route.id, error);
      try {
        window.dispatchEvent(new CustomEvent('tronclass:shell:factory-error',
          { detail: { route: route.id, message: String(error && error.message || error) } }));
      } catch { /* ignore */ }
      showState(box, 'error', '頁面初始化失敗，請重試。', route);
      return false;
    }
    /* 掛載期間使用者已經切走：立刻釋放，避免殘留 timer／listener。 */
    if (seq !== mountSeq) {
      try { next?.leave?.(); } catch { /* ignore */ }
      try { next?.dispose?.(); } catch { /* ignore */ }
      return false;
    }
    owner = next || null;
    if (owner && typeof owner.resume === 'function') {
      try { owner.resume(controller.signal); } catch { /* 頁面自己處理 */ }
    }

    /* history 已在掛載開始時寫過，這裡不再 push。 */
    finish(route, { push: false });
    return true;
  }

  /* ── 10. 回到宿主（P0-02） ───────────────────────────────────────────── */

  function unmountToHost(route, options) {
    const opts = options || {};
    savePosition();
    teardown();
    const box = outlet(false);
    if (box) {
      delete box.dataset.tc6Page;
      box.remove();
    }
    /* OUTLET_HOST_ATTR_V1：outlet 移除後一定要重新同步 `main[data-tc6-outlet-host]`，
       否則宿主分頁會一直被 `display:none` 蓋住 —— 也就是「回到總覽卻是空白頁」。 */
    outlet(false);
    delete root.dataset.workspaceMounted;
    delete root.dataset.workspacePage;
    mountedId = null;
    /* 頁面專用 CSS 全部停用，回到宿主不殘留任何頁面樣式。 */
    for (const link of styleLinks.values()) link.disabled = true;
    activateHostView(hostViewOf(route));
    /* 回宿主沒有非同步載入，history 照常由 finish() 寫（push 決定新增或就地替換）。 */
    finish(route, opts);
    return true;
  }

  /* ── 11. 導覽入口（唯一 router） ─────────────────────────────────────── */

  function navigateTo(rawUrl, options) {
    const opts = options || {};
    const url = parseRouteUrl(rawUrl, location.origin);
    if (!url) return false;
    const route = matchRoute(catalog, url, location.origin);
    if (!route) return false;
    if (!opts.force && !permitLeave()) return false;

    /* nativeRedirect：控制器自己送出整頁導覽（單跳，不經過 #hash 再轉一次）。
       NATIVE_REDIRECT_SAME_V1：已經站在目的地上就什麼都不做——否則課表頁自己那顆
       [data-view="timetable"] 觸發器會把 /admin/timetable 再 assign 一次，變成重新
       載入的迴圈。 */
    /* SHELL_REDIRECT_V1：/admin#timetable 這類 legacy 分頁路由，改走 shell 頁面。 */
    if (route.shellRedirect) {
      const shellRoute = catalog.find(r => r.id === route.shellRedirect);
      if (shellRoute) return navigateTo(shellRoute.url, opts);
    }

    const redirect = nativeRedirectFor(route);
    if (redirect) {
      if (location.pathname + location.search === redirect) return true;
      location.assign(redirect);
      return true;
    }

    if (isMountable(route, location.origin)) {
      if (mountedId === route.id) {
        restorePosition(route);
        return true;
      }
      mountPage(route, { push: opts.push !== false });
      return true;
    }
    if (isHost(route) && document.querySelector('main > .protected')) {
      unmountToHost(route, { push: opts.push !== false });
      return true;
    }
    /* 其他 route（登出／SSO／分享／下載／代理／掃碼工具…）保留獨立流程。 */
    return false;
  }

  function onClick(event) {
    if (replaying) return;
    const target = event.target instanceof Element ? event.target : null;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    /* NATIVE_REDIRECT_FIRST_V1：nativeRedirect 分頁（課表）一定要在
       `event.defaultPrevented` 之前判斷。dashboard 自己那顆 legacy capture
       handler（inline script，永遠比本檔先註冊）會先 preventDefault 再整頁帶走，
       而 timetable.js 的 activateTab 又會在 bubble 階段反覆 replaceState('#timetable')
       並重送 click；只要我們的判斷排在 defaultPrevented 之後，就永遠看不到這一顆
       分頁的點擊，結果於「legacy handler 缺席（載入失敗、被 guard 擋掉、未來改動）」
       時退化成網址停在 #timetable、畫面與狀態不一致。 */
    const trigger = viewTriggerOf(target);
    if (trigger) {
      /* SHELL_REDIRECT_V1：已遷移的宿主分頁（課表）在 shell 內掛載，不整頁導向。 */
      const shellTarget = shellRedirectForView(trigger.view);
      if (shellTarget) {
        if (!permitLeave()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        navigateTo(shellTarget.url, { push: true });
        return;
      }
      const earlyRedirect = nativeRedirectForView(trigger.view);
      if (earlyRedirect) {
        if (!permitLeave()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        location.assign(earlyRedirect);
        return;
      }
    }

    if (event.defaultPrevented) return;
    if (!target) return;

    /* 11a. 宿主（dashboard）的 legacy 分頁：維持既有 dashboard 行為，只補
           history 與生命週期，不接管它的 switchView。 */
    if (document.querySelector('main > .protected')) {
      const view = trigger && trigger.view;
      if (view && hostViews().has(view) && location.hash !== '#' + view) {
        if (!permitLeave()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        history.pushState(null, '', '#' + view);
        queueMicrotask(() => {
          const destination = resolveFromLocation();
          if (destination) {
            const leaving = currentId;
            if (leaving && leaving !== destination.id) {
              currentId = destination.id;
              display(destination.id);
              syncStyles(destination);
              updateDirty();
            }
          }
        });
        return;
      }
    }

    /* 11b. 站內連結：只有「已遷移」與「宿主分頁」才攔截；其餘一律放行。 */
    const anchor = target.closest('a[href]');
    if (!anchor) return;
    if (anchor.target && anchor.target !== '_self') return;
    if (anchor.hasAttribute('download')) return;
    const url = parseRouteUrl(anchor.getAttribute('href'), location.origin);
    if (!url) return;
    const route = matchRoute(catalog, url, location.origin);
    if (!route) return;

    const hostDocument = Boolean(document.querySelector('main > .protected'));
    const mountable = isMountable(route, location.origin) && hostDocument;
    const returnToHost = isHost(route) && mountedId !== null;
    if (!mountable && !returnToHost) return;

    /* 契約：頂層頁不顯示返回鈕——但那不影響攔截；這裡只處理導覽。 */
    if (!permitLeave()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    /* 攔截後要壓過 dashboard 既有的 capture handler（它會把課表等導去整頁）。 */
    event.stopImmediatePropagation();

    if (mountable) mountPage(route, { push: true });
    else unmountToHost(route, { push: true });
  }

  function onPopState(event) {
    /* 自己發起的回捲（history.go）會再觸發一次 popstate；這一格是它的尾韻，
       直接吞掉，否則會把使用者的取消當成又一次導覽。 */
    if (revertGuard > 0) {
      revertGuard -= 1;
      delete root.dataset.tc6LastCancel;
      resyncAfterRevert();
      return;
    }

    const direction = classifyPop(location.href, historyStack, historyPos);
    const fromState = event.state && event.state.tc6 && event.state.tc6.id;
    const route = (fromState && routeById(fromState)) || resolveFromLocation();

    if (!route) {
      /* 未知 URL：留在原畫面沒有意義（書籤／外部連結打錯），整頁交給伺服器。 */
      historyPos = 0;
      historyStack.length = 0;
      historyStack.push(location.href);
      location.assign(location.href);
      return;
    }

    const leavingMounted = isMountable(route, location.origin) && mountedId !== route.id;
    const returningHost = isHost(route) && mountedId !== null;

    if ((leavingMounted || returningHost) && !permitLeave()) {
      /* 取消離頁：畫面、表單、DOM 都沒有動過；把瀏覽器位置退回原本那一格。
         URL／query／hash 由瀏覽器還原，捲動位置由 restorePosition() 補回。 */
      revertPop(direction, 'dirty');
      return;
    }

    /* 接受這次歷史移動 → 同步自己的堆疊。 */
    if (direction === 'back') historyPos = Math.max(0, historyPos - 1);
    else if (direction === 'forward') historyPos = Math.min(historyStack.length - 1, historyPos + 1);
    else {
      historyPos = 0;
      historyStack.length = 0;
      historyStack.push(location.href);
    }

    if (isMountable(route, location.origin)) {
      if (mountedId === route.id) {
        currentId = route.id;
        display(route.id);
        markActive(route);
        restorePosition(route);
        return;
      }
      mountPage(route, { push: false });
      return;
    }

    if (returningHost) {
      unmountToHost(route, { push: false });
      return;
    }

    if (isHost(route)) {
      currentId = route.id;
      display(route.id);
      markActive(route);
      activateHostView(hostViewOf(route));
      restorePosition(route);
    }
  }

  /* ── 12. 公開 API ────────────────────────────────────────────────────── */

  window.TronclassWorkspace = Object.freeze({
    /**
     * 舊版 API：頁面若自帶 owner（尚未遷移的 host 分頁）可登記生命週期。
     * 已遷移頁面請改用 TronclassWorkspacePages.register 的 factory。
     */
    register(id, page) {
      if (disposed || !page) return false;
      if (id !== currentId) return false;
      owner = page;
      if (typeof page.resume === 'function' && scope) {
        try { page.resume(scope.signal); } catch { /* 頁面自己處理 */ }
      }
      updateDirty();
      return true;
    },
    /** 宿主（dashboard）若有未儲存狀態，用它登記判斷函式。 */
    setHostDirtyProvider(fn) {
      hostDirtyProvider = typeof fn === 'function' ? fn : () => false;
      updateDirty();
    },
    updateDirty,
    routes() { return catalog.slice(); },
    /** 程式化導覽；回傳 false 表示這個 route 不歸 shell 管（或被使用者取消）。 */
    navigate(rawUrl, options) { return navigateTo(rawUrl, options); },
    /**
     * NAV_CAN_V1：這個 URL 現在是否由 router 接管？
     *
     * 給「舊版自己綁了 location.assign 的入口」用：先問 canNavigate，再決定
     * 要交給 navigate() 還是走整頁。這樣不論事件註冊順序如何、也不論有沒有
     * stopImmediatePropagation，結果都一樣。
     */
    canNavigate(rawUrl) {
      if (disposed || !catalog.length) return false;
      const url = parseRouteUrl(rawUrl, location.origin);
      if (!url) return false;
      const route = matchRoute(catalog, url, location.origin);
      if (!route) return false;
      return isMountable(route, location.origin) || isHost(route);
    },
    current() { return currentId; },
    mounted() { return mountedId; },
    /** 純函式（無狀態、無 DOM side effect），供離線自我測試使用。 */
    __test: HELPERS,
  });

  /* ── 13. 全域事件 ────────────────────────────────────────────────────── */

  document.addEventListener('click', onClick, { capture: true, signal: routeScope.signal });
  window.addEventListener('popstate', onPopState, { signal: routeScope.signal });
  window.addEventListener('hashchange', onHashChange, { signal: routeScope.signal });
  window.addEventListener('pagehide', dispose, { once: true });
  /* bfcache 還原的文件可能帶著過期的 session 或舊角色；由伺服器重新驗證。 */
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      chrome.hidden = true;
      ambient?.remove();
      location.reload();
    }
  });
  window.addEventListener('tronclass:runtime:clear-status-cache', () => {
    positions.clear();
  }, { signal: routeScope.signal });

  function dispose() {
    if (disposed) return;
    disposed = true;
    teardown();
    routeScope.abort();
    positions.clear();
    for (const link of styleLinks.values()) link.remove();
    styleLinks.clear();
    if (warningAttached) window.removeEventListener('beforeunload', beforeUnload);
  }

  /**
   * HASH_SYNC_V1：側欄／麵包屑這類 `<a href="/admin#accounts">` 只會換 hash，
   * 不會觸發 `popstate`。沒有這一條，`current()` 會停在舊分頁，`register()`
   * 與 active 狀態就一起失準。這裡只同步「目前是哪一頁」，不負責掛載
   * —— 掛載/卸載仍然只發生在 popstate 與點擊攔截這兩條路徑。
   */
  function onHashChange() {
    if (revertGuard > 0) return;
    const route = resolveFromLocation();
    if (!route || route.id === currentId) return;
    if (!isHost(route) || mountedId !== null) return;
    currentId = route.id;
    display(route.id);
    markActive(route);
    syncStyles(route);
    updateDirty();
  }

  /* ── 14. 啟動 ────────────────────────────────────────────────────────── */

  async function mount() {
    startAmbient();
    /* SHELL_REDIRECT_V1：deep link（/admin#timetable）由 dashboard 自己的 legacy
       handler 決定，仍會整頁導向 /admin/timetable；語意正確（會停在課表頁），
       只是多一次載入。真的要 in-shell 的入口是分頁點擊與站內連結，兩者都已接管。 */

    const target = document.querySelector(
      'main, .shell, body > .wrap, header.top-header, header.topbar, header.top, header.head, body > header'
    );
    let routes;
    try {
      const response = await fetch('/admin/static/workspace/routes.json', {
        credentials: 'same-origin', redirect: 'error', signal: routeScope.signal,
      });
      if (!response.ok) return;
      routes = await response.json();
    } catch {
      /* 選用性的導覽元資料不可用時，既有導覽仍須可用。 */
      return;
    }
    if (!Array.isArray(routes) || disposed) return;

    /* 顯示層過濾；真正的授權在 Rust handler。 */
    catalog = routes.filter(route => route.permission !== 'admin' || root.dataset.admin === '1');

    /* SHELL_REDIRECT_V1（boot）：/admin#timetable 這種 legacy 深連結。
       legacy 的 80ms 整頁轉址已被 navigation-boot.js 關掉（同步載入，順序保證，
       不是時間競賽），所以這裡可以放心在 catalog 就緒後直接 in-shell 導覽。 */
    let bootRoute = null;
    try { bootRoute = resolveFromLocation(); } catch (err) { bootRoute = null; }
    if (bootRoute && bootRoute.shellRedirect) {
      const shellRoute = catalog.find(route => route.id === bootRoute.shellRedirect);
      if (shellRoute) {
        /* push:true → 網址成為正式路徑 /admin/timetable，上一頁可回 dashboard。 */
        navigateTo(shellRoute.url, { push: true });
        return;
      }
    }

    const serverId = root.dataset.workspaceRoute || null;
    const resolved = (serverId && routeById(serverId)) || resolveFromLocation();
    if (!resolved) return;
    currentId = resolved.id;

    if (!target) document.body.prepend(chrome);
    else if (target.matches('header')) target.after(chrome);
    else if (target.matches('.shell')) target.before(chrome);
    else target.prepend(chrome);

    display(currentId);
    syncStyles(resolved);

    /* 直接在 shell 內掛載的頁面（例如 /admin/detection-schedule 由宿主開啟）：
       只有「文件本身是宿主」時才由前端掛載，獨立 URL 由頁面自己啟動 factory。 */
    const isHostDocument = Boolean(document.querySelector('main > .protected'));
    /* SHELL_HOST_FLAG_V1：宿主 document 標記，供頁面專用 CSS 區分
       「被掛載在 shell 內」（不套整頁底色）與「獨立開啟」（需要整頁底色）。 */
    if (isHostDocument) root.dataset.workspaceShell = '1';
    /* STORAGE_GUARD_V1：沙箱化 iframe（origin 為 null）與 Safari 私密模式
       存取 sessionStorage 會丟 SecurityError；導覽不該因此整體失敗。 */
    if (isHostDocument && isMountable(resolved, location.origin)) {
      let requested = null;
      try {
        requested = sessionStorage.getItem('tc6.mount-on-load');
        sessionStorage.removeItem('tc6.mount-on-load');
      } catch {
        requested = null;
      }
      if (requested === resolved.id) return mountPage(resolved, { push: false });
    }
    if (isHostDocument && resolved.host === true) {
      /* 宿主分頁：確保 history 帶著可還原的 state（重新整理／書籤都靠它）。 */
      history.replaceState({ tc6: { id: resolved.id } }, '', location.href);
    }
  }

  mount();
})();

/* ── MOBILE_MORE_ENTRIES_V1 ──────────────────────────────────────────────
   手機底部導覽只有 4 個主分頁，「更多」面板是管理頁的唯一入口。shares／logs／
   health 三頁在面板裡原本沒有任何入口（只能靠程式導覽），這裡補上連結：
   只有管理員（<html data-admin="1">）才插入，既有入口的順序與行為完全不動。
   面板每次開啟都會重建 DOM，所以用 click 攔截＋MutationObserver 補畫。
   （放在外部檔而非頁內 inline：CSP 是 script-src 'self'，inline 會被直接封鎖。） */
(() => {
  const ENTRIES = [
    ['moreSharesFinalV2', '/admin/shares', '連結管理'],
    ['moreLogsFinalV2', '/admin/logs', '系統日誌'],
    ['moreHealthFinalV2', '/admin/health', '系統健康'],
    // 雷達輸入頁在手機上原本沒有任何入口（只有桌機從雷達頁的連結進來），
    // 依同一條規則補在「更多」面板尾端。
    ['moreRadarInputFinalV2', '/admin/radar/input', '雷達輸入'],
  ];
  function inject() {
    if (document.documentElement.getAttribute('data-admin') !== '1') return;
    // 容器優先序：手機「更多」面板本身 → 面板內的 grid → 舊版 sheet 的 grid。
    // 面板裡的連結是直接子節點（面板內沒有 .more-grid），所以不能只找 grid：
    // 頁面上另有一個**隱藏**的 .more-grid，補到那裡使用者永遠點不到。
    // 只在「現在看得到」的容器補連結，且不搬動已存在的節點：
    // 搬節點會觸發 MutationObserver → 再搬 → 無限迴圈（dashboard 因而卡死，已踩過）。
    const panel = document.querySelector('#mobileMoreFinalV2');
    const open = panel && (panel.classList.contains('visible') || panel.hasAttribute('open'));
    // 注意：面板是 position:fixed，offsetParent 會是 null，不能用它判斷可見性。
    const shown = el => !!el && el.getClientRects().length > 0
      && getComputedStyle(el).display !== 'none';
    const cell = document.querySelector('#mobileSheet .sheet-grid');
    const host = open ? panel : (shown(cell) ? cell : null);
    if (!shown(host)) return;
    for (const [id, href, text] of ENTRIES) {
      let a = document.getElementById(id);
      if (!a) {
        a = document.createElement('a');
        a.id = id;
        a.className = 'button secondary';
        a.href = href;
        a.textContent = text;
        a.dataset.moreAdminEntry = '1';
      }
      if (a.parentElement !== host) host.appendChild(a);
    }
  }
  inject();
  try {
    new MutationObserver(inject).observe(document.body, { childList: true, subtree: true });
  } catch (e) { /* ignore */ }
  document.addEventListener('click', () => setTimeout(inject, 0), true);
})();
