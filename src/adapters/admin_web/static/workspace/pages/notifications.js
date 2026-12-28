/* ══════════════════════════════════════════════════════════════════════════
   通知設定 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/notifications.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('notifications', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/notifications → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'notifications';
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
    /* NOTIFICATIONS_DIRTY_V1 ──────────────────────────────────────────────
       通知設定有五張卡片（綁定／通知管道／上課提醒／晨間摘要／作業階梯），
       每張都有自己的儲存鈕與訊息節點。原本 dirty() 固定回 false，等於
       「改了開關但沒按儲存」直接離頁不會被攔，設定默默消失。
       規則與 settings 頁一致：
         · 內容區內 input/change 落在「含儲存鈕的卡片」→ 標記未儲存
         · 該卡片的訊息節點（*Msg）變成 ok/good → 視為已儲存，清掉標記
       即時點名提示音（rollcallSound*）只寫 localStorage、沒有儲存鈕，不列入。
       限制（與 settings 相同）：任一張卡片儲存成功即清掉整頁標記。 */
    const SAVE_SELECTOR = '#bindingSave,#notifySave,#classReminderSave,' +
      '#digestPrefSave,#hwLadderSave';
    const MSG_SELECTOR = '[id$="Msg"]';
    let notifyDirtyFlag = false;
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
    function markNotifyDirty(event) {
      const el = event.target;
      if (!el || !el.closest) return;
      if (!owningCard(el)) return;
      notifyDirtyFlag = true;
      syncShellDirty();
    }
    function notifySavedWatched(mutations) {
      for (const m of mutations) {
        const node = m.target;
        const host = node.nodeType === 1 ? node : node.parentElement;
        if (!host || !host.closest || !host.closest(MSG_SELECTOR)) continue;
        if (/(^|\s)(ok|good)(\s|$)/.test(host.className || '')) {
          notifyDirtyFlag = false;
          syncShellDirty();
          return;
        }
      }
    }
    const notifyObserver = new MutationObserver(notifySavedWatched);
    notifyObserver.observe(root, {
      subtree: true, attributes: true, attributeFilter: ['class'],
      childList: true, characterData: true,
    });
    root.addEventListener('input', markNotifyDirty, { signal });
    root.addEventListener('change', markNotifyDirty, { signal });
    function clearLifecycle() {
      notifyObserver.disconnect();
    }

/* NOTIFICATIONS_PAGE_V1 — 獨立通知設定頁（/admin/notifications）
 *
 * 由 dashboard 內嵌「通知」分頁改為獨立網頁（NOTIFICATIONS_STANDALONE_PAGE_V1）。
 * 本檔自包含，不依賴 dashboard 的 tab/view 系統：
 * 1) Discord／Web Push 通知開關：GET/POST /admin/api/notifications/preferences
 *    （CHANNEL_PREFS_V1：GET 回 channels.discord / channels.push 兩組；POST 帶 channel）
 * 2) 上課前 Discord 提醒：GET/POST /admin/api/class_reminder
 * 3) 作業截止提醒階梯：GET/POST /admin/api/homework/ladder（HOMEWORK_LADDER_V1）
 * 3b) 晨間摘要每帳號開關：GET/POST /admin/api/digest/preference（DIGEST_PER_ACCOUNT_V1）
 * 4) 即時點名提示音：localStorage（tronclass_rollcall_sound_settings_v1，
 *    與控制台 dashboard 內的 TronclassRollcallAlertSettings 共用同一個 key）
 * 未登入（401/403）時導回登入頁。
 */

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  async function parseResponse(res) {
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var e = new Error(body.error || body.message || ('HTTP ' + res.status));
      e.status = res.status;
      throw e;
    }
    return body;
  }
  async function api(path, opts) {
    opts = opts || {};
    opts.credentials = opts.credentials || 'same-origin';
    opts.cache = opts.cache || 'no-store';
    return fetch(path, opts).then(parseResponse);
  }
  function setMsg(id, text, kind) {
    var el = q(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
  }
  function verifySession() {
    /* LOGIN_PERF_V1：伺服器送出這頁時已驗證過 session（<html data-auth="ok">），不必再打一次。 */
    if (document.documentElement.getAttribute('data-auth') === 'ok') return;
    fetch('/admin/api/status', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) {
        location.replace('/admin?next=' + encodeURIComponent('/admin/notifications'));
      }
    }).catch(function () { /* 驗證失敗時保留原頁 */ });
  }

  var lastStatus = null;
  var forceStatusRefresh = false; /* BINDING_SELF_SERVICE_V1：儲存綁定後略過 runtime 快取 */
  async function loadStatus() {
    if (lastStatus) return lastStatus;
    var force = forceStatusRefresh; forceStatusRefresh = false;
    lastStatus = await (window.TronclassRuntime && window.TronclassRuntime.statusSummary
      ? window.TronclassRuntime.statusSummary(force)
      : api('/admin/api/status?include_history=false&history_limit=0'));
    return lastStatus;
  }

  async function fillAccountSelect(sel, onReady) {
    try {
      var st = await loadStatus();
      var old = sel.value;
      sel.innerHTML = '';
      sel.disabled = false;
      var accounts = Array.isArray(st.accounts) ? st.accounts : [];
      if (st.is_admin) {
        accounts.forEach(function (a) {
          var id = a.account_id || a.id || a.username || '';
          if (!id) return;
          var name = a.user_name || a.name || a.display_name || a.username || '';
          sel.appendChild(new Option((id + (name ? '  ' + name : '')).trim(), id));
        });
        var preferred = (st.current_account_id && st.current_account_id !== '<token-admin>') ? st.current_account_id : '';
        if (old) sel.value = old;
        if (preferred && Array.prototype.some.call(sel.options, function (o) { return o.value === preferred; })) sel.value = preferred;
        if (!sel.value && sel.options.length) sel.selectedIndex = 0;
      } else {
        var me = st.current_account_id || st.account_id || '';
        sel.appendChild(new Option(me || '目前帳號', me));
        sel.disabled = true;
      }
      if (onReady) onReady();
    } catch (e) {
      sel.innerHTML = '';
      sel.appendChild(new Option('載入失敗', ''));
      sel.disabled = true;
    }
  }

  // ── 0. 通知管道綁定（BINDING_SELF_SERVICE_V1）──────────────────────────────
  function bindingAccountRow(accountId) {
    var st = lastStatus;
    var accounts = st && Array.isArray(st.accounts) ? st.accounts : [];
    return accounts.find(function (a) { return (a.account_id || a.id) === accountId; }) || null;
  }
  async function loadBinding() {
    var sel = q('bindingAccount');
    var account = sel.value;
    // /admin/api/status 已含 line_user_id / discord_user_id，不需要額外 API；
    // 重新整理時清掉快取讓 status 重抓。
    var row = bindingAccountRow(account);
    q('bindingDiscord').value = row ? (row.discord_user_id || '') : '';
    q('bindingLine').value = row ? (row.line_user_id || '') : '';
    var d = row && row.discord_user_id ? '已綁定 Discord' : '未綁定 Discord';
    var l = row && row.line_user_id ? '已綁定 LINE' : '未綁定 LINE';
    q('bindingInfo').textContent = row ? (d + '｜' + l) : '找不到帳號資料';
    setMsg('bindingMsg', '');
  }
  async function saveBinding() {
    var btn = q('bindingSave');
    var account = q('bindingAccount').value;
    var discord = q('bindingDiscord').value.trim();
    var line = q('bindingLine').value.trim();
    if (discord && !/^\d{5,32}$/.test(discord)) { setMsg('bindingMsg', 'Discord User ID 必須是純數字。', 'bad'); return; }
    if (line && !/^U[0-9a-fA-F]{32}$/.test(line)) { setMsg('bindingMsg', 'LINE User ID 應為 U 開頭共 33 碼。', 'bad'); return; }
    btn.disabled = true;
    setMsg('bindingMsg', '儲存中…');
    try {
      var res = await api('/admin/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'set_binding', account_id: account || undefined, discord_user_id: discord, line_user_id: line })
      });
      setMsg('bindingMsg', (res && res.message) || '綁定已更新', 'good');
      lastStatus = null; forceStatusRefresh = true;
      await fillAccountSelect(q('bindingAccount'), loadBinding);
    } catch (e) {
      setMsg('bindingMsg', e.message || '儲存失敗', 'bad');
    } finally {
      btn.disabled = false;
    }
  }

  // ── 1. Discord／Web Push 通知開關（CHANNEL_PREFS_V1）──────────────────
  function renderNotifyPrefs(discordPrefs, pushPrefs) {
    var list = q('notifyList');
    var pushMap = {};
    (pushPrefs || []).forEach(function (p) { pushMap[p.key] = !!p.enabled; });
    list.innerHTML = discordPrefs && discordPrefs.length
      ? discordPrefs.map(function (p) {
          var hasPush = Object.prototype.hasOwnProperty.call(pushMap, p.key);
          var chanHtml = '<label class="chan" title="Discord 通知"><input type="checkbox" data-notify-key="' + esc(p.key) + '"' + (p.enabled ? ' checked' : '') + '>DC</label>' +
            (hasPush
              ? '<label class="chan" title="手機 Web Push 通知"><input type="checkbox" data-notify-key-push="' + esc(p.key) + '"' + (pushMap[p.key] ? ' checked' : '') + '>推播</label>'
              : '<span class="chan na">僅 DC</span>');
          return '<div class="pref"><div class="pref-main"><b>' + esc(p.label) + '</b><i>' + esc(p.description || '') + '</i></div><div class="pref-chans">' + chanHtml + '</div></div>';
        }).join('')
      : '<div class="small">沒有通知項目。</div>';
  }
  async function loadNotifyPrefs() {
    var sel = q('notifyAccount');
    var account = sel && sel.value ? sel.value : '';
    try {
      var body = await api('/admin/api/notifications/preferences' + (account ? '?account_id=' + encodeURIComponent(account) : ''));
      q('notifyInfo').textContent = '目前設定帳號：' + (body.account_id || account || '-');
      var channels = body.channels || {};
      var discordPrefs = (channels.discord && channels.discord.preferences) || body.preferences || [];
      var pushPrefs = (channels.push && channels.push.preferences) || [];
      renderNotifyPrefs(discordPrefs, pushPrefs);
      setMsg('notifyMsg', '');
    } catch (e) {
      q('notifyList').innerHTML = '<div class="small c-bad">讀取失敗：' + esc(e.message || e) + '</div>';
    }
  }
  async function saveNotifyPrefs() {
    var sel = q('notifyAccount');
    var account = sel && sel.value ? sel.value : '';
    var discordPrefs = Array.prototype.slice.call(root.querySelectorAll('[data-notify-key]')).map(function (cb) {
      return { key: cb.dataset.notifyKey, enabled: cb.checked };
    });
    var pushPrefs = Array.prototype.slice.call(root.querySelectorAll('[data-notify-key-push]')).map(function (cb) {
      return { key: cb.dataset.notifyKeyPush, enabled: cb.checked };
    });
    try {
      await api('/admin/api/notifications/preferences', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_id: account || undefined, channel: 'discord', preferences: discordPrefs })
      });
      await api('/admin/api/notifications/preferences', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_id: account || undefined, channel: 'push', preferences: pushPrefs })
      });
      setMsg('notifyMsg', 'Discord 與 Web Push 通知設定已儲存', 'ok');
    } catch (e) {
      setMsg('notifyMsg', e.message || '儲存通知設定失敗', 'bad');
    }
  }
  function setAllNotify(v) {
    root.querySelectorAll('[data-notify-key]').forEach(function (cb) { cb.checked = v; });
    root.querySelectorAll('[data-notify-key-push]').forEach(function (cb) { cb.checked = v; });
  }

  // ── 1b. 晨間摘要每帳號開關（DIGEST_PER_ACCOUNT_V1）─────────────────────
  async function loadDigestPref() {
    var sel = q('digestPrefAccount');
    var account = sel && sel.value ? sel.value : '';
    try {
      var body = await api('/admin/api/digest/preference' + (account ? '?account_id=' + encodeURIComponent(account) : ''));
      q('digestPrefEnabled').checked = body.enabled !== false;
      var info = '目前設定帳號：' + (body.account_id || account || '-');
      if (body.global_enabled === false) info += '（管理員已全域關閉晨間摘要）';
      else if (body.time) info += '，每天 ' + body.time + ' 發送';
      q('digestPrefInfo').textContent = info;
      setMsg('digestPrefMsg', '');
    } catch (e) {
      q('digestPrefInfo').textContent = '讀取失敗：' + (e.message || e);
    }
  }
  async function saveDigestPref() {
    var sel = q('digestPrefAccount');
    var account = sel && sel.value ? sel.value : '';
    try {
      await api('/admin/api/digest/preference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_id: account || undefined, enabled: !!q('digestPrefEnabled').checked })
      });
      setMsg('digestPrefMsg', '晨間摘要設定已儲存', 'ok');
    } catch (e) {
      setMsg('digestPrefMsg', e.message || '儲存晨間摘要設定失敗', 'bad');
    }
  }

  // ── 2. 上課前 Discord 提醒 ───────────────────────────────────────────────
  async function loadClassReminderPrefs() {
    var sel = q('classReminderAccount');
    var account = sel && sel.value ? sel.value : '';
    try {
      var body = await api('/admin/api/class_reminder' + (account ? '?account_id=' + encodeURIComponent(account) : ''));
      q('classReminderEnabled').checked = !!body.discord_enabled;
      if (q('classReminderPush')) q('classReminderPush').checked = body.push_enabled !== false;
      q('classReminderMinutes').value = Number(body.minutes_before == null ? 10 : body.minutes_before);
      q('classReminderInfo').textContent = '目前設定帳號：' + (body.account_id || account || '-');
      setMsg('classReminderMsg', '');
    } catch (e) {
      q('classReminderInfo').textContent = '讀取失敗：' + (e.message || e);
    }
  }
  async function saveClassReminder() {
    var sel = q('classReminderAccount');
    var account = sel && sel.value ? sel.value : '';
    var minutes = parseInt(q('classReminderMinutes').value || '10', 10);
    if (!Number.isFinite(minutes)) minutes = 10;
    minutes = Math.max(0, Math.min(180, minutes));
    try {
      await api('/admin/api/class_reminder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_id: account || undefined, discord_enabled: !!q('classReminderEnabled').checked, push_enabled: !!(q('classReminderPush') && q('classReminderPush').checked), minutes_before: minutes })
      });
      q('classReminderMinutes').value = minutes;
      setMsg('classReminderMsg', '上課前提醒設定（Discord／Web Push）已儲存', 'ok');
    } catch (e) {
      setMsg('classReminderMsg', e.message || '儲存上課提醒設定失敗', 'bad');
    }
  }

  // ── 3. 作業截止提醒階梯（HOMEWORK_LADDER_V1）─────────────────────────────
  function renderHwLadderRow(value) {
    var box = q('hwLadderRows');
    if (!box) return;
    var row = document.createElement('div');
    row.className = 'row2';
    row.innerHTML = '<input type="number" min="1" max="168" step="1" data-hw-stage value="' + esc(value) + '">' +
      '<button type="button" class="sec" data-hw-remove>移除</button>';
    row.querySelector('[data-hw-remove]').addEventListener('click', function () { row.remove(); });
    box.appendChild(row);
  }
  function renderHwLadder(stages) {
    var box = q('hwLadderRows');
    if (!box) return;
    box.innerHTML = '';
    (stages || []).forEach(function (h) { renderHwLadderRow(h); });
  }
  async function loadHwLadder() {
    var sel = q('hwLadderAccount');
    var account = sel && sel.value ? sel.value : '';
    try {
      var body = await api('/admin/api/homework/ladder' + (account ? '?account_id=' + encodeURIComponent(account) : ''));
      renderHwLadder(body.stages || []);
      q('hwLadderInfo').textContent = '目前設定帳號：' + (body.account_id || account || '-') +
        (body.use_default ? '（使用預設）' : '（自訂）');
      setMsg('hwLadderMsg', '');
    } catch (e) {
      q('hwLadderInfo').textContent = '讀取失敗：' + (e.message || e);
    }
  }
  function collectHwLadder() {
    var values = [];
    var bad = null;
    Array.prototype.slice.call(root.querySelectorAll('[data-hw-stage]')).forEach(function (input) {
      var raw = (input.value || '').trim();
      if (!raw) return;
      var n = parseInt(raw, 10);
      if (!Number.isFinite(n) || n < 1 || n > 168) { bad = raw; return; }
      if (values.indexOf(n) === -1) values.push(n);
    });
    return bad === null ? { stages: values } : { error: bad };
  }
  async function saveHwLadder() {
    var sel = q('hwLadderAccount');
    var account = sel && sel.value ? sel.value : '';
    var collected = collectHwLadder();
    if (collected.error != null) {
      setMsg('hwLadderMsg', '階段值無效：' + collected.error + '（需 1～168 的整數）', 'bad');
      return;
    }
    if (collected.stages.length > 8) {
      setMsg('hwLadderMsg', '最多 8 個階段', 'bad');
      return;
    }
    try {
      var body = await api('/admin/api/homework/ladder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_id: account || undefined, stages: collected.stages })
      });
      renderHwLadder(body.stages || []);
      setMsg('hwLadderMsg', body.use_default ? '已恢復預設階梯（24/6/1）' : '作業提醒階梯已儲存', 'ok');
    } catch (e) {
      setMsg('hwLadderMsg', e.message || '儲存作業提醒階梯失敗', 'bad');
    }
  }

  // ── 4. 即時點名提示音（與控制台共用同一個 localStorage key） ──────────────
  var SOUND_KEY = 'tronclass_rollcall_sound_settings_v1';
  function soundGet() {
    try {
      return Object.assign({ enabled: true, volume: 0.35, pattern: 'double' }, JSON.parse(localStorage.getItem(SOUND_KEY) || '{}'));
    } catch (_) { return { enabled: true, volume: 0.35, pattern: 'double' }; }
  }
  function soundSet(next) {
    var value = Object.assign(soundGet(), next || {});
    try { localStorage.setItem(SOUND_KEY, JSON.stringify(value)); } catch (_) { }
    return value;
  }
  function soundTest() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var s = soundGet();
      var gain = ctx.createGain();
      gain.gain.value = Math.max(0.0001, Number(s.volume == null ? 0.35 : s.volume));
      gain.connect(ctx.destination);
      var notes = s.pattern === 'chime' ? [660, 880, 1100] : [880, 880];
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
    } catch (_) { }
  }
  function bindSoundControls() {
    var enabled = q('rollcallSoundEnabled'), pattern = q('rollcallSoundPattern'), volume = q('rollcallSoundVolume'), test = q('rollcallSoundTest');
    if (!enabled || !pattern || !volume || !test) return;
    var value = soundGet();
    enabled.checked = !!value.enabled;
    pattern.value = value.pattern || 'double';
    volume.value = Math.round(Number(value.volume == null ? 0.35 : value.volume) * 100);
    function save() { soundSet({ enabled: !!enabled.checked, pattern: pattern.value, volume: Number(volume.value) / 100 }); }
    enabled.addEventListener('change', save);
    pattern.addEventListener('change', save);
    volume.addEventListener('input', save);
    test.addEventListener('click', function () { save(); soundTest(); });
  }

  // ── 啟動 ─────────────────────────────────────────────────────────────────
  function boot() {
    verifySession();

    var reload = q('notifyReload');
    if (reload) reload.addEventListener('click', function () { fillAccountSelect(q('notifyAccount'), loadNotifyPrefs); });
    var save = q('notifySave');
    if (save) save.addEventListener('click', saveNotifyPrefs);
    var allOn = q('notifyAllOn');
    if (allOn) allOn.addEventListener('click', function () { setAllNotify(true); });
    var allOff = q('notifyAllOff');
    if (allOff) allOff.addEventListener('click', function () { setAllNotify(false); });
    var account = q('notifyAccount');
    if (account) account.addEventListener('change', loadNotifyPrefs);

    var crReload = q('classReminderReload');
    if (crReload) crReload.addEventListener('click', function () { fillAccountSelect(q('classReminderAccount'), loadClassReminderPrefs); });
    var crSave = q('classReminderSave');
    if (crSave) crSave.addEventListener('click', saveClassReminder);
    var crAccount = q('classReminderAccount');
    if (crAccount) crAccount.addEventListener('change', loadClassReminderPrefs);
    Array.prototype.slice.call(root.querySelectorAll('[data-class-min]')).forEach(function (btn) {
      btn.addEventListener('click', function () { q('classReminderMinutes').value = btn.getAttribute('data-class-min'); });
    });

    var dgReload = q('digestPrefReload');
    if (dgReload) dgReload.addEventListener('click', function () { fillAccountSelect(q('digestPrefAccount'), loadDigestPref); });
    var dgSave = q('digestPrefSave');
    if (dgSave) dgSave.addEventListener('click', saveDigestPref);
    var dgAccount = q('digestPrefAccount');
    if (dgAccount) dgAccount.addEventListener('change', loadDigestPref);

    var hwReload = q('hwLadderReload');
    if (hwReload) hwReload.addEventListener('click', function () { fillAccountSelect(q('hwLadderAccount'), loadHwLadder); });
    var hwSave = q('hwLadderSave');
    if (hwSave) hwSave.addEventListener('click', saveHwLadder);
    var hwAdd = q('hwLadderAdd');
    if (hwAdd) hwAdd.addEventListener('click', function () { renderHwLadderRow(''); });
    var hwAccount = q('hwLadderAccount');
    if (hwAccount) hwAccount.addEventListener('change', loadHwLadder);
    Array.prototype.slice.call(root.querySelectorAll('[data-hw-ladder]')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var raw = btn.getAttribute('data-hw-ladder') || '';
        var stages = raw ? raw.split(',').map(function (s) { return parseInt(s, 10); }).filter(function (n) { return Number.isFinite(n); }) : [];
        renderHwLadder(stages);
      });
    });

    bindSoundControls();

    if (q('bindingAccount')) {
      fillAccountSelect(q('bindingAccount'), loadBinding);
      q('bindingAccount').addEventListener('change', loadBinding);
      q('bindingSave').addEventListener('click', saveBinding);
      q('bindingReload').addEventListener('click', function () {
        lastStatus = null;
        forceStatusRefresh = true;
        fillAccountSelect(q('bindingAccount'), loadBinding);
      });
      /* 從新手導覽的「去綁定」按鈕帶 #binding 進來時，捲到綁定區並聚焦輸入框 */
      if (location.hash === '#binding') {
        setTimeout(function () {
          var sec = q('binding'); if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
          var inp = q('bindingDiscord'); if (inp && !inp.value) { try { inp.focus({ preventScroll: true }); } catch (_) {} }
        }, 350);
      }
    }
    fillAccountSelect(q('notifyAccount'), loadNotifyPrefs);
    fillAccountSelect(q('classReminderAccount'), loadClassReminderPrefs);
    fillAccountSelect(q('hwLadderAccount'), loadHwLadder);
    if (q('digestPrefAccount')) fillAccountSelect(q('digestPrefAccount'), loadDigestPref);
  }


  const exportApi = { reload: loadNotifyPrefs };
  window.TronclassNotificationsPage = exportApi;
  /* 掛載／直開時內容區都已經在 DOM 上，直接 boot。 */
  boot();


    activePage = {
      dirty() { return notifyDirtyFlag; },
      leave() {},
      dispose() {
        disposed = true;
        notifyDirtyFlag = false;
        if (window.TronclassNotificationsPage === exportApi) {
          delete window.TronclassNotificationsPage;
        }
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
