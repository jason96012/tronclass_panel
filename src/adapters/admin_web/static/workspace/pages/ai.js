/* ══════════════════════════════════════════════════════════════════════════
   AI 工具 — App Shell factory（Phase 3.4，手寫）
   --------------------------------------------------------------------------
   為什麼是手寫而不是 migrate_shell_page.py 產生：
   這一頁 **0 段 inline script**，行為完全在外部 ES module
   `/admin/static/ai/js/opencode.js`（再 import api.js／markdown.js／icons.js／
   timeline.js／composer.js／panels.js／command-palette.js／keyboard.js）。
   它不是 IIFE，不能像其它頁那樣「抽出來包進 createPage」。

   掛載方式（不動 Router、不動模組結構）：
     1. factory 在掛載時插入 <script type="module" src="…/opencode.js?…">。
        每次掛載帶不同的 query（cache-busting），ES module registry 才會重新求值，
        否則第二次進入頁面時模組已被快取、不會重新 init（畫面空白）。
     2. 模組初始化完成會發 `tc6:ai-ready`（見 opencode.js 的 TC6_SHELL_LIFECYCLE_V1）。
     3. 離頁時呼叫 `window.__TC6_AI_CLEANUP`：停掉背景輪詢（dispose 旗標）
        並 abort 模組註冊的 document／window 監聽器，然後把 <script> 移除。
     4. 直開 /admin/ai 時這一頁由 HTML 自己的 <script type="module"> 載入，
        factory 只在 shell 掛載時才插入 module（standalone 不重複載入）。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'ai';
  const READY_TIMEOUT_MS = 15000;
  let instanceSeq = 0;

  function moduleUrl(tag) {
    return `/admin/static/ai/js/opencode.js?v=2&tc6=${tag}`;
  }

  function createPage(ctx) {
    const signal = ctx.signal;
    const tag = `${Date.now()}-${++instanceSeq}`;
    const cleanups = [];

    /* 掛載前把狀態歸零：上一次（如果還在）的 dispose 旗標會讓輪詢立刻停手。 */
    window.__TC6_AI_DISPOSED = false;
    window.__TC6_AI_READY = false;

    const ready = new Promise(resolve => {
      const done = ok => {
        window.removeEventListener('tc6:ai-ready', onReady);
        window.clearTimeout(timer);
        resolve(ok);
      };
      const onReady = () => done(true);
      window.addEventListener('tc6:ai-ready', onReady);
      const timer = window.setTimeout(() => done(false), READY_TIMEOUT_MS);
      if (signal) signal.addEventListener('abort', () => done(false), { once: true });
      cleanups.push(() => done(false));
    });

    const script = document.createElement('script');
    script.type = 'module';
    script.src = moduleUrl(tag);
    script.dataset.tc6Ai = tag;
    script.addEventListener('error', () => {
      /* 載入失敗：把錯誤交給 ready 的 timeout 分支，shell 會顯示可重試狀態。 */
      window.__TC6_AI_LOAD_ERROR = `module load failed: ${script.src}`;
    }, { once: true });
    document.head.appendChild(script);
    cleanups.push(() => script.remove());

    return {
      /* P1-06：這一頁沒有「未儲存表單」概念（送出即 API 呼叫），沿用其他頁的契約。 */
      dirty() { return false; },
      leave() {},
      dispose() {
        /* 先讓模組自己收手（停輪詢、abort 監聽器），再移除 script。 */
        try {
          const list = Array.isArray(window.__TC6_AI_CLEANUP) ? window.__TC6_AI_CLEANUP : [];
          list.forEach(fn => { try { fn(); } catch (_) { /* ignore */ } });
        } catch (_) { /* ignore */ }
        window.__TC6_AI_DISPOSED = true;
        cleanups.forEach(fn => { try { fn(); } catch (_) { /* ignore */ } });
        window.__TC6_AI_READY = false;
      },
      /* 給驗證器／維運用：模組是否已就緒（不改任何行為）。 */
      ready: () => ready,
    };
  }

  if (window.TronclassWorkspacePages) {
    window.TronclassWorkspacePages.register(ROUTE_ID, ctx => createPage(ctx));
  }

  /* 直開 /admin/ai：HTML 自己已載入 module，這裡不重複載入。 */
  window.TronclassWorkspacePagesAiFactory = { createPage, moduleUrl };
})();
