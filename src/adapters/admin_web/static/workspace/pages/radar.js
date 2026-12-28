/* ══════════════════════════════════════════════════════════════════════════
   雷達點名 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/radar.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('radar', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/radar → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'radar';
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
    const tc6Timers = [];
    const tc6SetInterval = (fn, ms) => { const id = window.setInterval(fn, ms); tc6Timers.push(id); return id; };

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
    function clearLifecycle() {
      tc6Timers.forEach((id) => window.clearInterval(id));
      tc6Timers.length = 0;
      closePendingConfirm();
    }

/* ── INLINE SCRIPT 1/2 ── */


  /* RADAR_PANEL_V1（fix70）：同一頁、兩套版面。
     電腦版（>820px）：座標用小表格列、歷史用表格、儲存鈕在卡片內。
     手機版（≤820px）：座標卡片化＋大按鈕、歷史卡片、底部固定儲存列。
     版面差異用 CSS 媒體查詢處理，行為差異（顯示筆數、底部列）用 matchMedia 判斷。 */
  var MOBILE_QUERY = '(max-width:820px)';
  var mq = window.matchMedia(MOBILE_QUERY);

  var state = {
    providers: [],
    provider: '',
    config: null,
    accounts: [],
    history: [],
    summary: null,
    coords: [],
    deviceLocation: null,
    deviceLabel: '',
    useDevice: false,
    dirty: false,
    busy: false,
    lastSavedAt: 0,
    showAllAccounts: false
  };

  function $(id){ return q(id); }
  function isMobile(){ return mq.matches; }
  /* MISSING_FIELD_GUARD_V1（Phase 4.2.1）：後端少欄位時一律顯示「—」，
     不再把 undefined／null／NaN 直接印到畫面上（純顯示層，不動業務邏輯）。 */
  function isNum(v){ return v !== null && v !== undefined && v !== '' && isFinite(Number(v)); }
  function fmtCoord(c){
    if (!c || !isNum(c[0]) || !isNum(c[1])) return '—';
    return Number(c[0]).toFixed(6) + ', ' + Number(c[1]).toFixed(6);
  }
  function fmtId(id){ return (id === null || id === undefined || id === '') ? '—' : ('#' + id); }
  function fmtTime(ts){
    if (!ts) return '—';
    var d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return '—';
    /* PHASE4.2.1：電腦版原本用 toLocaleString()，會是「12/31/2025, 11:30:00 PM」，
       在表格 118px 的時間欄放不下而折成 4 行。改為固定 24 小時制短格式（只影響顯示）。 */
    var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (isMobile()) return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
    return d.getFullYear() + '/'
      + String(d.getMonth() + 1).padStart(2, '0') + '/'
      + String(d.getDate()).padStart(2, '0') + ' ' + hm;
  }
  function say(el, text, kind){
    el.textContent = text || '';
    el.className = 'msgs ' + (kind || '');
  }
  /* 後端紀錄的字串形狀：
       成功 →「座標 (25.037300, 121.431500)」
       失敗 →「所有座標均失敗（嘗試 3 個座標，最後距離 12.34m）」
     直接解析出來，讓「成功座標／失敗距離」一眼可見。 */
  function parseCoordText(text){
    var m = /座標\s*\(\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*\)/.exec(text || '');
    return m ? [Number(m[1]), Number(m[2])] : null;
  }
  function parseDistance(text){
    var m = /距離\s*([0-9.]+)\s*m/.exec(text || '');
    return m ? Number(m[1]) : null;
  }
  function metricText(row){
    if (!row) return '—';
    if (row.success){
      var coord = parseCoordText(row.result);
      return coord ? ('座標 ' + coord[0].toFixed(6) + ', ' + coord[1].toFixed(6)) : '—';
    }
    var distance = parseDistance(row.result);
    return distance === null ? '—' : ('距離 ' + distance.toFixed(2) + ' 公尺');
  }
  function metricLabel(row){
    if (!row) return '';
    return row.success ? '成功座標' : '最後失敗距離';
  }

  function numOr(value, fallback){
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }

  /* ── 版面差異：手機顯示 8 筆、電腦顯示 20 筆 ─────────────────────────── */
  function historyLimit(){ return isMobile() ? 8 : 20; }
  // 手機版預設只列 6 個帳號（避免一直捲），需要時按「顯示全部」展開；
  // 電腦版一律列全部（需求是「每帳號最後一次結果」）。
  function accountHistoryLimit(){
    if (!isMobile()) return state.accounts.length;
    return state.showAllAccounts ? state.accounts.length : 6;
  }

  /* ── 座標清單 ─────────────────────────────────────────────────────── */
  function renderCoords(){
    var box = $('coordsBox');
    box.textContent = '';
    var head = document.createElement('div');
    head.className = 'coord-head';
    ['#', '緯度 latitude', '經度 longitude', '操作'].forEach(function(text){
      var cell = document.createElement('div');
      cell.textContent = text;
      head.appendChild(cell);
    });
    box.appendChild(head);

    if (!state.coords.length && !state.deviceLocation){
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '目前沒有座標。按「＋ 新增座標」加入教室座標，或按下面「我的位置」帶入。';
      box.appendChild(empty);
      return;
    }

    state.coords.forEach(function(coord, index){
      box.appendChild(coordRow(coord, index));
    });

    if (state.deviceLocation){
      box.appendChild(deviceRow());
    }
  }

  function coordRow(coord, index){
    var row = document.createElement('div');
    row.className = 'coord';

    var idx = document.createElement('div');
    idx.className = 'idx';
    idx.textContent = String(index + 1);
    row.appendChild(idx);

    row.appendChild(coordCell('lat', '緯度', coord, 0));
    row.appendChild(coordCell('lon', '經度', coord, 1));

    var ops = document.createElement('div');
    ops.className = 'ops';
    ops.appendChild(opButton('↑', '上移', index === 0, function(){ moveCoord(index, -1); }));
    ops.appendChild(opButton('↓', '下移', index === state.coords.length - 1, function(){ moveCoord(index, 1); }));
    ops.appendChild(opButton('刪除', '刪除這一組', false, function(){ removeCoord(index); }));
    row.appendChild(ops);
    return row;
  }

  function coordCell(kind, label, coord, position){
    var cell = document.createElement('div');
    cell.className = 'cell ' + kind;
    var key = document.createElement('span');
    key.className = 'key';
    key.textContent = label;
    var input = document.createElement('input');
    input.type = 'number';
    input.step = '0.000001';
    input.inputMode = 'decimal';
    input.value = String(coord[position]);
    input.setAttribute('aria-label', label + '（第 ' + (state.coords.indexOf(coord) + 1) + ' 組）');
    input.addEventListener('input', function(){
      var next = numOr(input.value, null);
      if (next === null) return;
      coord[position] = next;
      markDirty();
    });
    cell.appendChild(key);
    cell.appendChild(input);
    return cell;
  }

  function deviceRow(){
    var row = document.createElement('div');
    row.className = 'coord device';

    var idx = document.createElement('div');
    idx.className = 'idx';
    idx.textContent = '📍';
    row.appendChild(idx);

    var lat = document.createElement('div');
    lat.className = 'cell lat';
    var latKey = document.createElement('span');
    latKey.className = 'key';
    latKey.textContent = '緯度（我的位置）';
    var latValue = document.createElement('b');
    latValue.textContent = Number(state.deviceLocation[0]).toFixed(6);
    lat.appendChild(latKey); lat.appendChild(latValue);
    row.appendChild(lat);

    var lon = document.createElement('div');
    lon.className = 'cell lon';
    var lonKey = document.createElement('span');
    lonKey.className = 'key';
    lonKey.textContent = '經度（我的位置）';
    var lonValue = document.createElement('b');
    lonValue.textContent = Number(state.deviceLocation[1]).toFixed(6);
    lon.appendChild(lonKey); lon.appendChild(lonValue);
    row.appendChild(lon);

    var ops = document.createElement('div');
    ops.className = 'ops';
    var tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = state.useDevice ? '列入考量' : '未列入';
    ops.appendChild(tag);
    ops.appendChild(opButton('改為預設', '把這一組變成一般的座標', false, function(){
      state.coords.push([state.deviceLocation[0], state.deviceLocation[1]]);
      state.deviceLocation = null;
      state.useDevice = false;
      $('useDeviceChk').checked = false;
      markDirty();
      renderCoords();
    }));
    row.appendChild(ops);
    return row;
  }

  function opButton(text, title, disabled, handler){
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = text;
    button.title = title;
    button.disabled = !!disabled;
    button.addEventListener('click', handler);
    return button;
  }

  function moveCoord(index, delta){
    var target = index + delta;
    if (target < 0 || target >= state.coords.length) return;
    var tmp = state.coords[index];
    state.coords[index] = state.coords[target];
    state.coords[target] = tmp;
    markDirty();
    renderCoords();
  }
  function removeCoord(index){
    state.coords.splice(index, 1);
    markDirty();
    renderCoords();
  }

  /* ── 狀態／歷史 ───────────────────────────────────────────────────── */
  function renderStats(){
    var summary = state.summary || { total: 0, success: 0, failed: 0, days: 90 };
    var grid = $('statGrid');
    grid.textContent = '';
    var cards = [
      ['雷達送出次數', numOr(summary.total, 0)],
      ['成功', numOr(summary.success, 0)],
      ['未成功', numOr(summary.failed, 0)],
      ['最近成功', fmtTime(summary.last_success_at)]
    ];
    cards.forEach(function(pair){
      var box = document.createElement('div');
      box.className = 'stat';
      var k = document.createElement('div');
      k.className = 'k';
      k.textContent = pair[0];
      var v = document.createElement('div');
      v.className = 'v';
      v.textContent = String(pair[1]);
      box.appendChild(k); box.appendChild(v);
      grid.appendChild(box);
    });
    var hint = '近 ' + (summary.days || 90) + ' 天的雷達送出結果（來源：點名紀錄資料庫）。';
    if (summary.scanned_since){
      hint += ' 掃描範圍自 ' + fmtTime(summary.scanned_since) + '（最近 ' + summary.scanned + ' 筆點名紀錄）。';
    }
    $('statusHint').textContent = hint;
  }

  function renderAccounts(){
    var box = $('accountStatus');
    box.textContent = '';
    if (!state.accounts.length){
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '這所學校目前沒有帳號。';
      box.appendChild(empty);
      return;
    }
    var shown = state.accounts.slice(0, accountHistoryLimit());
    shown.forEach(function(entry){
      var item = document.createElement('div');
      item.className = 'item';
      var top = document.createElement('div');
      top.className = 'top';
      var name = document.createElement('b');
      name.textContent = (entry.last && entry.last.user_name)
        ? entry.last.user_name
        : (entry.account_id || '—');
      top.appendChild(name);
      var badge = document.createElement('span');
      if (!entry.last){
        badge.className = 'badge';
        badge.textContent = '尚無雷達紀錄';
      } else {
        badge.className = 'badge ' + (entry.last.success ? 'ok' : 'bad');
        badge.textContent = entry.last.success ? '成功' : '未成功';
      }
      top.appendChild(badge);
      item.appendChild(top);

      var meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = entry.last
        ? [entry.account_id || '—', entry.last.course_name || '—', fmtTime(entry.last.timestamp)].join('｜')
        : (entry.account_id || '—');
      item.appendChild(meta);

      if (entry.last){
        var metric = document.createElement('div');
        metric.className = 'meta';
        var metricKey = document.createElement('b');
        metricKey.textContent = metricLabel(entry.last) + '：';
        metric.appendChild(metricKey);
        metric.appendChild(document.createTextNode(metricText(entry.last)));
        item.appendChild(metric);

        if (entry.last.result){
          var result = document.createElement('div');
          result.className = 'meta';
          result.textContent = entry.last.result;
          item.appendChild(result);
        }
      }
      box.appendChild(item);
    });
    if (state.accounts.length > shown.length){
      var more = document.createElement('div');
      more.className = 'row';
      more.style.marginTop = '4px';
      var expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'secondary';
      expand.textContent = '顯示全部 ' + state.accounts.length + ' 個帳號';
      expand.addEventListener('click', function(){
        state.showAllAccounts = true;
        renderAccounts();
      });
      more.appendChild(expand);
      box.appendChild(more);
    }
  }

  function renderHistory(){
    var box = $('historyBox');
    box.textContent = '';
    var rows = state.history.slice(0, historyLimit());
    if (!rows.length){
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '目前沒有雷達送出紀錄。';
      box.appendChild(empty);
      return;
    }
    $('historyHint').textContent = isMobile()
      ? '最近 ' + rows.length + ' 筆（手機版；電腦版顯示 20 筆）。'
      : '最近的雷達簽到送出（成功／未成功與失敗訊息）。';

    if (isMobile()){
      rows.forEach(function(row){ box.appendChild(historyCard(row)); });
    } else {
      var wrap = document.createElement('div');
      wrap.className = 'tbl-wrap';
      wrap.style.overflowX = 'auto';
      var table = document.createElement('table');
      var thead = document.createElement('thead');
      var headRow = document.createElement('tr');
      ['時間', '課程', '送出者', '結果', '座標／距離', '訊息'].forEach(function(text){
        var th = document.createElement('th');
        th.textContent = text;
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);
      var tbody = document.createElement('tbody');
      rows.forEach(function(row){
        var tr = document.createElement('tr');
        [fmtTime(row.timestamp), row.course_name || '—',
         row.user_name || row.account_id || '—', row.success ? '成功' : '未成功',
         metricText(row), row.result || '']
          .forEach(function(value, index){
            var td = document.createElement('td');
            if (index === 0) td.className = 'num';
            td.textContent = value;
            tr.appendChild(td);
          });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      box.appendChild(wrap);
    }
  }

  function historyCard(row){
    var item = document.createElement('div');
    item.className = 'item';
    var top = document.createElement('div');
    top.className = 'top';
    var course = document.createElement('b');
    course.textContent = row.course_name || '—';
    top.appendChild(course);
    var badge = document.createElement('span');
    badge.className = 'badge ' + (row.success ? 'ok' : 'bad');
    badge.textContent = row.success ? '成功' : '未成功';
    top.appendChild(badge);
    item.appendChild(top);
    var meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = [row.user_name || row.account_id || '—', fmtTime(row.timestamp), fmtId(row.rollcall_id)].join('｜');
    item.appendChild(meta);
    if (!row.success || parseCoordText(row.result)){
      var metric = document.createElement('div');
      metric.className = 'meta';
      var metricKey = document.createElement('b');
      metricKey.textContent = metricLabel(row) + '：';
      metric.appendChild(metricKey);
      metric.appendChild(document.createTextNode(metricText(row)));
      item.appendChild(metric);
    }
    if (row.result){
      var result = document.createElement('div');
      result.className = 'meta';
      result.textContent = row.result;
      item.appendChild(result);
    }
    return item;
  }

  /* ── 未儲存提示（手機版底部列）───────────────────────────────────── */
  function markDirty(){
    state.dirty = true;
    updateSaveBar();
    $('savedHint').textContent = isMobile() ? '' : '有未儲存的變更';
  }
  function clearDirty(){
    state.dirty = false;
    updateSaveBar();
    $('savedHint').textContent = state.lastSavedAt ? ('已於 ' + fmtTime(state.lastSavedAt) + ' 儲存') : '';
  }
  function updateSaveBar(){
    $('saveBarState').textContent = state.dirty ? '有未儲存的變更' : '尚無未儲存的變更';
    // SAVEBAR_HIDE_WHEN_CLEAN_V1：沒有變更就不佔版面（手機版底部列）。
    $('saveBarMobile').classList.toggle('is-clean', !state.dirty);
    $('saveBarSave').disabled = state.busy;
    $('saveBarReset').disabled = state.busy;
  }

  /* ── 載入 ────────────────────────────────────────────────────────── */
  function api(path, options){
    var opts = options || {};
    opts.credentials = 'same-origin';
    opts.headers = opts.headers || {};
    opts.headers['Accept'] = 'application/json';
    return fetch(path, opts).then(function(response){
      return response.json().catch(function(){ return {}; }).then(function(body){
        if (!response.ok){
          var message = (body && (body.error || body.message)) || ('HTTP ' + response.status);
          throw new Error(message);
        }
        return body;
      });
    });
  }

  function tokenQuery(){
    var token = '';
    try { token = new URLSearchParams(location.search).get('token') || ''; } catch (e) { token = ''; }
    return token ? ('token=' + encodeURIComponent(token)) : '';
  }

  function fillProviders(){
    var select = $('providerSelect');
    select.textContent = '';
    state.providers.forEach(function(name){
      var option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      if (name === state.provider) option.selected = true;
      select.appendChild(option);
    });
    select.disabled = state.providers.length <= 1;
  }

  function load(provider){
    say($('pageMsg'), '讀取中…', '');
    $('mainGrid').setAttribute('aria-busy','true');
    var query = tokenQuery();
    if (provider) query += (query ? '&' : '') + 'provider=' + encodeURIComponent(provider);
    return api('/admin/api/radar' + (query ? ('?' + query) : '')).then(function(body){
      state.providers = body.providers || [];
      state.provider = body.provider || '';
      state.config = body.config || null;
      state.accounts = body.accounts || [];
      state.history = body.history || [];
      state.summary = body.summary || null;

      if (state.config){
        state.coords = (state.config.coords || []).map(function(c){ return [Number(c[0]), Number(c[1])]; });
        state.deviceLocation = state.config.device_location
          ? [Number(state.config.device_location[0]), Number(state.config.device_location[1])] : null;
        state.deviceLabel = state.config.device_label || '';
        state.useDevice = !!state.config.use_device_location;
        $('accuracyInput').value = state.config.accuracy;
        $('altitudeInput').value = state.config.altitude;
        $('useDeviceChk').checked = state.useDevice;
        $('maxCoords').textContent = state.config.max_coords || 20;
        var source = state.config.source === 'panel';
        var badge = $('sourceBadge');
        if (badge) {
          badge.className = 'badge ' + (source ? 'panel' : 'config');
          badge.textContent = source
            ? ('設定來源：面板（' + (state.config.effective_coords || []).length + ' 組座標生效）')
            : '設定來源：設定檔 config.toml';
        }
        state.lastSavedAt = state.config.updated_at || 0;
        renderDeviceState();
      } else {
        state.coords = [];
        state.deviceLocation = null;
        if ($('sourceBadge')) $('sourceBadge').textContent = '沒有可用的學校';
      }

      fillProviders();
      renderCoords();
      renderStats();
      renderAccounts();
      renderHistory();
      clearDirty();
      say($('pageMsg'), '', '');
    }).catch(function(error){
      say($('pageMsg'), '讀取失敗：' + error.message, 'bad');
    }).finally(function(){ $('mainGrid').removeAttribute('aria-busy'); });
  }

  function renderDeviceState(){
    var el = $('locState');
    if (state.deviceLocation){
      say(el, '已取得位置：' + fmtCoord(state.deviceLocation) + '（' + (state.deviceLabel || '此裝置') + '）'
        + (state.useDevice ? '；已列入雷達考量範圍。' : '；目前未列入。'), state.useDevice ? 'ok' : 'warn');
    } else {
      say(el, '尚未取得位置。', '');
    }
  }

  /* ── 儲存 ────────────────────────────────────────────────────────── */
  function save(){
    if (state.busy || !state.provider) return;
    state.busy = true;
    updateSaveBar();
    var payload = {
      provider: state.provider,
      coords: state.coords,
      accuracy: numOr($('accuracyInput').value, 35),
      altitude: numOr($('altitudeInput').value, 0),
      use_device_location: $('useDeviceChk').checked,
      device_location: state.deviceLocation,
      device_label: state.deviceLabel || ''
    };
    say($('pageMsg'), '儲存中…', '');
    var query = tokenQuery();
    api('/admin/api/radar' + (query ? ('?' + query) : ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function(body){
      state.busy = false;
      applySaved(body);
      say($('pageMsg'), '已儲存：' + (body.effective_coords || []).length + ' 組座標生效（立即套用到下一次點名）。', 'ok');
      return load(state.provider);
    }).catch(function(error){
      state.busy = false;
      updateSaveBar();
      say($('pageMsg'), '儲存失敗：' + error.message, 'bad');
    });
  }

  function applySaved(body){
    state.coords = (body.coords || []).map(function(c){ return [Number(c[0]), Number(c[1])]; });
    state.useDevice = !!body.use_device_location;
    state.deviceLocation = body.device_location
      ? [Number(body.device_location[0]), Number(body.device_location[1])] : null;
    $('useDeviceChk').checked = state.useDevice;
    state.lastSavedAt = Math.floor(Date.now() / 1000);
  }

  async function resetToConfig(){
    if (state.busy || !state.provider) return;
    if (await askOwnConfirm('要把這個 provider 的雷達設定清除、回到 config.toml 的預設值嗎？')) { /* 繼續 */ } else { return; }
    state.busy = true;
    updateSaveBar();
    var query = tokenQuery();
    api('/admin/api/radar' + (query ? ('?' + query) : ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: state.provider, reset: true })
    }).then(function(){
      state.busy = false;
      say($('pageMsg'), '已回到設定檔預設值。', 'ok');
      return load(state.provider);
    }).catch(function(error){
      state.busy = false;
      updateSaveBar();
      say($('pageMsg'), '操作失敗：' + error.message, 'bad');
    });
  }

  /* ── 位置 ────────────────────────────────────────────────────────── */
  function locate(){
    var el = $('locState');
    if (!navigator.geolocation){
      say(el, '這個瀏覽器不支援定位（需要 HTTPS 環境）。', 'bad');
      return;
    }
    say(el, '正在取得位置…（瀏覽器可能會詢問權限）', '');
    navigator.geolocation.getCurrentPosition(function(position){
      var lat = Number(position.coords.latitude);
      var lon = Number(position.coords.longitude);
      var accuracy = Math.round(Number(position.coords.accuracy) || 0);
      state.deviceLocation = [lat, lon];
      state.deviceLabel = '此裝置（±' + accuracy + ' 公尺）';
      state.useDevice = true;
      $('useDeviceChk').checked = true;
      markDirty();
      renderCoords();
      renderDeviceState();
      say(el, '已取得位置：' + fmtCoord(state.deviceLocation) + '（±' + accuracy + ' 公尺）。'
        + '按下方「儲存」後才會列入雷達考量範圍。', 'warn');
    }, function(error){
      var message = '取得位置失敗';
      if (error && error.code === 1) message = '你拒絕了定位權限（可在瀏覽器設定重新允許）';
      else if (error && error.code === 2) message = '目前拿不到位置（訊號或系統定位服務）';
      else if (error && error.code === 3) message = '取得位置逾時';
      say(el, message + '。', 'bad');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  /* ── 事件綁定 ────────────────────────────────────────────────────── */
  $('saveBtn').addEventListener('click', save);
  $('saveBarSave').addEventListener('click', save);
  $('resetBtn').addEventListener('click', resetToConfig);
  $('saveBarReset').addEventListener('click', resetToConfig);
  $('reloadBtn').addEventListener('click', function(){ load(state.provider); });
  $('dashBtn').addEventListener('click', function(){ location.href = '/admin#overview'; });
  $('addCoordBtn').addEventListener('click', function(){
    if (state.coords.length >= (state.config && state.config.max_coords ? state.config.max_coords : 20)){
      say($('pageMsg'), '座標最多 ' + (state.config.max_coords || 20) + ' 組。', 'warn');
      return;
    }
    var last = state.coords[state.coords.length - 1];
    state.coords.push(last ? [last[0], last[1]] : [0, 0]);
    markDirty();
    renderCoords();
  });
  $('locateBtn').addEventListener('click', locate);
  $('clearLocBtn').addEventListener('click', function(){
    state.deviceLocation = null;
    state.useDevice = false;
    $('useDeviceChk').checked = false;
    markDirty();
    renderCoords();
    renderDeviceState();
  });
  /* SAVEBAR_NUMBER_INPUT_DIRTY_V1：精確度、海拔是手動輸入，改了數字也要算「未儲存的變更」。 */
  $('accuracyInput').addEventListener('input', markDirty);
  $('altitudeInput').addEventListener('input', markDirty);
  $('useDeviceChk').addEventListener('change', function(){
    state.useDevice = $('useDeviceChk').checked;
    markDirty();
    renderCoords();
    renderDeviceState();
  });
  $('providerSelect').addEventListener('change', function(){
    load($('providerSelect').value);
  });

  // 版面切換：手機／電腦顯示的筆數不同，切換時重畫（不重新抓資料）。
  var onLayoutChange = function(){
    renderCoords();
    renderAccounts();
    renderHistory();
    updateSaveBar();
  };
  if (mq.addEventListener) mq.addEventListener('change', onLayoutChange);
  else if (mq.addListener) mq.addListener(onLayoutChange);

  // 有未儲存的變更時，關閉頁面先提醒（避免手機上按返回就丟掉）。
  window.addEventListener('beforeunload', function(event){
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  updateSaveBar();
  load('');
  // 手機版每 60 秒自動更新狀態（電腦版不自動刷新，避免編輯中被蓋掉）。
  tc6SetInterval(function(){
    if (isMobile() && !state.dirty && !state.busy) load(state.provider);
  }, 60000);

/* ── INLINE SCRIPT 2/2 ── */

if(navigator.permissions){
 navigator.permissions.query({name:'geolocation'}).then(permission=>{
   const update=()=>q('permissionState').textContent=
    ({granted:'已允許此網站取得位置',denied:'定位權限已封鎖，請在瀏覽器的網站設定中開啟。',prompt:'取得位置時，瀏覽器會詢問是否允許定位。'})[permission.state];
   update();
   permission.addEventListener('change',update);
 }).catch(()=>{});
}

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
