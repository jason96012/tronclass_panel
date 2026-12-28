/* ══════════════════════════════════════════════════════════════════════════
   點名偵測排程 — App Shell factory（PHASE 2.1 試點）
   --------------------------------------------------------------------------
   註冊方式：`TronclassWorkspacePages.register('detection-schedule', factory)`
   載入方式：routes.json 的 `factory: "detection-schedule.js"`，
             由 navigation.js 以 <script src> 從
             /admin/static/workspace/pages/ 白名單載入。
             **不是**頁面 HTML 內的 inline script（P0-01）。

   兩種啟動路徑共用同一份實作，不重複程式碼：
     1. 被 App Shell 掛載 → navigation.js 呼叫 factory(ctx)，ctx.root 是 outlet。
     2. 直接開啟獨立 URL → 本檔自行在 DOMContentLoaded 後對
        [data-workspace-content] 啟動（此時 navigation.js 尚未標記
        data-workspace-shell，因此不會誤判）。

   功能完整性（P1-06）與原內嵌版本逐項對應：
     • 設定讀取   GET  /admin/api/status?include_history=false
                  GET  /admin/api/detection-schedule?account_id=…
     • 設定編輯   #enabled / #before / #after / #outside
     • 設定儲存   POST /admin/api/detection-schedule（同一組 JSON 欄位）
     • 權限控制   401／403 → location.replace('/admin')（交由伺服器重新驗證）
     • 錯誤處理   錯誤訊息一律寫進 #message，不以 alert 或靜默失敗處理
     • 請求格式   路徑、方法、header、body 與原版完全相同
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'detection-schedule';
  const DAY_LABELS = { mon: '週一', tue: '週二', wed: '週三', thu: '週四', fri: '週五', sat: '週六', sun: '週日' };

  /**
   * 一次頁面實例。
   * @param {object} ctx {root, route, signal, standalone}
   * @returns {object} owner {dirty, leave, dispose}
   */
  function createPage(ctx) {
    const root = ctx.root;
    const signal = ctx.signal;
    const one = id => root.querySelector('#' + id);

    let status = null;
    /** 上次從伺服器讀到的偏好快照；dirty() 用它判斷是否有未儲存變更。 */
    let applied = null;
    let current = null;
    let disposed = false;

    /* ── 共用請求層：一律帶 signal，切頁時自動中止（P1-02） ─────────────── */
    async function parse(response) {
      let body = {};
      try { body = await response.json(); } catch { /* 非 JSON 回應 */ }
      if (response.status === 401 || response.status === 403) {
        /* 與原版一致：session 失效直接回入口，讓伺服器重新驗證並決定去向。
           這是唯一允許離開 App Shell 的情境之一（P1-05）。 */
        location.replace('/admin');
        throw new Error('登入已失效');
      }
      if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status));
      return body;
    }

    function api(path, options) {
      const opts = Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options || {});
      if (signal) opts.signal = signal;
      return fetch(path, opts).then(parse);
    }

    const setText = (el, text) => { if (el) el.textContent = text == null ? '' : String(text); };

    function chosen() { return one('account') ? one('account').value : ''; }

    /* DS_SAFE_IDS_V1：輸入框 id 不能叫 before／after——那與 DOM 內建屬性同名，
       會被 DOMPurify 的 DOM-clobbering 保護在 shell 掛載（DOMParser）時剝除，
       表單就會讀到 NaN、dirty() 永遠為真。API 欄位仍是 minutes_before／minutes_after。 */
    function formSnapshot() {
      const rec = {
        account_id: chosen(),
        enabled: Boolean(one('enabled')?.checked),
        minutes_before: Number(one('dsBefore')?.value),
        minutes_after: Number(one('dsAfter')?.value),
        outside_minutes: Number(one('outside')?.value),
      };
      return rec;
    }

    function fillAccounts() {
      const select = one('account');
      if (!select) return;
      const rows = (status && status.accounts) || [];
      const previous = chosen();
      select.replaceChildren();
      for (const account of rows) {
        const option = document.createElement('option');
        option.value = account.account_id;
        option.textContent = account.account_id + (account.user_name ? ' · ' + account.user_name : '');
        select.appendChild(option);
      }
      const own = status && status.current_account_id;
      if (previous && rows.some(account => account.account_id === previous)) select.value = previous;
      else if (own && own !== '<token-admin>') select.value = own;
    }

    const formatRate = secs => {
      const value = Number(secs || 0);
      return value < 60 ? value + ' 秒' : Math.round(value / 60) + ' 分';
    };

    function render(body) {
      current = body;
      const preference = body.preference || {};
      const evaluation = body.evaluation || {};
      const entries = body.entries || [];
      const night = Boolean(body.night_pause_active);

      if (one('enabled')) one('enabled').checked = Boolean(preference.enabled);
      if (one('dsBefore')) one('dsBefore').value = preference.minutes_before ?? 10;
      if (one('dsAfter')) one('dsAfter').value = preference.minutes_after ?? 10;
      if (one('outside')) one('outside').value = Math.max(1, Math.round(Number(preference.outside_interval_secs || 300) / 60));

      setText(one('usable'), evaluation.usable_entries ?? 0);
      setText(one('insideRate'), formatRate((status && status.default_poll_interval_secs) || 10));
      setText(one('outsideRate'), formatRate(preference.outside_interval_secs || 300));

      const badge = one('statusBadge');
      if (badge) {
        badge.classList.toggle('active', Boolean(preference.enabled && !night));
        setText(
          badge.querySelector('span'),
          !preference.enabled ? '課表排程已關閉'
            : night ? '夜間停止輪詢'
            : evaluation.active ? '課表區間內'
            : '課外頻率輪詢'
        );
      }

      const box = one('activeWindows');
      if (box) {
        box.replaceChildren();
        if (evaluation.active_windows && evaluation.active_windows.length) {
          for (const window of evaluation.active_windows) {
            const card = document.createElement('div');
            card.className = 'window';
            const title = document.createElement('strong');
            title.textContent = window.course_name;
            const meta = document.createElement('div');
            meta.className = 'meta';
            meta.textContent = '上課 ' + window.class_start + '–' + window.class_end +
              '｜偵測 ' + window.detection_start + '–' + window.detection_end;
            card.append(title, meta);
            box.appendChild(card);
          }
        } else {
          const empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = night && preference.enabled
            ? '目前為 19:00–07:00 夜間停止時段'
            : evaluation.usable_entries
              ? '目前不在課內區間，依課外頻率輪詢'
              : '尚無可用課表，日間依課外頻率輪詢';
          box.appendChild(empty);
        }
      }

      setText(one('serverTime'), '伺服器時間：' + (body.server_time || '-'));
      renderUpcoming(preference, entries, body.server_time);
      renderLessons(entries);

      /* 讀取完成 → 記錄「已套用」快照，之後表單若偏離就是有未儲存變更。 */
      applied = formSnapshot();
      if (window.TronclassWorkspace?.updateDirty) window.TronclassWorkspace.updateDirty();
    }

    function renderUpcoming(preference, entries, serverTime) {
      const host = one('upcoming');
      if (!host) return;
      host.replaceChildren();
      const match = /(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(serverTime || '');
      if (!match) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = '無法取得伺服器時間';
        host.appendChild(empty);
        return;
      }
      const keys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const nowMinutes = (+match[4]) * 60 + (+match[5]);
      const weekday = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])).getUTCDay();
      const before = Number(preference.minutes_before ?? 10);
      const toMinutes = value => {
        const parts = String(value || '').split(':');
        return parts.length < 2 ? NaN : (+parts[0]) * 60 + (+parts[1]);
      };
      const list = [];
      for (let offset = 0; offset < 7; offset++) {
        const key = keys[(weekday + offset) % 7];
        for (const entry of entries) {
          if (entry.weekday !== key) continue;
          const start = toMinutes(entry.start_time);
          const end = toMinutes(entry.end_time);
          if (!isFinite(start) || !isFinite(end)) continue;
          if (offset === 0 && (start - before <= nowMinutes)) continue;
          list.push({ offset, start, end, entry });
        }
      }
      list.sort((a, b) => a.offset - b.offset || a.start - b.start);
      const hhmm = minutes => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
      const dayLabel = offset => offset === 0 ? '今天' : offset === 1 ? '明天' : DAY_LABELS[keys[(weekday + offset) % 7]];
      const top = list.slice(0, 3);
      if (!top.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = '今天之後沒有課表時段';
        host.appendChild(empty);
        return;
      }
      for (const item of top) {
        const row = document.createElement('div');
        row.className = 'up-row';
        const name = document.createElement('strong');
        name.textContent = item.entry.course_name || '未命名課程';
        const time = document.createElement('span');
        time.className = 'up-time';
        time.textContent = dayLabel(item.offset) + ' ' + hhmm(item.start) + '–' + hhmm(item.end);
        row.append(name, time);
        host.appendChild(row);
      }
    }

    function renderLessons(rows) {
      const host = one('lessons');
      if (!host) return;
      host.replaceChildren();
      if (!rows.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = '尚未建立課表。請先前往課表頁新增課程。';
        host.appendChild(empty);
        return;
      }
      for (const entry of rows) {
        const card = document.createElement('div');
        card.className = 'lesson';
        const left = document.createElement('div');
        const name = document.createElement('b');
        name.textContent = entry.course_name || '未命名課程';
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = (DAY_LABELS[entry.weekday] || entry.weekday) + ' · ' + (entry.classroom || '未設定教室');
        left.append(name, meta);
        const time = document.createElement('div');
        time.className = 'time';
        time.textContent = (entry.start_time || ('第 ' + entry.period_start + ' 節')) +
          ' – ' + (entry.end_time || ('第 ' + entry.period_end + ' 節'));
        card.append(left, time);
        host.appendChild(card);
      }
    }

    async function load() {
      const message = one('message');
      if (message) message.textContent = '讀取中…';
      try {
        const body = await api('/admin/api/detection-schedule?account_id=' + encodeURIComponent(chosen()));
        if (disposed) return;
        render(body);
        if (one('message')) one('message').textContent = '';
      } catch (error) {
        if (disposed || (error && error.name === 'AbortError')) return;
        if (one('message')) {
          one('message').className = 'message bad';
          one('message').textContent = error.message;
        }
      }
    }

    async function save() {
      const button = one('save');
      if (button) button.disabled = true;
      if (one('message')) {
        one('message').className = 'message';
        one('message').textContent = '儲存中…';
      }
      try {
        await api('/admin/api/detection-schedule', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            account_id: chosen(),
            enabled: Boolean(one('enabled')?.checked),
            minutes_before: Number(one('dsBefore')?.value),
            minutes_after: Number(one('dsAfter')?.value),
            outside_interval_secs: Number(one('outside')?.value) * 60,
          }),
        });
        if (disposed) return;
        // SAVE_MESSAGE_AFTER_RELOAD_V1：`load()` 會先把 #message 換成「讀取中…」再清空，
        // 所以成功訊息必須等重新載入結束後才寫，否則使用者永遠看不到「已儲存」。
        await load();
        if (disposed) return;
        if (one('message')) {
          one('message').className = 'message good';
          one('message').textContent = '設定已儲存並立即套用';
        }
      } catch (error) {
        if (disposed || (error && error.name === 'AbortError')) return;
        if (one('message')) {
          one('message').className = 'message bad';
          one('message').textContent = error.message;
        }
      } finally {
        if (button) button.disabled = false;
      }
    }

    async function boot() {
      try {
        status = await api('/admin/api/status?include_history=false');
        if (disposed) return;
        fillAccounts();
        await load();
      } catch (error) {
        if (disposed || (error && error.name === 'AbortError')) return;
        if (one('message')) {
          one('message').className = 'message bad';
          one('message').textContent = error.message;
        }
      }
    }

    /* 監聽一律帶 signal：頁面卸載時瀏覽器自動移除，不會殘留（P1-02）。 */
    one('account')?.addEventListener('change', load, { signal });
    one('reload')?.addEventListener('click', load, { signal });
    one('save')?.addEventListener('click', save, { signal });
    /* 表單異動時即時更新 beforeunload 警告（P1-01）。 */
    for (const id of ['enabled', 'dsBefore', 'dsAfter', 'outside']) {
      one(id)?.addEventListener('input', () => window.TronclassWorkspace?.updateDirty?.(), { signal });
      one(id)?.addEventListener('change', () => window.TronclassWorkspace?.updateDirty?.(), { signal });
    }

    boot();

    return {
      /* 未儲存變更：與最後一次讀取到的伺服器狀態比對。 */
      dirty() {
        if (!applied) return false;
        const now = formSnapshot();
        return now.enabled !== applied.enabled ||
          now.minutes_before !== applied.minutes_before ||
          now.minutes_after !== applied.minutes_after ||
          now.outside_minutes !== applied.outside_minutes;
      },
      /* leave：目前沒有需要「暫停」的狀態（沒有輪詢／SSE），保留鉤子給後續頁面。 */
      leave() {},
      /* dispose：作廢所有進行中的請求；listener 由 signal 自動解除。 */
      dispose() {
        disposed = true;
        status = null;
        applied = null;
        current = null;
      },
    };
  }

  /* ── 註冊到 Shell ─────────────────────────────────────────────────────── */
  if (window.TronclassWorkspacePages) {
    window.TronclassWorkspacePages.register(ROUTE_ID, ctx => createPage(ctx));
  }

  /* ── 獨立開啟（直接輸入 /admin/detection-schedule 或新分頁） ───────────── */
  function standaloneBoot() {
    /* 被 shell 掛載時 navigation.js 已標記 data-workspace-shell；此時不自行啟動。 */
    if (document.documentElement.dataset.workspaceShell === '1') return;
    const region = document.querySelector('[data-workspace-content]');
    if (!region) return;
    const controller = new AbortController();
    const page = createPage({ root: region, route: null, signal: controller.signal, standalone: true });
    /* STANDALONE_DIRTY_PARITY_V1：直開時沒有 controller 的 owner，dirty 狀態不會反映到
       documentElement，beforeunload 也不會攔。這裡用頁面自己的 dirty() 補上，
       讓直開與 shell 掛載的「離開前警告」行為一致（不動共用 Router）。 */
    if (page && typeof page.dirty === 'function') {
      const syncDirty = () => {
        if (page.dirty()) document.documentElement.dataset.tc6Dirty = '1';
        else delete document.documentElement.dataset.tc6Dirty;
      };
      /* 一定要用 bubble：頁面自己的 input listener（掛在欄位上）會叫
         TronclassWorkspace.updateDirty()，直開時沒有 owner 會把旗標清掉；
         bubble 階段才輪到我們把旗標補回去。 */
      document.addEventListener('input', syncDirty, { signal: controller.signal });
      document.addEventListener('change', syncDirty, { signal: controller.signal });
      window.addEventListener('beforeunload', (event) => {
        if (!page.dirty()) return;
        event.preventDefault();
        event.returnValue = '';
      }, { signal: controller.signal });
    }
    window.addEventListener('pagehide', () => controller.abort(), { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', standaloneBoot, { once: true });
  } else {
    standaloneBoot();
  }
})();
