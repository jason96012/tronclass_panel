/* ══════════════════════════════════════════════════════════════════════════
   系統健康 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/health.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('health', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/health → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'health';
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
    /* HEALTH_REDIRECT_V1：standalone 保留原本的未登入轉址；在 shell 內不自行
       整頁 replace（會把宿主連外框一起換掉），401／403／Session 過期交給共用認證流程。
       維護分頁的導引由內容區的 #go 連結負責（目標與原本相同）。 */
    const tc6InShell = () => !!(window.TronclassWorkspace && document.querySelector('[data-tc6-outlet]'));
    const tc6NoRedirect = (url) => { if (!tc6InShell()) location.replace(url); };
    /* TIMER_OWNERSHIP_V1：日誌與健康頁都有 setInterval 輪詢。掛進 shell 之後，
       離開頁面必須停掉，否則會在背景持續打 API（跨頁污染＋無謂後端負載）。
       這裡把 setInterval 包一層記在清單裡，clearLifecycle 時一次收乾淨。 */
    const tc6Timers = [];
    const tc6SetInterval = (fn, ms) => { const id = window.setInterval(fn, ms); tc6Timers.push(id); return id; };
    let disposed = false;
    function clearLifecycle() {
      tc6Timers.forEach((id) => window.clearInterval(id));
      tc6Timers.length = 0;
    }

/* ── INLINE SCRIPT 1/10 ── */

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


/* ── INLINE SCRIPT 2/10 ── */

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
        /* LOGOUT_SERVER_SIDE_V1：?logout=1 已無意義，只清遺留旗標。 */
        localStorage.removeItem(LS_SESSION);
        localStorage.removeItem(LS_LOGOUT);
      } else if (token) {
        /* SECURITY_F03_PURGE_V1（Phase 5.2 F-52-02）：token 只存在 HttpOnly cookie；
           舊版在此把網址上的 token 寫進 localStorage，等於繞過 HttpOnly。改為清除。 */
        localStorage.removeItem(LS_SESSION);
        localStorage.removeItem(LS_LOGOUT);
      }
      if (u.searchParams.has('token')) { u.searchParams.delete('token'); changed = true; }
      if (changed) history.replaceState(null, document.title, u.pathname + (u.search ? u.search : '') + u.hash);
    } catch(_) {}
  }
  sanitizeCurrentUrl();
  window.tronAdminToken = function(){ try { return (localStorage.getItem(LS_SESSION) || '').trim(); } catch(_) { return ''; } };
})();


/* ── INLINE SCRIPT 3/10 ── */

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
      tc6NoRedirect('/admin?next=' + next);
    }).catch(function(){
      var next = encodeURIComponent(location.pathname + location.search + location.hash);
      tc6NoRedirect('/admin?next=' + next);
    });
    }
  } catch(_) {
    tc6NoRedirect('/admin');
  }
})();


/* ── INLINE SCRIPT 4/10 ── */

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
/* 閃爍防護 failsafe：最多 3 秒後強制顯示 */
setTimeout(function(){document.documentElement.style.visibility='visible'},3000);
})();


/* ── INLINE SCRIPT 5/10 ── */

(function(){
  var t = '';
  t = ''; // F-03: token removed
  var u = new URL('/admin', location.origin);
  // F-03: token removed, auth via HttpOnly cookie
  u.hash = 'maintenance';
  q('go').href = u.pathname + u.search + u.hash;
  setTimeout(function(){ tc6NoRedirect(u.pathname + u.search + u.hash); }, 250);
})();


/* ── INLINE SCRIPT 6/10 ── */

(function(){
  'use strict';
  if (window.GLOBAL_ROLLCALL_ALERT_AUTO_UPDATE_V2) return;
  window.GLOBAL_ROLLCALL_ALERT_AUTO_UPDATE_V2 = true;
  if (!location.pathname.startsWith('/admin')) return;

  var LS_SESSION = 'tronclass_admin_session';
  var SEEN_KEY = 'tronclass_rollcall_alert_seen_v2';
  var DISMISS_KEY = 'tronclass_rollcall_alert_dismissed_v2';
  var currentItems = [];
  var activeItem = null;
  var pollTimer = null;

  function token(){ return ''; }
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(ch){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]; }); }
  /* URL_SAFETY_SHARED_V1：委派給共用模組 url-safety.js（跟 dashboard.html／
     dashboard-live-alerts.js／rollcall-pending-fab.js 原本各自維護一份一樣的邏輯
     收成正本，見該檔頭註解）。 */
  function safeHttpUrl(v){ return window.TronclassUrlSafety ? window.TronclassUrlSafety.safeHttpUrl(v) : ''; }
  function readJson(key){ try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch(_) { return {}; } }
  function writeJson(key, obj){ try { localStorage.setItem(key, JSON.stringify(obj)); } catch(_) {} }
  function fmtTime(ts){ if(!ts) return '尚未'; try { return new Date(Number(ts)*1000).toLocaleString(); } catch(_) { return String(ts); } }
  /* ROLLCALL_DETECT_SHARED_V1：recent()/doneFor() 原本在這裡各自維護一份，跟 dashboard.html、
     rollcall-pending-fab.js 的版本已經悄悄分岔（key 公式三邊不一樣），收進共用模組
     rollcall-detect.js（inject_theme 保證排在本頁 inline script 之前載入）。 */
  function withToken(path){return path}
  async function statusApi(){ var t=token(); if(!t)throw new Error('no token'); var ctrl=new AbortController(); var to=setTimeout(function(){ctrl.abort();},9000); try{var res=await fetch('/admin/api/status',{credentials:'same-origin',cache:'no-store',signal:ctrl.signal});var body=await res.json().catch(function(){return{}});if(!res.ok)throw new Error(body.error||('HTTP '+res.status));return body;}finally{clearTimeout(to);} }
  function collectDetected(data){ return window.TronclassRollcallDetect ? window.TronclassRollcallDetect.detect((data&&data.accounts)||[], {windowSecs:1800}) : []; }
  function ensureUi(){ if(!q('rollcallAlertV2')){ var div=document.createElement('div'); div.id='rollcallAlertV2'; div.className='rollcall-alert-v2-backdrop'; div.innerHTML='<div class="rollcall-alert-v2-card" role="dialog" aria-modal="true"><div class="rollcall-alert-v2-head"><div><div class="rollcall-alert-v2-title">🔔 偵測到點名</div><div class="rollcall-alert-v2-sub">目前頁面已自動更新點名狀態。</div></div><button id="rollcallAlertV2Close" class="rollcall-alert-v2-close" type="button">×</button></div><div id="rollcallAlertV2Body" class="rollcall-alert-v2-body"></div></div>'; ownLayer.appendChild(div); q('rollcallAlertV2Close').onclick=function(){hideModal(true);}; div.addEventListener('click',function(ev){if(ev.target===div)hideModal(true);}); } if(!q('rollcallAlertV2Fab')){ var fab=document.createElement('button'); fab.id='rollcallAlertV2Fab'; fab.className='rollcall-alert-v2-fab'; fab.type='button'; fab.innerHTML='🔔 點名 <span id="rollcallAlertV2FabBadge" class="rollcall-alert-v2-badge">0</span>'; fab.onclick=function(){ if(currentItems[0])showModal(currentItems[0],false); }; ownLayer.appendChild(fab); } }
  function showBrowserNotification(item){ try{ if(!('Notification'in window)||Notification.permission!=='granted')return; var n=new Notification('偵測到點名',{body:(item.course||'點名')+(item.rid?' #'+item.rid:''),tag:'tronclass-rollcall-'+item.key}); n.onclick=function(){window.focus(); if(safeHttpUrl(item.url))window.open(safeHttpUrl(item.url),'_blank','noopener'); else showModal(item,false);}; }catch(_){} }
  function showModal(item, markSeen){ ensureUi(); activeItem=item; if(markSeen!==false){var seen=readJson(SEEN_KEY);seen[item.key]=Date.now();writeJson(SEEN_KEY,seen);} var body=q('rollcallAlertV2Body'); var url=safeHttpUrl(item.url); body.innerHTML='<div class="rollcall-alert-v2-course">'+esc(item.course||'點名')+(item.rid?' <span class="rollcall-alert-v2-id">#'+esc(item.rid)+'</span>':'')+'</div><div class="rollcall-alert-v2-meta">偵測時間：'+esc(fmtTime(item.ts))+'<br>帳號：'+esc((item.accounts||[]).join(', ')||'-')+'<br>完成狀態：'+esc(item.done)+' / '+esc(item.total)+'</div><div class="rollcall-alert-v2-actions">'+(url?'<a class="primary" href="'+esc(url)+'" target="_blank" rel="noopener">開啟點名頁</a>':'<button class="primary" type="button" id="rollcallAlertV2Refresh">重新檢查</button>')+'<a href="'+esc(withToken('/admin#rollcall'))+'">查看點名分頁</a><button type="button" id="rollcallAlertV2Notify">允許瀏覽器通知</button><button type="button" id="rollcallAlertV2Snooze">稍後提醒</button><button type="button" id="rollcallAlertV2Dismiss">關閉</button></div>'; var rf=q('rollcallAlertV2Refresh'); if(rf)rf.onclick=pollNow; q('rollcallAlertV2Notify').onclick=function(){ if('Notification'in window)Notification.requestPermission().then(function(){showBrowserNotification(item);}); }; q('rollcallAlertV2Snooze').onclick=function(){hideModal(false);setTimeout(function(){if(activeItem)showModal(activeItem,false);},60000);}; q('rollcallAlertV2Dismiss').onclick=function(){hideModal(true);}; q('rollcallAlertV2').classList.add('visible'); try{navigator.vibrate&&navigator.vibrate([220,80,220]);}catch(_){} showBrowserNotification(item); }
  function hideModal(dismiss){ var el=q('rollcallAlertV2'); if(el)el.classList.remove('visible'); if(dismiss&&activeItem){var dis=readJson(DISMISS_KEY);dis[activeItem.key]=Date.now();writeJson(DISMISS_KEY,dis);} }
  function updateFab(){ ensureUi(); var fab=q('rollcallAlertV2Fab'),badge=q('rollcallAlertV2FabBadge'); if(currentItems.length){fab.classList.add('visible');badge.textContent=String(currentItems.length);}else{fab.classList.remove('visible');badge.textContent='0';} }
  function cleanupSeen(){ var cutoff=Date.now()-6*60*60*1000; [SEEN_KEY,DISMISS_KEY].forEach(function(k){var obj=readJson(k);Object.keys(obj).forEach(function(x){if(Number(obj[x])<cutoff)delete obj[x];});writeJson(k,obj);}); }
  function updateDashboardFromStatus(data,items){ try{ var st=q('statDetected'); if(st)st.textContent=String(items.length); var last=q('lastUpdated'); if(last)last.textContent='更新：'+new Date().toLocaleTimeString(); var det=q('detectedList'); if(det){ det.innerHTML=items.length?items.map(function(item){return '<div class="item"><div class="item-top"><span>'+esc(item.course)+' <span class="muted">#'+esc(item.rid||'-')+'</span></span><span class="pill warn">'+item.accounts.length+' 帳號</span></div><div class="item-meta">偵測時間：'+esc(fmtTime(item.ts))+'｜完成 '+esc(item.done)+'/'+esc(item.total)+'</div><div class="toolbar-right mt10">'+(item.url?'<a class="button secondary" href="'+esc(safeHttpUrl(item.url))+'" target="_blank" rel="noopener noreferrer">開啟點名頁</a>':'<span class="small">點名頁連結產生中...</span>')+'</div></div>';}).join(''):'<div class="empty-guide"><b>目前沒有進行中的點名</b></div>'; } var det2=q('rollcallDetectedList'); if(det2&&det2!==det){det2.innerHTML=det?det.innerHTML:det2.innerHTML;} if(window.tronDashboardRefreshStrategy){window.tronDashboardRefreshStrategy.clearCache&&window.tronDashboardRefreshStrategy.clearCache();window.tronDashboardRefreshStrategy.force&&window.tronDashboardRefreshStrategy.force(4000);} window.dispatchEvent(new CustomEvent('tronclass:rollcall-detected',{detail:{items:items,status:data}})); }catch(e){console.warn('rollcall visible update failed',e);} }
  async function pollNow(){ if(!token())return; try{cleanupSeen(); var data=await statusApi(); var items=collectDetected(data); currentItems=items; updateFab(); updateDashboardFromStatus(data,items); if(!items.length)return; var seen=readJson(SEEN_KEY),dismissed=readJson(DISMISS_KEY); var newest=items.find(function(item){return !seen[item.key]&&!dismissed[item.key];}); if(newest)showModal(newest,true); }catch(e){ if(String(e.message||'').indexOf('unauthorized')<0)console.debug('rollcall alert poll skipped:',e.message||e); } }
  function boot(){ensureUi();pollNow();clearInterval(pollTimer);pollTimer=tc6SetInterval(pollNow,7000);window.addEventListener('focus',pollNow);document.addEventListener('visibilitychange',function(){if(!document.hidden)pollNow();});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();


/* ── INLINE SCRIPT 7/10 ── */

(function(){
  'use strict';
  if (window.CONSOLIDATED_ADMIN_AUTH_V1) return;
  window.CONSOLIDATED_ADMIN_AUTH_V1 = true;

  var LS_SESSION = 'tronclass_admin_session';
  var LS_SAVED_USER = 'tronclass_admin_saved_username_v1';
  var LS_LOGOUT = 'tronclass_dashboard_manual_logout';
  var nativeFetch = window.fetch.bind(window);
  function params(){ try { return new URLSearchParams(location.search); } catch(_) { return new URLSearchParams(); } }
  function token(){ try { return (params().get('token') || localStorage.getItem(LS_SESSION) || '').trim(); } catch(_) { return ''; } }
  function isLoginPage(){ return location.pathname === '/admin' || location.pathname === '/admin/' || location.pathname === '/admin/dashboard'; }
  function isAdminPath(){ return location.pathname === '/admin' || location.pathname.startsWith('/admin/'); }
  function savedUsername(){ try { return localStorage.getItem(LS_SAVED_USER) || ''; } catch(_) { return ''; } }
  function sameOriginAdminPath(path){ try { var u = new URL(path, location.origin); if (u.origin !== location.origin || !u.pathname.startsWith('/admin')) return '/admin'; return u.pathname + u.search + u.hash; } catch(_) { return '/admin'; } }
  function currentPath(){ return location.pathname + location.search + location.hash; }
  function nextTarget(){ var n = params().get('next') || ''; return n ? sameOriginAdminPath(n) : ''; }
  function loginUrl(){ var u = new URL('/admin', location.origin); var cur = currentPath(); if (cur && cur !== '/admin' && cur.indexOf('/admin?logout=1') !== 0) u.searchParams.set('next', cur); u.searchParams.set('v','auth'+Date.now()); return u.pathname + u.search; }
  function withToken(path){return path}
  function setClass(state){ document.documentElement.classList.remove('tron-auth-pending','tron-auth-ok','tron-auth-logged-out'); document.body && document.body.classList.remove('auth-ok','dash-auth-ok'); if (state === 'ok') { document.documentElement.classList.add('tron-auth-ok'); document.body && document.body.classList.add('auth-ok','dash-auth-ok'); } else if (state === 'pending') document.documentElement.classList.add('tron-auth-pending'); else document.documentElement.classList.add('tron-auth-logged-out'); }
  function setBrand(text){ var el=q('brandSub'); if(el) el.textContent = text || '請先登入'; }
  function setMsg(text, ok){ var el=q('loginMsg')||q('msg'); if(!el)return; el.textContent=text||''; el.className='small '+(ok?'ok':(text?'bad':'')); }
  function toast(text, ok){ var el=q('toast'); if(el){ el.textContent=text; el.className='toast visible '+(ok===false?'bad':'ok'); clearTimeout(el._timer); el._timer=setTimeout(function(){el.classList.remove('visible')},3200); } else if(text) console.log(text); }
  function usernameInput(){ return q('loginUsername')||q('loginUser')||root.querySelector('input[autocomplete="username"],input[placeholder*="帳號"],input[type="text"]'); }
  function passwordInput(){ return q('loginPassword')||q('loginPass')||root.querySelector('input[type="password"]'); }
  function rememberInput(){ return q('rememberPassword')||q('rememberLogin')||root.querySelector('input[type="checkbox"]'); }
  function fillSaved(){ var saved=savedUsername(); var u=usernameInput(); if(u&&saved&&!u.value)u.value=saved; var r=rememberInput(); if(r&&saved)r.checked=true; }

  // SUBPAGE_FETCH_SHARED_V1：原本這裡的 window.fetch 包裝（剝 token）已由 subpage-fetch.js 統一處理。

  async function parseResponse(res){ var body=await res.json().catch(function(){return{}}); if(!res.ok){var e=new Error(body.error||('HTTP '+res.status));e.status=res.status;e.body=body;throw e;} return body; }
  async function loginApi(username,password){ username=String(username||'').trim(); password=String(password||''); if(!username||!password)throw new Error('請輸入帳號與密碼'); var res=await nativeFetch('/admin/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:username,password:password})}); var body=await parseResponse(res); if(!body.token)throw new Error('登入成功但沒有收到 session token'); return body; }
  async function statusApi(){ var res=await fetch('/admin/api/status',{cache:'no-store',credentials:'same-origin'}); return parseResponse(res); }
  function showLogin(reason){ setClass('out'); setBrand('請先登入'); fillSaved(); setMsg(reason||'請先登入。', false); if(!isLoginPage() && isAdminPath()) tc6NoRedirect(loginUrl()); }
  function showAuthed(data){ setClass('ok'); setBrand((data&&data.current_account_id)||(data&&data.account_id)||'管理中心'); setMsg('', true); syncLinks(); var nt=nextTarget(); if (nt && isLoginPage()) tc6NoRedirect(withToken(nt)); }
  function dashboardUrl(tok){ var target=nextTarget()||'/admin#overview'; var u=new URL(target, location.origin); u.searchParams.set('v','login'+Date.now()); if(!u.hash)u.hash='overview'; return u.pathname+u.search+u.hash; }
  function logout(){ /* LOGOUT_SERVER_SIDE_V1 */ if (typeof window.tronSecureLogout === 'function') return window.tronSecureLogout(); fetch('/admin/logout',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'manual'}).catch(function(){}).then(function(){tc6NoRedirect('/admin')}); }
  async function doLogin(ev){ if(ev){ev.preventDefault();ev.stopPropagation();ev.stopImmediatePropagation&&ev.stopImmediatePropagation();} try{ setMsg('登入中...', true); var u=usernameInput(), p=passwordInput(); var body=await loginApi(u&&u.value,p&&p.value); /* SECURITY_F03_PURGE_V1（Phase 5.2 F-52-02）：登入後不落地 token（HttpOnly cookie 才是唯一來源）。 */ try{localStorage.removeItem(LS_SESSION);}catch(_){} localStorage.removeItem(LS_LOGOUT); var r=rememberInput(); if(!r||r.checked)localStorage.setItem(LS_SAVED_USER,String((u&&u.value)||'').trim());else localStorage.removeItem(LS_SAVED_USER); showAuthed({current_account_id:body.account_id}); tc6NoRedirect(dashboardUrl(body.token)); }catch(e){ showLogin(e.message||'登入失敗'); toast(e.message||'登入失敗', false); } }
  function isPasskey(el){ return /通行密鑰|passkey/i.test(String((el&&(el.textContent||el.value||el.id))||'')); }
  function isLoginButton(el){ var b=el&&el.closest&&el.closest('button,input[type="submit"],a'); if(!b||isPasskey(b))return false; var id=b.id||'', text=String(b.textContent||b.value||'').trim(); return id==='loginBtn'||id==='login'||id==='loginButton'||text==='登入'||text==='登入我的頁面'; }
  function bind(){ fillSaved(); document.addEventListener('click',function(ev){ if(isLoginButton(ev.target)) doLogin(ev); },true); document.addEventListener('submit',function(ev){ var f=ev.target; if(f&&f.querySelector&&f.querySelector('input[type="password"]'))doLogin(ev); },true); document.addEventListener('keydown',function(ev){ if(ev.key==='Enter'&&ev.target&&ev.target.matches&&ev.target.matches('input[type="password"],#loginPassword,#loginPass'))doLogin(ev); },true); document.addEventListener('click',function(ev){ var b=ev.target&&ev.target.closest&&ev.target.closest('button,a'); if(b&&(b.id==='logoutBtn'||b.id==='dashboardLogout'||(b.textContent||'').trim()==='登出')){ev.preventDefault();ev.stopImmediatePropagation();logout();}},true); verify(); }
  async function verify(){ try{localStorage.removeItem(LS_LOGOUT)}catch(_){} /* cookie session */ try{var data=await statusApi();showAuthed(data);}catch(e){if(e.status===401){localStorage.removeItem(LS_SESSION);showLogin('登入狀態失效，請重新登入。');}else{setClass('ok');toast(e.message||'狀態讀取失敗',false);}} }
  function syncLinks(){ var t=token(); if(!t)return; root.querySelectorAll('a[href^="/admin"]').forEach(function(a){ var href=a.getAttribute('href')||''; if(href.indexOf('/admin/api/')===0)return; try{a.href=withToken(href);}catch(_){}}); }
  window.tronAuth={token:token,verify:verify,login:doLogin,logout:logout,syncLinks:syncLinks};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',bind); else bind();
})( );


/* ── INLINE SCRIPT 8/10 ── */

(function(){
  'use strict';
  if (window.HIDE_ADMIN_TOKEN_FROM_URL_BODY_V1) return;
  window.HIDE_ADMIN_TOKEN_FROM_URL_BODY_V1 = true;

  var LS_SESSION = 'tronclass_admin_session';
  var LS_LOGOUT = 'tronclass_dashboard_manual_logout';
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var nativePushState = history.pushState.bind(history);
  var nativeReplaceState = history.replaceState.bind(history);

  function latestToken(){
    try { return (localStorage.getItem(LS_SESSION) || '').trim(); } catch(_) { return ''; }
  }
  function sanitizeUrlString(urlLike){
    try {
      var u = new URL(urlLike, location.origin);
      if (u.origin !== location.origin) return urlLike;
      if (!u.pathname.startsWith('/admin')) return urlLike;
      if (u.pathname.startsWith('/admin/api/')) return urlLike;
      if (u.searchParams.has('token')) u.searchParams.delete('token');
      return u.pathname + (u.search ? u.search : '') + u.hash;
    } catch(_) { return urlLike; }
  }
  function sanitizeCurrentUrl(){
    try {
      var u = new URL(location.href);
      var token = u.searchParams.get('token') || '';
      var changed = false;
      if (u.searchParams.get('logout') === '1') {
        /* LOGOUT_SERVER_SIDE_V1：?logout=1 已無意義，只清遺留旗標。 */
        localStorage.removeItem(LS_SESSION);
        localStorage.removeItem(LS_LOGOUT);
      } else if (token) {
        /* SECURITY_F03_PURGE_V1（Phase 5.2 F-52-02）：token 只存在 HttpOnly cookie；
           舊版在此把網址上的 token 寫進 localStorage，等於繞過 HttpOnly。改為清除。 */
        localStorage.removeItem(LS_SESSION);
        localStorage.removeItem(LS_LOGOUT);
      }
      if (u.searchParams.has('token')) { u.searchParams.delete('token'); changed = true; }
      if (changed) nativeReplaceState(null, document.title, u.pathname + (u.search ? u.search : '') + u.hash);
    } catch(_) {}
  }
  function scrubLinks(){
    try {
      root.querySelectorAll('a[href]').forEach(function(a){
        var href = a.getAttribute('href') || '';
        if (!href) return;
        var clean = sanitizeUrlString(href);
        if (clean !== href) a.setAttribute('href', clean);
      });
    } catch(_) {}
  }

  history.pushState = function(state, title, url){
    if (url != null) url = sanitizeUrlString(url);
    return nativePushState(state, title, url);
  };
  history.replaceState = function(state, title, url){
    if (url != null) url = sanitizeUrlString(url);
    return nativeReplaceState(state, title, url);
  };

  // SUBPAGE_FETCH_SHARED_V1：原本這裡的 window.fetch 包裝（剝 token）已由 subpage-fetch.js 統一處理。

  document.addEventListener('click', function(ev){
    var a = ev.target.closest && ev.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    var clean = sanitizeUrlString(href);
    if (clean !== href) a.setAttribute('href', clean);
  }, true);

  function boot(){
    sanitizeCurrentUrl();
    scrubLinks();
    var n = 0;
    var timer = tc6SetInterval(function(){
      sanitizeCurrentUrl();
      scrubLinks();
      n += 1;
      if (n >= 20) clearInterval(timer);
    }, 500);
    var obs = new MutationObserver(function(){ scrubLinks(); });
    if (document.body) obs.observe(document.body, { childList:true, subtree:true, attributes:true, attributeFilter:['href'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();


/* ── INLINE SCRIPT 9/10 ── */

(function(){
  'use strict';
  if(window.PASSKEY_FRIENDLY_ERRORS_V1) return;
  window.PASSKEY_FRIENDLY_ERRORS_V1 = true;

  function rawMessage(err){
    if(!err) return '';
    var parts=[];
    try{ if(err.name) parts.push(String(err.name)); }catch(_){ }
    try{ if(err.message) parts.push(String(err.message)); }catch(_){ }
    try{ if(typeof err === 'string') parts.push(err); }catch(_){ }
    try{ parts.push(String(err)); }catch(_){ }
    return parts.join(' ').trim();
  }

  window.tronPasskeyFriendlyError = function(err, fallback){
    var raw = rawMessage(err);
    var s = raw.toLowerCase();
    var base = fallback || '通行密鑰操作失敗';

    if(!raw) return base + '。請重新操作一次。';

    if(s.indexOf('the operation either timed out or was not allowed') >= 0 ||
       s.indexOf('notallowederror') >= 0 ||
       s.indexOf('not allowed') >= 0 ||
       s.indexOf('timed out') >= 0 ||
       s.indexOf('timeout') >= 0 ||
       s.indexOf('sctn-privacy-considerations-client') >= 0){
      return '操作逾時或你取消了驗證。請重新按一次「使用通行密鑰」，並在手機或電腦跳出驗證時完成 Face ID、指紋或 PIN。';
    }
    if(s.indexOf('aborterror') >= 0 || s.indexOf('abort') >= 0 || s.indexOf('cancel') >= 0){
      return '你取消了通行密鑰驗證。若要登入，請重新按一次並完成驗證。';
    }
    if(s.indexOf('invalidstateerror') >= 0 || s.indexOf('already registered') >= 0 || s.indexOf('excluded') >= 0){
      return '這台裝置可能已經設定過通行密鑰。你可以直接用「使用通行密鑰登入」，或換一個裝置重新設定。';
    }
    if(s.indexOf('notsupportederror') >= 0 || s.indexOf('not supported') >= 0 || s.indexOf('不支援') >= 0){
      return '這個瀏覽器或裝置不支援通行密鑰。請改用帳號密碼登入，或改用支援 Passkey 的瀏覽器。';
    }
    if(s.indexOf('securityerror') >= 0 || s.indexOf('secure context') >= 0 || s.indexOf('https') >= 0 || s.indexOf('rp id') >= 0 || s.indexOf('origin') >= 0){
      return '通行密鑰需要安全的 HTTPS 網址，而且網域必須正確。請用 https://dashboard.jasoncloudserver.me 重新開啟後再試。';
    }
    if(s.indexOf('networkerror') >= 0 || s.indexOf('failed to fetch') >= 0 || s.indexOf('network') >= 0){
      return '連線失敗。請確認網站以 HTTPS 開啟後再試一次。';
    }
    if(s.indexOf('no passkey') >= 0 || s.indexOf('has no passkey') >= 0 || s.indexOf('no credentials') >= 0 || s.indexOf('no credential') >= 0){
      return '這個帳號尚未設定通行密鑰。請先用帳號密碼登入，再按「設定通行密鑰」。';
    }
    if(s.indexOf('unknown passkey credential') >= 0 || s.indexOf('unknown credential') >= 0){
      return '這個通行密鑰不屬於目前帳號。請確認輸入的是正確帳號，或重新設定通行密鑰。';
    }
    if(s.indexOf('expired') >= 0 || s.indexOf('challenge') >= 0){
      return '驗證已過期。請重新按一次通行密鑰按鈕再操作。';
    }
    if(s.indexOf('account not found') >= 0 || s.indexOf('not found or disabled') >= 0){
      return '找不到這個帳號，或帳號尚未啟用。請確認輸入的是帳號 ID 或學號。';
    }
    if(s.indexOf('multiple accounts') >= 0){
      return '有多個帳號符合這個輸入。請改輸入完整帳號 ID 再使用通行密鑰登入。';
    }
    if(s.indexOf('passkey verify failed') >= 0 || s.indexOf('authentication') >= 0 && s.indexOf('failed') >= 0){
      return '通行密鑰驗證失敗。請確認你使用的是這個帳號設定過的通行密鑰。';
    }
    if(s.indexOf('registration verify failed') >= 0 || s.indexOf('registration') >= 0 && s.indexOf('failed') >= 0){
      return '通行密鑰設定失敗。請重新按「設定通行密鑰」，並完成系統跳出的驗證。';
    }

    // 如果是 WebAuthn/Passkey 相關但沒有命中上面規則，不直接把英文長錯誤丟給一般使用者。
    if(s.indexOf('webauthn') >= 0 || s.indexOf('publickeycredential') >= 0 || s.indexOf('credential') >= 0 || s.indexOf('passkey') >= 0){
      return base + '。請重新整理頁面後再試一次；如果仍失敗，請改用帳號密碼登入。';
    }
    return raw || base;
  };

  function translateText(text){
    if(!text) return text;
    var lower = String(text).toLowerCase();
    if(lower.indexOf('the operation either timed out or was not allowed') >= 0 ||
       lower.indexOf('sctn-privacy-considerations-client') >= 0 ||
       lower.indexOf('notallowederror') >= 0){
      return window.tronPasskeyFriendlyError(text, '通行密鑰操作失敗');
    }
    if((lower.indexOf('webauthn') >= 0 || lower.indexOf('publickeycredential') >= 0) && lower.length > 20){
      return window.tronPasskeyFriendlyError(text, '通行密鑰操作失敗');
    }
    return text;
  }

  function scan(root){
    try{
      var scope = root && root.querySelectorAll ? root : document;
      var selectors = '.toast,#loginMsg,#message,.bad,.api-missing,[role="alert"],.alert,.notice';
      var nodes = [];
      if(root && root.nodeType === 1 && root.matches && root.matches(selectors)) nodes.push(root);
      Array.prototype.push.apply(nodes, Array.prototype.slice.call(scope.querySelectorAll(selectors)));
      nodes.forEach(function(el){
        var old = el.textContent || '';
        var next = translateText(old);
        if(next && next !== old){ el.textContent = next; }
      });
    }catch(_){ }
  }

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ scan(document); });
  else scan(document);
  try{
    new MutationObserver(function(muts){
      muts.forEach(function(m){
        Array.prototype.forEach.call(m.addedNodes || [], function(n){ if(n.nodeType === 1) scan(n); });
        if(m.target) scan(m.target);
      });
    }).observe(document.documentElement, {childList:true, subtree:true, characterData:true});
  }catch(_){ }
})();


/* ── INLINE SCRIPT 10/10 ── */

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
