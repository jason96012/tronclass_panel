/* ══════════════════════════════════════════════════════════════════════════
   個人設定 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/settings.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('settings', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/settings → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'settings';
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
    let disposed = false;
    function clearLifecycle() { /* 由各頁補上（timer／observer） */ }
    /* SETTINGS_DIRTY_V1：個人設定是「每張卡片各自儲存」的頁面。
       只有含儲存鈕的卡片（semesterApply／gsApply／digestSave／penTestApply／
       seoSubmit）在按下儲存前才有未儲存變更；主題、字級那類即時套用的控制項
       不該觸發離頁詢問（它們已寫進 localStorage，離開也不會掉資料）。
       儲存成功以卡片自己的訊息節點（*Msg，class 帶 ok／good）為準，
       失敗（bad）時維持 dirty，使用者才不會以為存好了。 */
    const SAVE_SELECTOR = '#semesterApply,#gsApply,#digestSave,#penTestApply,#seoSubmit';
    const MSG_SELECTOR = '[id$="Msg"]';
    let settingsDirtyFlag = false;
    /* SHELL_DIRTY_SYNC_V1：標記／清除未儲存後主動通知 shell，
       `html[data-tc6-dirty]` 才會即時反映（否則只有導覽當下才算得出來）。 */
    function syncShellDirty() {
      const ws = window.TronclassWorkspace;
      if (ws && typeof ws.updateDirty === 'function') {
        try { ws.updateDirty(); } catch (_) { /* shell 不在的話不影響頁面 */ }
      }
    }

    /* 卡片容器不一定是 <section>（個人設定的學期覆蓋是 div.cardbox），
       所以改成「往上找最近的、含儲存鈕的祖先」；找不到就不算未儲存。 */
    function owningCard(el) {
      for (var n = el; n && n !== root; n = n.parentElement) {
        if (n.querySelector && n.querySelector(SAVE_SELECTOR)) return n;
      }
      return null;
    }
    function markSettingsDirty(event) {
      const el = event.target;
      if (!el || !el.closest) return;
      if (!owningCard(el)) return;
      settingsDirtyFlag = true;
      syncShellDirty();
    }
    function settingsSavedWatched(mutations) {
      for (const m of mutations) {
        const node = m.target;
        const host = node.nodeType === 1 ? node : node.parentElement;
        if (!host || !host.closest || !host.closest(MSG_SELECTOR)) continue;
        if (/(^|\s)(ok|good)(\s|$)/.test(host.className || '')) {
          settingsDirtyFlag = false;
          syncShellDirty();
          return;
        }
      }
    }
    const settingsObserver = new MutationObserver(settingsSavedWatched);
    settingsObserver.observe(root, {
      subtree: true, attributes: true, attributeFilter: ['class'],
      childList: true, characterData: true,
    });
    root.addEventListener('input', markSettingsDirty, { signal });
    root.addEventListener('change', markSettingsDirty, { signal });
    const settingsDirty = () => settingsDirtyFlag;
    /* SHELL_HASH_RAIL_V1：設定頁的分類導覽用 `#grp-*` 錨點切換分類。掛進 shell 之後，
       改 location.hash 會讓宿主 router 的歷史處理跑一次（頁面被重掛、分類跳回第一個），
       使用者按分類看起來像「沒反應」。改成 replaceState 寫網址（不觸發 popstate／
       hashchange）再自己派發 hashchange 讓頁面更新：網址仍可分享／深連結，直開模式不變。 */
    root.addEventListener('click', event => {
      const anchor = event.target && event.target.closest
        ? event.target.closest('#settingsRail a[href^="#grp-"]') : null;
      if (!anchor) return;
      const hash = anchor.getAttribute('href');
      if (!hash || hash === '#') return;
      if (document.documentElement.dataset.workspaceShell !== '1') return;  // 直開：維持原樣
      event.preventDefault();
      try { history.replaceState(history.state, '', hash); } catch { /* ignore */ }
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      const panel = q(hash.slice(1));
      if (panel && panel.matches('details')) panel.open = true;
    }, { capture: true, signal });



/* ── INLINE SCRIPT 1/9 ── */

(()=>{
 const root=q('appSettingsRoot');
 const rail=document.createElement('nav');
 rail.id='settingsRail';
 rail.setAttribute('aria-label','設定分類');
 root.prepend(rail);
 const icons={
 school:'M2 9l10-5 10 5-10 5z M6 12v5q6 5 12 0v-5 M22 9v7',
 roll:'M8 4H5v17h14V4h-3 M9 2h6v5H9z M8 14l3 3 5-6',
 notify:'M4 18h16l-2-4V9a6 6 0 0 0-12 0v5z M10 21h4',
 security:'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M9 11l2 2 4-4',
 seo:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
 misc:'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
 ui:'M2 4h20v13H2z M12 17v4 M8 21h8'
 };
 const desktop=matchMedia('(min-width:1000px)');
 const panels=[...root.querySelectorAll('details.group'),q('grp-ui')];
 const links=panels.map(panel=>{
   const key=panel.id.slice(4);
   if(key==='school'||key==='ui'){
     const label=document.createElement('small');
     label.textContent=key==='ui'?'個人偏好':'功能與帳號';
     rail.append(label);
   }
   const link=document.createElement('a');
   link.href='#'+panel.id;
   const title=panel.querySelector('strong')?.textContent || '裝置外觀';
   link.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[key]+'"/></svg>';
   link.append(title);
   rail.append(link);
   if(key!=='ui'){
     const heading=document.createElement('h2');
     heading.className='category-title';
     heading.textContent=title;
     heading.hidden=true;
     panel.querySelector('summary').after(heading);
   }
   return link;
 });
 function render(){
   root.classList.toggle('workbench',desktop.matches);
   links.forEach((a,i)=>a.hidden=panels[i].matches('details')&&!panels[i].querySelector('.card:not([hidden])'));
   const active=links.find(a=>!a.hidden&&a.hash===location.hash)||links.find(a=>!a.hidden);
   panels.forEach((panel,i)=>{
     const selected=desktop.matches&&links[i]===active;
     panel.classList.toggle('chosen',selected);
     if(selected) links[i].setAttribute('aria-current','location');
     else links[i].removeAttribute('aria-current');
     if(panel.matches('details')){
       const heading=panel.querySelector('.category-title'); if(heading.hidden===selected)heading.hidden=!selected;
       if(selected && !panel.open){panel.open=true;panel.dataset.desktopOpened="1"}
       if(!desktop.matches && panel.dataset.desktopOpened){panel.open=location.hash==="#"+panel.id;delete panel.dataset.desktopOpened}
     }
   });
 }
 new MutationObserver(render).observe(root.querySelector('.settings-categories'),{subtree:true,attributes:true,attributeFilter:['hidden']});
 desktop.addEventListener('change',render);
 window.addEventListener('hashchange',()=>{render();if(desktop.matches)window.scrollTo(0,0)});
 render();
})();


/* ── INLINE SCRIPT 2/9 ── */

(function(){
  function openLinkedGroup(){
    var group=q(location.hash.slice(1));
    if(group && group.matches('#appSettingsRoot details.group')) group.open=true;
  }
  openLinkedGroup();
  window.addEventListener('hashchange',openLinkedGroup);
})();


/* ── INLINE SCRIPT 3/9 ── */

/* TEST_NOTIFICATION_CARD_V1: 邏輯直接內嵌本頁——HTML no-store 永遠新鮮，不受 static 快取影響 */
(function () {
  'use strict';
  function init() {
    var discordBtn = q('testDiscordBtn');
    var pushBtn = q('testPushBtn');
    var soundBtn = q('testSoundBtn');
    var bulletinBtn = q('testBulletinBtn');
    var digestBtn = q('testDigestBtn'); /* DIGEST_TEST_IN_TEST_CARD_V1 */
    var msg = q('testNotifyMsg');
    if (!discordBtn && !pushBtn && !soundBtn) return;
    function show(text, kind) {
      if (!msg) return;
      msg.textContent = text || '';
      msg.className = 'tmsg' + (kind ? ' ' + kind : '');
    }
    async function postJson(path) {
      var res = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json' }
      });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
      return body;
    }
    async function runButton(btn, fn) {
      if (!btn || btn.disabled) return;
      var old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '處理中…';
      try { await fn(); }
      catch (e) { show('測試失敗：' + (e && e.message ? e.message : e), 'bad'); }
      finally { btn.disabled = false; btn.textContent = old; }
    }
    if (discordBtn) discordBtn.addEventListener('click', function () {
      runButton(discordBtn, async function () {
        show('傳送中…');
        var r = await postJson('/admin/api/homework/test-notification');
        var sent = Array.isArray(r.channels) ? r.channels : [];
        var skipped = Array.isArray(r.skipped) ? r.skipped : [];
        if (sent.length > 0) {
          show('已發送至：' + sent.join('、') + (skipped.length > 0 ? '\n未發送：' + skipped.join('；') : ''), 'ok');
        } else {
          show('沒有任何可用的通知管道' + (skipped.length > 0 ? '：' + skipped.join('；') : ''), 'bad');
        }
      });
    });
    if (pushBtn) pushBtn.addEventListener('click', function () {
      runButton(pushBtn, async function () {
        show('安排測試中…');
        var r = await postJson('/admin/api/push/test');
        if (r && r.ok === false) throw new Error(r.error || '無法安排測試');
        show('已安排 ' + ((r && r.delay_secs) || 10) + ' 秒後發送推播，請立刻把 App 從多工畫面往上滑掉。', 'ok');
      });
    });
    if (bulletinBtn) bulletinBtn.addEventListener('click', function () {
      runButton(bulletinBtn, async function () {
        show('傳送中…');
        var r = await postJson('/admin/api/bulletins/test');
        if (r && r.ok === false) throw new Error(r.error || '無法發送測試');
        show('已發送公告測試推播到此帳號的訂閱裝置，點通知會開啟課程公告頁。', 'ok');
      });
    });
    /* DIGEST_TEST_IN_TEST_CARD_V1：晨間摘要測試——走 /admin/api/action { action: 'digest_test' }，只推給目前登入者 */
    if (digestBtn) digestBtn.addEventListener('click', function () {
      runButton(digestBtn, async function () {
        show('推送中…');
        var res = await fetch('/admin/api/action', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'digest_test' })
        });
        var body = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
        var n = Number(body.devices || 0);
        if (n > 0) show('測試摘要已推送到你的 ' + n + ' 台裝置', 'ok');
        else show('沒有可推送的裝置：請先在手機 Dashboard 訂閱背景推播', 'bad');
      });
    });
    if (soundBtn) soundBtn.addEventListener('click', function () {
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) { show('此瀏覽器不支援音效播放', 'bad'); return; }
        var cfg = {};
        try { cfg = JSON.parse(localStorage.getItem('tronclass_rollcall_sound_settings_v1')) || {}; } catch (_) { cfg = {}; }
        var ctx = new Ctx();
        var gain = ctx.createGain();
        gain.gain.value = Math.max(0.0001, Number(cfg.volume == null ? 0.35 : cfg.volume));
        gain.connect(ctx.destination);
        var notes = cfg.pattern === 'chime' ? [660, 880, 1100] : [880, 880];
        notes.forEach(function (freq, i) {
          var osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.value = freq;
          osc.connect(gain);
          var t0 = ctx.currentTime + i * 0.18;
          osc.start(t0);
          osc.stop(t0 + 0.15);
        });
        setTimeout(function () { ctx.close().catch(function () { }); }, 900);
        show('已播放：' + (cfg.pattern === 'chime' ? '三音提示' : '雙提示音'), 'ok');
      } catch (_) { show('播放失敗', 'bad'); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 4/9 ── */

/* GROUP_SUBMIT_RELAY_V1: 多帳號點名送出節奏（僅管理員；走 /admin/api/action runtime_settings） */
(function () {
  'use strict';
  var DEFAULT_BASE = 600, DEFAULT_JITTER = 2000, MAX_BASE = 10000, MAX_JITTER = 5000;
  var DEFAULT_QR_BASE = 600, DEFAULT_QR_JITTER = 600;
  var DEFAULT_RADAR_BASE = 600, DEFAULT_RADAR_JITTER = 2000;
  function init() {
    var card = q('groupSubmitCard');
    if (!card) return;
    var statusEl = q('gsStatus');
    var baseInput = q('gsBaseInput');
    var jitterInput = q('gsJitterInput');
    var qrBaseInput = q('gsQrBaseInput');
    var qrJitterInput = q('gsQrJitterInput');
    var radarBaseInput = q('gsRadarBaseInput');
    var radarJitterInput = q('gsRadarJitterInput');
    var msg = q('gsMsg');
    function show(text, kind) {
      if (!msg) return;
      msg.textContent = text || '';
      msg.className = 'tmsg' + (kind ? ' ' + kind : '');
    }
    function clampInt(value, fallback, max) {
      var n = parseInt(value, 10);
      if (!isFinite(n) || n < 0) return fallback;
      return Math.min(n, max);
    }
    function describe(base, jitter) {
      var low = (base / 1000).toFixed(2), high = ((base + jitter) / 1000).toFixed(2);
      if (base <= 0 && jitter <= 0) return '不等待（多位會同時送出）';
      if (jitter <= 0) return '固定 ' + low + ' 秒';
      return low + ' ～ ' + high + ' 秒（隨機）';
    }
    /* fix69：預估改成依「實際帳號數」計算（拿不到數量時退回「每多一個帳號最多 +X 秒」）。 */
    function estimate(base, jitter, count) {
      if (count > 0) {
        if (count <= 1) return '單一帳號：立即送出';
        return count + ' 個帳號最壞約 ' + (((base + jitter) * (count - 1)) / 1000).toFixed(1) + ' 秒';
      }
      return '每多一個帳號最多 +' + ((base + jitter) / 1000).toFixed(2) + ' 秒';
    }
    function render(base, jitter, qrBase, qrJitter, radarBase, radarJitter, accountCount) {
      if (baseInput) baseInput.value = String(base);
      if (jitterInput) jitterInput.value = String(jitter);
      if (qrBaseInput) qrBaseInput.value = String(qrBase);
      if (qrJitterInput) qrJitterInput.value = String(qrJitter);
      if (radarBaseInput) radarBaseInput.value = String(radarBase);
      if (radarJitterInput) radarJitterInput.value = String(radarJitter);
      var count = (typeof accountCount === 'number' && accountCount > 0) ? accountCount : 0;
      if (statusEl) {
        statusEl.textContent = '數字 ' + describe(base, jitter) + '（' + estimate(base, jitter, count) + '）'
          + '｜QR ' + describe(qrBase, qrJitter) + '（' + estimate(qrBase, qrJitter, count)
          + '，送出前會取最新 payload）'
          + '｜雷達 ' + describe(radarBase, radarJitter) + '（' + estimate(radarBase, radarJitter, count)
          + '，最多等 30 秒）';
      }
    }
    async function loadStatus() {
      try {
        var res = await fetch('/admin/api/status', {
          credentials: 'same-origin',
          headers: { 'Accept': 'application/json' }
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var body = await res.json();
        if (!body || !body.is_admin) { card.hidden = true; return; }
        card.hidden = false;
        var s = body.settings || {};
        var base = (typeof s.group_submit_interval_ms === 'number') ? s.group_submit_interval_ms : DEFAULT_BASE;
        var jitter = (typeof s.group_submit_jitter_ms === 'number') ? s.group_submit_jitter_ms : DEFAULT_JITTER;
        var qrBase = (typeof s.group_submit_qrcode_interval_ms === 'number') ? s.group_submit_qrcode_interval_ms : DEFAULT_QR_BASE;
        var qrJitter = (typeof s.group_submit_qrcode_jitter_ms === 'number') ? s.group_submit_qrcode_jitter_ms : DEFAULT_QR_JITTER;
        var radarBase = (typeof s.group_submit_radar_interval_ms === 'number') ? s.group_submit_radar_interval_ms : DEFAULT_RADAR_BASE;
        var radarJitter = (typeof s.group_submit_radar_jitter_ms === 'number') ? s.group_submit_radar_jitter_ms : DEFAULT_RADAR_JITTER;
        // fix69：用實際帳號數算預估（管理員看到的 accounts 就是全部帳號）。
        var accountCount = (body && Array.isArray(body.accounts)) ? body.accounts.length : 0;
        render(base, jitter, qrBase, qrJitter, radarBase, radarJitter, accountCount);
      } catch (e) {
        if (statusEl) statusEl.textContent = '讀取失敗：' + (e && e.message ? e.message : e);
      }
    }
    async function apply(base, jitter, qrBase, qrJitter, radarBase, radarJitter) {
      show('套用中…');
      try {
        var res = await fetch('/admin/api/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'runtime_settings', group_submit_interval_ms: base, group_submit_jitter_ms: jitter, group_submit_qrcode_interval_ms: qrBase, group_submit_qrcode_jitter_ms: qrJitter, group_submit_radar_interval_ms: radarBase, group_submit_radar_jitter_ms: radarJitter })
        });
        var body = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
        /* PERSISTED_RUNTIME_SETTINGS_V1（fix104）：設定會寫檔；寫檔失敗時要講清楚（不要讓人以為存好了）。 */
        var savedNote = body.persist_error
          ? '，但寫檔失敗：' + body.persist_error + '（重啟後會回到上次成功保存的值）'
          : '（已永久保存，重啟後仍沿用）';
        show('已套用：數字 ' + describe(base, jitter) + '、QR ' + describe(qrBase, qrJitter) + '、雷達 ' + describe(radarBase, radarJitter) + '（即時生效' + savedNote + '）', body.persist_error ? 'bad' : 'ok');
        loadStatus();
      } catch (e) {
        show('套用失敗：' + (e && e.message ? e.message : e), 'bad');
      }
    }
    var applyBtn = q('gsApply');
    if (applyBtn) applyBtn.addEventListener('click', function () {
      apply(
        clampInt(baseInput && baseInput.value, DEFAULT_BASE, MAX_BASE),
        clampInt(jitterInput && jitterInput.value, DEFAULT_JITTER, MAX_JITTER),
        clampInt(qrBaseInput && qrBaseInput.value, DEFAULT_QR_BASE, MAX_BASE),
        clampInt(qrJitterInput && qrJitterInput.value, DEFAULT_QR_JITTER, MAX_JITTER),
        clampInt(radarBaseInput && radarBaseInput.value, DEFAULT_RADAR_BASE, MAX_BASE),
        clampInt(radarJitterInput && radarJitterInput.value, DEFAULT_RADAR_JITTER, MAX_JITTER)
      );
    });
    var resetBtn = q('gsReset');
    if (resetBtn) resetBtn.addEventListener('click', function () { apply(DEFAULT_BASE, DEFAULT_JITTER, DEFAULT_QR_BASE, DEFAULT_QR_JITTER, DEFAULT_RADAR_BASE, DEFAULT_RADAR_JITTER); });
    loadStatus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 5/9 ── */

/* INDEXNOW_V1（fix105）：搜尋引擎收錄卡片——僅管理員。
   顯示 Bing／Google 站台驗證是否已設定、IndexNow 金鑰與最近一次提交結果，
   並提供「立即提交給 Bing」按鈕（走 /admin/api/action indexnow_submit）。 */
(function () {
  'use strict';
  function init() {
    var card = q('seoCard');
    if (!card) return;
    var landingEl = q('seoLanding');
    var bingEl = q('seoBing');
    var googleEl = q('seoGoogle');
    var keyEl = q('seoKey');
    var lastEl = q('seoLast');
    var msg = q('seoMsg');
    function setText(el, text) { if (el) el.textContent = text; }
    function show(text, kind) {
      if (!msg) return;
      msg.textContent = text || '';
      msg.className = 'tmsg' + (kind ? ' ' + kind : '');
    }
    function verText(on) {
      return on
        ? '已設定（首頁會帶驗證 meta）'
        : '未設定（要用的話，把 Bing／Google 給的字串設成部署環境變數後重新建置）';
    }
    async function loadStatus() {
      try {
        var res = await fetch('/admin/api/status', {
          credentials: 'same-origin',
          headers: { 'Accept': 'application/json' }
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var body = await res.json();
        if (!body || !body.is_admin) { card.hidden = true; return; }
        card.hidden = false;
        var seo = body.seo || {};
        var ix = seo.indexnow || {};
        setText(landingEl, seo.landing || '—');
        setText(bingEl, verText(!!seo.bing_verification));
        setText(googleEl, verText(!!seo.google_verification));
        setText(keyEl, ix.key
          ? (ix.key + '（金鑰檔：' + (ix.key_path || '') + '）')
          : '尚未產生（重啟服務後會自動產生並寫入 config/indexnow.json）');
        if (ix.last_submit) {
          setText(lastEl, (ix.last_ok ? '✅ ' : '❌ ') + ix.last_submit
            + (ix.last_status == null ? '' : '（HTTP ' + ix.last_status + '）')
            + '：' + (ix.last_message || ''));
        } else {
          setText(lastEl, '還沒有提交過（服務啟動後會自動送一次）');
        }
      } catch (e) {
        setText(lastEl, '讀取失敗：' + (e && e.message ? e.message : e));
      }
    }
    async function submitNow() {
      show('提交中…');
      try {
        var res = await fetch('/admin/api/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'indexnow_submit' })
        });
        var body = await res.json().catch(function () { return {}; });
        if (res.ok && body.ok !== false) show(body.message || '已提交', 'ok');
        else show(body.error || body.message || ('HTTP ' + res.status), 'bad');
        loadStatus();
      } catch (e) {
        show('提交失敗：' + (e && e.message ? e.message : e), 'bad');
      }
    }
    var submitBtn = q('seoSubmit');
    if (submitBtn) submitBtn.addEventListener('click', submitNow);
    var wmtBtn = q('seoWmt');
    if (wmtBtn) wmtBtn.addEventListener('click', function () {
      // 外部連結用 window.open（CSP 只限制資源載入，不擋導覽）。
      window.open('https://www.bing.com/webmasters/', '_blank', 'noopener');
    });
    loadStatus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 6/9 ── */

/* RUNTIME_SEMESTER_OVERRIDE_V1: 學期判定卡片——僅管理員；走 /admin/api/action runtime_settings */
(function () {
  'use strict';
  function init() {
    var card = q('semesterCard');
    if (!card) return;
    var statusEl = q('semesterStatus');
    var input = q('semesterInput');
    var msg = q('semesterMsg');
    var presetsBox = q('semesterPresets');

    function show(text, kind) {
      if (!msg) return;
      msg.textContent = text || '';
      msg.className = 'tmsg' + (kind ? ' ' + kind : '');
    }
    // 台北時間的「目前學期」[民國學年, 學期]，與後端推算規則一致
    function currentSem() {
      var now = new Date(Date.now() + 8 * 3600 * 1000);
      var y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
      if (m >= 8) return [y - 1911, 1];
      if (m <= 1) return [y - 1912, 1];
      return [y - 1912, 2];
    }
    function shift(sem, delta) {
      var roc = sem[0], term = sem[1], i;
      for (i = 0; i < Math.abs(delta); i++) {
        if (delta > 0) { if (term === 1) term = 2; else { roc += 1; term = 1; } }
        else { if (term === 2) term = 1; else { roc -= 1; term = 2; } }
      }
      return [roc, term];
    }
    function semCode(sem) { return String(sem[0]) + String(sem[1]); }
    function semLabel(sem) { return '民國' + sem[0] + (sem[1] === 1 ? '上' : '下') + '（' + semCode(sem) + '）'; }

    // 快速選擇：上一學期 / 本學期 / 下一學期
    [['上一學期', -1], ['本學期', 0], ['下一學期', 1]].forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ghost';
      var sem = shift(currentSem(), item[1]);
      btn.textContent = item[0] + '：' + semLabel(sem);
      btn.addEventListener('click', function () { if (input) { input.value = semCode(sem); show('已填入 ' + semLabel(sem) + '，按「套用」生效'); } });
      if (presetsBox) presetsBox.appendChild(btn);
    });

    async function loadStatus() {
      try {
        var res = await fetch('/admin/api/status', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var body = await res.json();
        if (!body || !body.is_admin) { card.hidden = true; return; }
        card.hidden = false;
        var cur = currentSem();
        var raw = body.settings && body.settings.semester_override;
        if (raw) {
          statusEl.textContent = '覆蓋中：' + raw + '（自動推算為 ' + semLabel(cur) + '）';
        } else {
          statusEl.textContent = '自動推算：' + semLabel(cur);
        }
      } catch (e) {
        statusEl.textContent = '讀取失敗：' + (e && e.message ? e.message : e);
      }
    }
    async function applyOverride(value) {
      show('套用中…');
      try {
        var res = await fetch('/admin/api/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'runtime_settings', semester_override: value })
        });
        var body = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
        /* PERSISTED_RUNTIME_SETTINGS_V1（fix104）：會寫檔；寫檔失敗要看得出來。 */
        var saved = body.persist_error ? '，但寫檔失敗：' + body.persist_error : '，已永久保存';
        if (value) show('已套用學期覆蓋：' + value + '（即時生效' + saved + '）', body.persist_error ? 'bad' : 'ok');
        else show('已恢復自動推算（即時生效' + saved + '）', body.persist_error ? 'bad' : 'ok');
        loadStatus();
      } catch (e) {
        show('套用失敗：' + (e && e.message ? e.message : e), 'bad');
      }
    }
    var applyBtn = q('semesterApply');
    if (applyBtn) applyBtn.addEventListener('click', function () {
      var v = (input && input.value ? input.value : '').trim();
      if (!v) { show('請先輸入學期（例：1151），或點「恢復自動」', 'bad'); return; }
      applyOverride(v);
    });
    var autoBtn = q('semesterAuto');
    if (autoBtn) autoBtn.addEventListener('click', function () { applyOverride(''); });
    loadStatus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();


/* ── INLINE SCRIPT 7/9 ── */

/* PEN_TEST_V1: 滲透測試白名單卡片。
   只在 pen_test 建置下顯示——判斷依據是 /admin/api/status 回應上的
   `x-pen-test-mode` 標頭（正式建置不會有）。這樣白名單設定就算留在
   config/runtime_settings.json 裡，正式版也看不到、更不會生效。 */
(function () {
  'use strict';
  var card = q('penTestCard');
  if (!card) return;
  var modeEl = q('penTestMode');
  var statusEl = q('penTestStatus');
  var input = q('penTestInput');
  var msg = q('penTestMsg');

  function show(text, kind) {
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = 'tmsg' + (kind === 'bad' ? ' bad' : kind === 'ok' ? ' ok' : '');
  }

  function parseList(text) {
    return (text || '').split('\n')
      .map(function (line) { return line.trim(); })
      .filter(function (line) { return line.length > 0; });
  }

  async function loadStatus() {
    try {
      var res = await fetch('/admin/api/status', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var body = await res.json();
      if (!body || !body.is_admin) { card.hidden = true; return; }
      /* 只有 pen_test 建置會帶這個標頭（見 waf_firewall_middleware）。 */
      var penBuild = res.headers.get('x-pen-test-mode') === '1';
      if (!penBuild) { card.hidden = true; return; }
      card.hidden = false;
      if (modeEl) modeEl.textContent = 'pen_test 建置（防護已關閉）';
      var list = (body.settings && Array.isArray(body.settings.pen_test_whitelist))
        ? body.settings.pen_test_whitelist : [];
      if (statusEl) statusEl.textContent = list.length ? (list.length + ' 筆：' + list.join('、')) : '（空，未放行任何來源）';
      if (input && document.activeElement !== input) input.value = list.join('\n');
    } catch (e) {
      if (statusEl) statusEl.textContent = '讀取失敗：' + (e && e.message ? e.message : e);
    }
  }

  async function save(list) {
    show('套用中…');
    try {
      var res = await fetch('/admin/api/action', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ action: 'runtime_settings', pen_test_whitelist: list })
      });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
      var saved = body.persist_error ? '，但寫檔失敗：' + body.persist_error : '，已永久保存';
      show('已套用白名單（即時生效' + saved + '）', body.persist_error ? 'bad' : 'ok');
      loadStatus();
    } catch (e) {
      show('套用失敗：' + (e && e.message ? e.message : e), 'bad');
    }
  }

  var applyBtn = q('penTestApply');
  if (applyBtn) applyBtn.addEventListener('click', function () {
    var list = parseList(input && input.value ? input.value : '');
    if (!list.length) { show('白名單是空的。若要清空，請按「清空」', 'bad'); return; }
    if (list.length > 32) { show('最多 32 筆，目前 ' + list.length + ' 筆', 'bad'); return; }
    save(list);
  });
  var clearBtn = q('penTestClear');
  if (clearBtn) clearBtn.addEventListener('click', function () {
    if (input) input.value = '';
    save([]);
  });
  loadStatus();
})();


/* ── INLINE SCRIPT 8/9 ── */

/* MORNING_DIGEST_V1: 晨間摘要設定卡片 */
(function () {
  'use strict';
  var card = q('digestCard');
  if (!card) return;
  var enabledEl = q('digestEnabled');
  var timeEl = q('digestTime');
  var msg = q('digestMsg');
  function show(text, kind) {
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = 'tmsg' + (kind ? ' ' + kind : '');
  }
  async function load() {
    try {
      var res = await fetch('/admin/api/status', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var body = await res.json();
      if (!body || !body.is_admin) { card.hidden = true; return; }
      card.hidden = false;
      var digest = body.digest || {};
      if (enabledEl) enabledEl.checked = digest.enabled !== false;
      if (timeEl && digest.time) timeEl.value = digest.time;
    } catch (e) {
      show('讀取失敗：' + (e && e.message ? e.message : e), 'bad');
    }
  }
  var saveBtn = q('digestSave');
  if (saveBtn) saveBtn.addEventListener('click', async function () {
    show('儲存中…');
    try {
      var res = await fetch('/admin/api/action', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          action: 'digest_settings',
          digest_enabled: !!(enabledEl && enabledEl.checked),
          digest_time: (timeEl && timeEl.value ? timeEl.value : '').trim()
        })
      });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(body.error || body.message || ('HTTP ' + res.status));
      var t = body.digest && body.digest.time ? body.digest.time : '';
      show('已儲存：每天 ' + (t || '08:00') + ' 推送晨間摘要（即時生效）', 'ok');
    } catch (e) {
      show('儲存失敗：' + (e && e.message ? e.message : e), 'bad');
    }
  });
  /* DIGEST_TEST_IN_TEST_CARD_V1：測試按鈕邏輯已移至上方「測試通知」卡的腳本 */
  load();
})();


/* ── INLINE SCRIPT 9/9 ── */

/* 依實際可見的卡片數量，讓每組最後一列撐滿：電腦 3 欄、平板 2 欄；手機單欄不處理。
   只設定 data-span 屬性（不寫 style），群組內「寬卡」會把列切斷。 */
(function(){
  'use strict';
  var root=q('appSettingsRoot');
  if(!root)return;
  function colsNow(){
    if(window.matchMedia('(min-width:1100px)').matches)return 3;
    if(window.matchMedia('(min-width:641px)').matches)return 2;
    return 1;
  }
  function fillRows(){
    var cols=colsNow();
    root.querySelectorAll('.cards').forEach(function(box){
      [].slice.call(box.querySelectorAll(':scope > .card[data-span]')).forEach(function(c){c.removeAttribute('data-span');});
      box.removeAttribute('data-cols');
      if(cols<2)return;
      var kids=[].slice.call(box.children).filter(function(c){
        return c.classList.contains('card') && !c.hidden && getComputedStyle(c).display!=='none';
      });
      var hasWide=kids.some(function(c){return c.classList.contains('wide');});
      var eff=cols;
      // 三欄時若只剩 2 張（或 5 張）卡：改用兩欄，兩張等寬，不會 1:2 不對稱。
      if(!hasWide && cols===3 && kids.length%3===2){eff=2;box.setAttribute('data-cols','2');}
      var run=[];
      function flush(){
        if(run.length){
          var rem=run.length%eff;
          if(rem){run[run.length-1].setAttribute('data-span',String(eff-rem+1));}
        }
        run=[];
      }
      kids.forEach(function(c){
        if(c.classList.contains('wide')){flush();return;}
        run.push(c);
        if(run.length===eff){run=[];}
      });
      flush();
    });
  }
  var raf=0;
  function schedule(){
    if(raf)return;
    raf=requestAnimationFrame(function(){raf=0;fillRows();});
  }
  new MutationObserver(schedule).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','class']});
  window.addEventListener('resize',schedule);
  window.addEventListener('load',schedule);
  fillRows();
})();

    activePage = {
      dirty() { return settingsDirty(); },
      leave() {},
      dispose() {
        disposed = true;
        settingsDirtyFlag = false;
        settingsObserver.disconnect();
        clearLifecycle();
      },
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
    const page = createPage({ root: region, route: null, signal: controller.signal, standalone: true });

    /* STANDALONE_DIRTY_PARITY_V1：直開（沒有 controller owner）時仍要反映未儲存狀態，
       重新整理／關閉分頁才會攔。與 detection-schedule 同一份實作。 */
    if (page && typeof page.dirty === 'function') {
      const syncDirty = () => {
        if (page.dirty()) document.documentElement.dataset.tc6Dirty = '1';
        else delete document.documentElement.dataset.tc6Dirty;
      };
      /* 一定用 bubble 階段：頁面自己的 input listener 先跑，這裡負責補回旗標。 */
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
