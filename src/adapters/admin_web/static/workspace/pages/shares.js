/* ══════════════════════════════════════════════════════════════════════════
   分享管理 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/shares.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('shares', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/shares → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'shares';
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

    /* OWN_CONFIRM_V1：原生 confirm() 會擋住整個宿主（Header／導覽都停住），也無法
       跟著頁面樣式走。改成頁面自己擁有的對話框：掛在 ownLayer（卸載時隨 outlet
       一起消失），回傳 Promise<boolean>——確定 true、取消／ESC／點背景 false。
       頁面原本的「取消＝不做任何事」語意完全不變。 */
    let pendingConfirmCloser = null;
    function askOwnConfirm(text) {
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
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'tc6-confirm-cancel';
        cancelBtn.textContent = '取消';
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'tc6-confirm-ok';
        okBtn.textContent = '確定';
        row.append(cancelBtn, okBtn);
        box.append(p, row);
        wrap.append(box);
        ownLayer.appendChild(wrap);
        function close(value) {
          if (!wrap.isConnected) return;
          wrap.remove();
          pendingConfirmCloser = null;
          resolve(value);
        }
        cancelBtn.addEventListener('click', () => close(false), { signal });
        okBtn.addEventListener('click', () => close(true), { signal });
        wrap.addEventListener('click', event => { if (event.target === wrap) close(false); }, { signal });
        wrap.addEventListener('keydown', event => { if (event.key === 'Escape') close(false); }, { signal });
        pendingConfirmCloser = () => close(false);
        okBtn.focus();
      });
    }
    function closePendingConfirm() { if (pendingConfirmCloser) pendingConfirmCloser(); }
    let disposed = false;
    function clearLifecycle() { /* 由各頁補上（timer／observer） */ }

// shares-admin.js — 分享連結管理頁前端（管理員）。
// TRUSTED_TYPES_V1: 後台 CSP 為 require-trusted-types-for 'script' + trusted-types default dompurify，
// innerHTML 字串會經過頁面既有的 default policy（trusted-types-init.js 或 pages.rs 的 inline 守衛，
// 皆為消毒型，見 M1）。本檔不再自建 identity policy：那會把已消毒的 default 覆寫成原樣放行。
// SHARE_V2: 新增密碼／檢視次數／最後存取欄位、存取紀錄展開列；撤銷時帶 sid 精準撤銷。
(function () {
  'use strict';

  function setHTML(el, html) {
    el.innerHTML = html;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>\"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function fmtDate(secs) {
    try { return new Date(secs * 1000).toLocaleString(); } catch (e) { return String(secs); }
  }
  var ACTION_LABELS = {
    view: '開啟預覽',
    download: '下載',
    unlock_ok: '密碼正確',
    unlock_fail: '密碼錯誤',
    blocked_limit: '達次數上限（已擋）'
  };
  // 新連結用伺服器給的 public_path（含 sid 與 v2 簽章）；舊連結退回 v1 組法。
  function buildLink(rec) {
    if (rec.public_path) return location.origin + rec.public_path;
    return location.origin + '/pub/share?path=' + encodeURIComponent(rec.path) + '&exp=' + rec.exp + '&sig=' + rec.sig;
  }

  function showQr(link) {
    var old = q('share-modal'); if (old) old.remove();
    var bg = document.createElement('div'); bg.id = 'share-modal'; bg.className = 'modal-bg';
    var m = document.createElement('div'); m.className = 'modal';
    setHTML(m,
      '<div class="share-modal-title">分享連結</div>'
      + '<div id="qr" class="share-qr-box"></div>'
      + '<div class="linkbox" id="lnk"></div>'
      + '<div class="share-actions">'
      + '<button id="cp" class="primary" type="button">複製連結</button>'
      + '<button id="cl" type="button">關閉</button></div>');
    bg.appendChild(m); ownLayer.appendChild(bg);
    q('lnk').textContent = link;
    try {
      if (typeof qrcode === 'function') {
        var qr = qrcode(0, 'M'); qr.addData(link); qr.make();
        setHTML(q('qr'), qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }));
        var svg = q('qr').querySelector('svg'); if (svg) { svg.style.width = '220px'; svg.style.height = '220px'; }
      } else { q('qr').textContent = '（QR 需 qrcode.min.js）'; }
    } catch (e) { q('qr').textContent = 'QR 產生失敗'; }
    q('cp').onclick = function () {
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject())
        .then(function () { q('cp').textContent = '已複製'; })
        .catch(function () { window.prompt('複製：', link); });
    };
    q('cl').onclick = function () { bg.remove(); };
    bg.onclick = function (e) { if (e.target === bg) bg.remove(); };
  }

  function viewsLabel(r) {
    if (!r.sid) return '—';
    return r.max_views ? (r.views + ' / ' + r.max_views) : (r.views + ' / 不限');
  }
  function lastLabel(r) {
    return r.sid && r.last_access ? fmtDate(r.last_access) : '—';
  }
  function logHtml(r) {
    if (!r.access || !r.access.length) return '<div class="empty">尚無存取紀錄</div>';
    var rows = r.access.map(function (a) {
      return '<tr><td class="td-nowrap">' + esc(fmtDate(a.time)) + '</td>'
        + '<td>' + esc(ACTION_LABELS[a.action] || a.action) + '</td>'
        + '<td>' + esc(a.ip) + '</td>'
        + '<td class="ua">' + esc(a.ua) + '</td></tr>';
    }).join('');
    var more = (r.access_total > r.access.length)
      ? '<div class="sub">僅顯示最近 ' + r.access.length + ' 筆（共 ' + r.access_total + ' 筆，最多保留 200 筆）</div>'
      : '';
    return '<table class="log"><thead><tr><th>時間</th><th>動作</th><th>IP</th><th>裝置／瀏覽器</th></tr></thead><tbody>'
      + rows + '</tbody></table>' + more;
  }

  function render(list) {
    var content = q('content');
    if (!list || !list.length) { setHTML(content, '<div class="empty">尚無分享連結</div>'); return; }
    var now = Math.floor(Date.now() / 1000);
    var active = list.filter(function (r) { return !r.revoked && r.exp >= now && r.target_state === 'present' && (!r.max_views || r.views < r.max_views); }).length;
    var totalViews = list.reduce(function (s, r) { return s + (r.views || 0); }, 0);
    var missing = list.filter(function (r) { return r.target_state === 'missing'; }).length;
    var unknown = list.filter(function (r) { return r.target_state !== 'present' && r.target_state !== 'missing'; }).length;
    var summary = '<div class="sub">共 ' + list.length + ' 條｜已確認有效 ' + active + ' 條｜目標不存在 ' + missing + ' 條｜目標狀態未知 ' + unknown + ' 條｜累計開啟預覽 ' + totalViews + ' 次</div>'
      + '<div class="sub">檔案不存在的連結仍保留紀錄；可手動撤銷。撤銷不會移除紀錄或改指其他檔案，請對新檔重新建立分享連結。</div>';
    var rows = list.map(function (r, i) {
      var revoked = !!r.revoked;
      var expired = r.exp < now;
      var badge = revoked ? '<span class="badge rev">已撤銷</span>'
        : expired ? '<span class="badge exp">已過期</span>'
        : r.target_state === 'missing' ? '<span class="badge rev">檔案不存在</span>'
        : r.target_state !== 'present' ? '<span class="badge exp">檔案狀態未知</span>'
        : (r.max_views && r.views >= r.max_views) ? '<span class="badge exp">已達次數上限</span>'
        : '<span class="badge ok">有效</span>';
      return '<tr>'
        + '<td class="path">' + esc(r.path) + (r.sid ? '' : ' <span class="tag">舊版</span>') + '</td>'
        + '<td class="td-nowrap">' + fmtDate(r.exp) + '</td>'
        + '<td>' + badge + '</td>'
        + '<td>' + (r.sid ? (r.has_password ? '🔒 有' : '—') : '—') + '</td>'
        + '<td class="td-nowrap">' + esc(viewsLabel(r)) + '</td>'
        + '<td class="td-nowrap">' + esc(lastLabel(r)) + '</td>'
        + '<td class="td-nowrap">'
        + '<button type="button" data-qr="' + i + '">QR／複製</button> '
        + (r.sid ? '<button type="button" data-log="' + i + '">紀錄（' + (r.access_total || 0) + '）</button> ' : '')
        + (revoked ? '' : '<button type="button" class="danger" data-revoke="' + i + '">撤銷</button>')
        + '</td></tr>'
        + (r.sid ? '<tr class="log-row" id="log-' + i + '" hidden><td colspan="7">' + logHtml(r) + '</td></tr>' : '');
    }).join('');
    setHTML(content, summary
      + '<table><thead><tr><th>檔案路徑</th><th>到期時間</th><th>狀態</th><th>密碼</th><th>檢視次數</th><th>最後存取</th><th>動作</th></tr></thead><tbody>'
      + rows + '</tbody></table>');

    content.querySelectorAll('[data-qr]').forEach(function (b) {
      b.addEventListener('click', function () { showQr(buildLink(list[+b.getAttribute('data-qr')])); });
    });
    content.querySelectorAll('[data-log]').forEach(function (b) {
      b.addEventListener('click', function () {
        var row = q('log-' + b.getAttribute('data-log'));
        if (row) row.hidden = !row.hidden;
      });
    });
    content.querySelectorAll('[data-revoke]').forEach(function (b) {
      b.addEventListener('click', function () {
        var rec = list[+b.getAttribute('data-revoke')];
        if (b.dataset.busy === '1') return;          /* 防重複提交 */
        b.dataset.busy = '1';
        askOwnConfirm('確定撤銷此分享連結？\n' + rec.path).then(function (ok) {
          if (!ok) { delete b.dataset.busy; return; }   /* 取消＝不送出請求 */
          fetch('/admin/api/shares/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: rec.path, exp: rec.exp, sid: rec.sid || '' })
        }).then(function (r) { if (!r.ok) throw new Error('revoke failed'); return r.json(); })
            .then(function (result) {
              if (!result.revoked) pageMsg('未找到可撤銷的連結，請重新整理確認。');
              load();
            })
            .catch(function () { pageMsg('撤銷失敗'); })
            .then(function () { delete b.dataset.busy; });
        });
      });
    });
  }

  /* OWN_MSG_V1：alert() 的替代品——訊息掛在 ownLayer，卸載時一起消失。 */
  function pageMsg(text) {
    const box = document.createElement('div');
    box.className = 'tc6-msg';
    box.setAttribute('role', 'status');
    box.textContent = String(text == null ? '' : text);
    ownLayer.appendChild(box);
    window.setTimeout(function () { if (box.isConnected) box.remove(); }, 4000);
  }

  function load() {
    setHTML(q('content'), '<div class="empty">載入中…</div>');
    fetch('/admin/api/shares', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { render((j && j.items) || []); })
      .catch(function () { setHTML(q('content'), '<div class="empty">載入失敗（需管理員登入）</div>'); });
  }

  /* SHELL_BOOT_V1：掛載時 DOMContentLoaded 已觸發，直接 boot。 */
  (function bootShares() {
    var rb = q('refresh'); if (rb) rb.addEventListener('click', load, { signal });
    load();
  })();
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
