/* APP_SETTINGS_BUILD: 20260829settings10 — 齒輪改開啟 Dashboard 快捷設定面板；完整設定移到 /admin/settings 分群 */
 /* APP_SETTINGS_V1 — 全站外觀與本地偏好設定
 *
 * 這支腳本被 inject_theme() 放進每個頁面 <head> 的最前面（早於 theme.css），
 * 職責：
 * 1) 在 body 渲染前讀取 localStorage 偏好，把 data-theme / data-accent /
 *    data-fontscale / data-motion 掛到 <html>，避免主題閃爍（FOUC）。
 * 2) 「跟隨系統」模式監聽 prefers-color-scheme 變化，即時切換深淺色。
 * 3) 其他分頁變更設定時，透過 storage 事件同步到目前分頁。
 * 4) 注入「設定」入口：僅存在於 Dashboard 分頁列（緊鄰「通知」分頁）與
 *    手機「更多」面板。點了先開啟快捷設定面板（window.TronclassQuickSettings，
 *    由 dashboard.html 提供）；面板不存在時才跳到 /admin/settings。
 *    所有頁面（含課表／作業／檔案）的右上角 header 一律不加入設定按鈕。
 * 5) 在 /admin/settings 頁面（有 #appSettingsRoot）掛上互動邏輯。
 *
 * 對應的 CSS 覆蓋規則在 pages.rs 的 APP_SETTINGS_DYNAMIC_CSS（隨 theme.css
 * 之後注入每個頁面），兩者透過 <html data-app-settings> 屬性連動。
 */
(function () {
  'use strict';
  if (window.TronclassAppSettings) return;

  var KEY = 'tronclass_app_settings_v1';
  var DEFAULTS = { theme: 'auto', accent: 'blue', fontScale: 'std', motion: 'normal' };
  var THEMES = ['auto', 'light', 'dark'];
  var ACCENTS = ['blue', 'indigo', 'green', 'amber', 'purple', 'rose', 'cyan'];
  var FONT_SCALES = ['std', 'lg', 'xl'];
  var MOTIONS = ['normal', 'reduced'];

  // localStorage 在私密瀏覽模式／沙箱環境可能直接拋錯，退回記憶體儲存。
  var memoryFallback = null;
  function storeGet() {
    try { return localStorage.getItem(KEY); } catch (_) { return memoryFallback; }
  }
  function storePut(value) {
    try { localStorage.setItem(KEY, value); } catch (_) { memoryFallback = value; }
  }

  function pick(value, allowed, fallback) {
    return allowed.indexOf(value) >= 0 ? value : fallback;
  }

  function sanitize(raw) {
    var out = {
      theme: 'auto',
      accent: 'blue',
      fontScale: 'std',
      motion: 'normal'
    };
    if (raw && typeof raw === 'object') {
      out.theme = pick(raw.theme, THEMES, 'auto');
      out.accent = pick(raw.accent, ACCENTS, 'blue');
      out.fontScale = pick(raw.fontScale, FONT_SCALES, 'std');
      out.motion = pick(raw.motion, MOTIONS, 'normal');
    }
    return out;
  }

  function load() {
    var raw = storeGet();
    if (!raw) return sanitize(null);
    try { return sanitize(JSON.parse(raw)); } catch (_) { return sanitize(null); }
  }

  var darkMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function resolvedTheme(settings) {
    if (settings.theme === 'dark') return 'dark';
    if (settings.theme === 'light') return 'light';
    return (darkMedia && darkMedia.matches) ? 'dark' : 'light';
  }

  function apply(settings) {
    var root = document.documentElement;
    root.setAttribute('data-app-settings', '1');
    root.setAttribute('data-theme', resolvedTheme(settings));
    root.setAttribute('data-accent', String(settings.accent || 'blue'));
    root.setAttribute('data-fontscale', settings.fontScale || 'std');
    root.setAttribute('data-motion', settings.motion || 'normal');
  }

  var current = load();
  // 盡早套用：此時 body 尚未解析，不會出現深淺色閃爍。
  apply(current);

  if (darkMedia) {
    var onSchemeChange = function () {
      if (current.theme === 'auto') apply(current);
    };
    if (darkMedia.addEventListener) darkMedia.addEventListener('change', onSchemeChange);
    else if (darkMedia.addListener) darkMedia.addListener(onSchemeChange);
  }

  window.addEventListener('storage', function (event) {
    if (event.key === KEY || event.key === null) {
      current = load();
      apply(current);
      if (typeof refreshSettingsUi === 'function') refreshSettingsUi();
    }
  });

  function persist() {
    storePut(JSON.stringify(current));
    apply(current);
  }

  window.TronclassAppSettings = {
    get: function () { return Object.assign({}, current); },
    set: function (patch) {
      current = sanitize(Object.assign({}, current, patch || {}));
      persist();
    },
    reset: function () {
      current = sanitize(null);
      persist();
    },
    resolvedTheme: function () { return resolvedTheme(current); }
  };

  // ── 注入「設定」入口 ─────────────────────────────────────────────────────
  // 僅 Dashboard：分頁列（.tabs）「維護」分頁前（通知分頁已改為獨立頁面）。
  // 手機版（≤820px）分頁列隱藏，改在「更多」面板（#mobileMoreFinalV2）補入口，
  // 該面板由 dashboard JS 動態建立，以輪詢等它出現。
  // 其他頁面（課表／作業／檔案…）的 header 一律不加設定按鈕。
  var SHEET_POLL_MAX = 30;   // 30 × 400ms ≈ 12 秒（等手機更多面板）

  // 開啟快捷設定面板；沒有面板（非 Dashboard）時退回完整設定頁。
  function openQuickSettings(event) {
    var quick = window.TronclassQuickSettings;
    if (quick && typeof quick.open === 'function') {
      if (event && event.preventDefault) event.preventDefault();
      quick.open();
      return true;
    }
    return false;
  }

  function buildGearTab() {
    var b = document.createElement('button');
    b.id = 'appSettingsGearTab';
    b.type = 'button';
    b.className = 'tab app-settings-tab';
    b.setAttribute('aria-label', '設定');
    b.textContent = '設定';
    b.addEventListener('click', function () {
      if (!openQuickSettings(null)) location.href = '/admin/settings';
    });
    return b;
  }

  function startGearTabFlow(tabs) {
    if (document.getElementById('appSettingsGearTab')) return;
    var gear = buildGearTab();
    // NOTIFICATIONS_STANDALONE_PAGE_V1: 通知分頁已移除，設定分頁錨定在「維護」前。
    var ref = tabs.querySelector('.tab[data-view="maintenance"]');
    if (ref) tabs.insertBefore(gear, ref); else tabs.appendChild(gear);
  }

  // MOBILE_MORE_ENTRIES_V1：手機底部導覽只有 4 個主分頁，「更多」面板是管理頁的唯一
  // 入口。shares／logs／health 三頁在面板裡原本**沒有**入口（只能靠程式導覽才到得了），
  // 這裡補上連結，順序與桌機側欄一致（連結管理 → 系統日誌 → 系統健康）。
  // 權限：三頁都是 admin 頁面，只有 <html data-admin="1"> 才插入，一般使用者看不到；
  // 既有入口（設定／作業／教材／學分／公告／AI／活動／黑名單／停權／雷達）順序不動。
  var ADMIN_MORE_ENTRIES = [
    { id: 'moreSharesFinalV2', href: '/admin/shares', text: '連結管理' },
    { id: 'moreLogsFinalV2', href: '/admin/logs', text: '系統日誌' },
    { id: 'moreHealthFinalV2', href: '/admin/health', text: '系統健康' }
  ];

  function injectAdminMoreEntries(grid) {
    if (document.documentElement.getAttribute('data-admin') !== '1') return;
    for (var i = 0; i < ADMIN_MORE_ENTRIES.length; i += 1) {
      var item = ADMIN_MORE_ENTRIES[i];
      if (document.getElementById(item.id)) continue;
      var a = document.createElement('a');
      a.id = item.id;
      a.className = 'button secondary';
      a.href = item.href;
      a.textContent = item.text;
      grid.appendChild(a);          // 只附加在尾端：既有入口的順序與行為不變
    }
  }

  function injectMobileSheetEntry() {
    var grid0 = document.querySelector('#mobileMoreFinalV2 .more-grid');
    if (grid0) injectAdminMoreEntries(grid0);
    if (document.getElementById('moreSettingsFinalV2')) return true;
    var grid = document.querySelector('#mobileMoreFinalV2 .more-grid') ||
               document.querySelector('#mobileSheet .sheet-grid');
    if (!grid) return false;
    var a = document.createElement('a');
    a.id = 'moreSettingsFinalV2';
    a.className = 'button secondary';
    a.href = '/admin/settings';
    a.textContent = '設定';
    a.addEventListener('click', function (event) { openQuickSettings(event); });
    grid.insertBefore(a, grid.firstChild);
    return true;
  }

  // 面板每次開啟都會重建內容，所以除了首次注入，還要監看 DOM 變動補畫；
  // 另外在使用者按下「更多」後補一次（面板是 showModal 等級的 sheet）。
  function watchAdminMoreEntries() {
    var panel = document.getElementById('mobileMoreFinalV2') || document.getElementById('mobileSheet');
    if (!panel) { window.setTimeout(watchAdminMoreEntries, 400); return; }
    var inject = function () {
      var g = panel.querySelector('.more-grid') || panel.querySelector('.sheet-grid');
      if (g) injectAdminMoreEntries(g);
    };
    inject();
    try {
      new MutationObserver(inject).observe(panel, { childList: true, subtree: true });
    } catch (e) { /* ignore */ }
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== document) {
        if (t.id === 'mobileMoreBtnFinalV2') { window.setTimeout(inject, 0); return; }
        t = t.parentNode;
      }
    }, true);
  }

  function startMobileSheetFlow() {
    watchAdminMoreEntries();
    if (injectMobileSheetEntry()) return;
    var polls = 0;
    var timer = setInterval(function () {
      polls += 1;
      if (injectMobileSheetEntry() || polls >= SHEET_POLL_MAX) clearInterval(timer);
    }, 400);
  }

  function injectGear() {
    if (document.getElementById('appSettingsRoot')) return; // 設定頁本身不需要
    // SETTINGS_GEAR_DASHBOARD_ONLY_V1: 設定齒輪只出現在 Dashboard；
    // 其他頁面（如 /admin/activity 也有 .tabs）不再誤植「設定」分頁鈕。
    var p = location.pathname;
    if (p !== '/admin' && p !== '/admin/' && p !== '/admin/dashboard') return;
    var tabs = document.querySelector('.tabs');
    if (!tabs) return; // 非 Dashboard 頁面：右上角不加入任何設定按鈕
    startGearTabFlow(tabs);
    startMobileSheetFlow();
  }

  // ── /admin/settings 頁面互動 ─────────────────────────────────────────────
  function markActive() {
    var settings = window.TronclassAppSettings.get();
    var themeButtons = document.querySelectorAll('[data-set-theme]');
    for (var i = 0; i < themeButtons.length; i++) {
      var active = themeButtons[i].getAttribute('data-set-theme') === settings.theme;
      themeButtons[i].classList.toggle('active', active);
      themeButtons[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    var accentButtons = document.querySelectorAll('[data-set-accent]');
    for (var j = 0; j < accentButtons.length; j++) {
      var accentActive = accentButtons[j].getAttribute('data-set-accent') === settings.accent;
      accentButtons[j].classList.toggle('active', accentActive);
      accentButtons[j].setAttribute('aria-pressed', accentActive ? 'true' : 'false');
    }
    var fontButtons = document.querySelectorAll('[data-set-fontscale]');
    for (var k = 0; k < fontButtons.length; k++) {
      var fontActive = fontButtons[k].getAttribute('data-set-fontscale') === settings.fontScale;
      fontButtons[k].classList.toggle('active', fontActive);
      fontButtons[k].setAttribute('aria-pressed', fontActive ? 'true' : 'false');
    }
    var motionToggle = document.getElementById('motionToggle');
    if (motionToggle) motionToggle.checked = settings.motion === 'reduced';
    var quickToggle = document.getElementById('quickThemeToggle');
    if (quickToggle) {
      quickToggle.textContent = window.TronclassAppSettings.resolvedTheme() === 'dark'
        ? '切換淺色'
        : '切換深色';
    }
  }

  function refreshSettingsUi() {
    if (!document.getElementById('appSettingsRoot')) return;
    markActive();
  }
  window.TronclassAppSettings.refreshUi = refreshSettingsUi;

  function wireSettingsPage() {
    var root = document.getElementById('appSettingsRoot');
    if (!root) return;

    var themeButtons = root.querySelectorAll('[data-set-theme]');
    for (var i = 0; i < themeButtons.length; i++) {
      themeButtons[i].addEventListener('click', function () {
        window.TronclassAppSettings.set({ theme: this.getAttribute('data-set-theme') });
        markActive();
      });
    }

    var accentButtons = root.querySelectorAll('[data-set-accent]');
    for (var j = 0; j < accentButtons.length; j++) {
      accentButtons[j].addEventListener('click', function () {
        window.TronclassAppSettings.set({ accent: this.getAttribute('data-set-accent') });
        markActive();
      });
    }

    var fontButtons = root.querySelectorAll('[data-set-fontscale]');
    for (var k = 0; k < fontButtons.length; k++) {
      fontButtons[k].addEventListener('click', function () {
        window.TronclassAppSettings.set({ fontScale: this.getAttribute('data-set-fontscale') });
        markActive();
      });
    }

    var motionToggle = document.getElementById('motionToggle');
    if (motionToggle) {
      motionToggle.addEventListener('change', function () {
        window.TronclassAppSettings.set({ motion: motionToggle.checked ? 'reduced' : 'normal' });
        markActive();
      });
    }

    var quickToggle = document.getElementById('quickThemeToggle');
    if (quickToggle) {
      quickToggle.addEventListener('click', function () {
        var next = window.TronclassAppSettings.resolvedTheme() === 'dark' ? 'light' : 'dark';
        window.TronclassAppSettings.set({ theme: next });
        markActive();
      });
    }

    var resetButton = document.getElementById('resetBtn');
    if (resetButton) {
      resetButton.addEventListener('click', function () {
        window.TronclassAppSettings.reset();
        markActive();
      });
    }

    markActive();
    verifySession();
  }

  // 與 password.html 相同的登入檢查：未登入就導回登入頁。
  // fetch 失敗（離線／靜態預覽）時留在原頁面，設定仍可預覽。
  function verifySession() {
    /* LOGIN_PERF_V1：/admin/settings 由伺服器驗證 session 後才送出（<html data-auth="ok">），不必再打一次。 */
    try { if (document.documentElement.getAttribute('data-auth') === 'ok') return; } catch (_) { }
    try {
      fetch('/admin/api/status', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Accept': 'application/json' }
      }).then(function (res) {
        if (res.status === 401 || res.status === 403) {
          location.replace('/admin?next=' + encodeURIComponent('/admin/settings'));
        }
      }).catch(function () { /* 無法驗證：保持原頁 */ });
    } catch (_) { /* 忽略 */ }
  }

  function init() {
    try { injectGear(); } catch (_) { }
    try { wireSettingsPage(); } catch (_) { }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* Workspace navigation. Keep authentication, view changes and sign-out with
 * the existing owners. Native dialog provides focus containment and Escape. */
(function(){
  function install(){
    const root=document.documentElement;
    const rail=document.getElementById('railToggle');
    if(!rail && root.dataset.auth!=='ok')return;
    const host=rail ? document.querySelector('.topbar') :
      document.querySelector('header.top,header.topbar,.top-inner,header>.top');
    if(!host || document.getElementById('tcLauncher') || document.querySelector('#animatedLoginForm'))return;
    const node=(tag,cls,text)=>{
      const el=document.createElement(tag);
      el.className=cls;
      if(text)el.textContent=text;
      return el;
    };
    const makeIcon=path=>{
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      const line=document.createElementNS(svg.namespaceURI,'path');
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      line.setAttribute('d',path);
      svg.append(line);
      return svg;
    };
    if(rail){
      try{if(localStorage.getItem('tc.rail')==='1'&&!document.body.classList.contains('deskCompact'))rail.click()}catch{}
      rail.title=rail.getAttribute('aria-label');
      rail.addEventListener('click',()=>rail.title=rail.getAttribute('aria-label'));
      for(const [key,title] of [['[data-view=overview]','工作空間'],['[data-view=timetable]','學習資源'],['#aiChatTab','工具與系統']]){
        const first=rail.parentElement.querySelector(key);
        if(first)first.before(node('span','tc-section',title));
      }
      rail.parentElement.querySelectorAll('.tab').forEach(tab=>tab.title=tab.textContent.trim());
      const paths=['M3 12a9 9 0 1 0 3-7L3 8m0-6v6h6','M15 3h5v18h-5M3 12h13m-5-5 5 5-5 5','M5 3h14v18H5zM9 8h6M9 13h6','M2 9l10-5 10 5-10 5zM6 12v6l6 3 6-3v-6','M3 12a9 9 0 1 1 9 9M12 6v6l4 2','M6 3l14 9-14 9z'];
      document.querySelectorAll('#view-overview .quick > :is(a,button)').forEach((el,i)=>{
        if(paths[i])el.prepend(makeIcon(paths[i]));
      });
    }
    const button=node('button','tc-launch');
    button.id='tcLauncher';
    button.type='button';
    button.setAttribute('aria-label','搜尋頁面與帳號選單');
    button.setAttribute('aria-haspopup','dialog');
    button.title='搜尋頁面與帳號選單';
    button.append(makeIcon('M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6'),node('span','','搜尋頁面'));
    const dialog=node('dialog','tc-palette');
    dialog.id='tcWorkspace';button.setAttribute('aria-controls',dialog.id);
    dialog.setAttribute('aria-label','工作空間導覽');
    const search=node('input','tc-input');
    search.type='search'; search.placeholder='搜尋頁面或功能';search.autofocus=true;
    search.setAttribute('aria-label',search.placeholder);
    const close=node('button','tc-icon','×');
    close.type='button';close.setAttribute('aria-label','關閉選單');close.onclick=()=>dialog.close();
    const row=node('div','tc-row');
    row.append(search,close);
    const list=node('nav','tc-options');
    const status=node('div','tc-status');
    dialog.append(row,status,list);
    document.body.append(dialog);
    if(rail)host.querySelector('.brand').after(button);
    else if(document.body.dataset.section==='files'){
      button.querySelector('span').textContent='搜尋頁面';
      document.querySelector('.sidebar .nav').prepend(button);
    }else host.append(button);
    if(rail){
      const tools=node('div','tc-tools');
      const shortcut=(label,path,href,action)=>{
        const trigger=node(href?'a':'button','tc-icon');
        trigger.title=label;
        trigger.setAttribute('aria-label',label);
        trigger.append(makeIcon(path));
        if(href)trigger.href=href;
        else{trigger.type='button';trigger.onclick=action}
        tools.append(trigger);
      };
      shortcut('通知設定','M4 17h16l-2-4V9a6 6 0 0 0-12 0v4zM10 21h4','/admin/notifications');
      shortcut('切換深淺主題','M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10',null,()=>{
        const prefs=window.TronclassAppSettings;
        prefs.set({theme:prefs.resolvedTheme()==='dark'?'light':'dark'});
      });
      shortcut('帳號與系統狀態','M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a8 5 0 0 1 16 0v2',null,()=>button.click());
      button.after(tools);
    }
    const routes=[
      ['管理總覽','#overview'],['帳號管理','#accounts'],['點名監控','#rollcall'],
      ['雷達點名','/radar',true],['課表','/timetable'],['作業截止','/homework'],
      ['教材雲端硬碟','/files'],['學校公告','/bulletins'],['學分狀態','/credits'],
      ['AI 對話','/ai'],['點名排程','/detection-schedule'],['系統維護','#maintenance',true],
      ['通知設定','/notifications'],['設定','/settings']
    ];
    function render(){
      const term=search.value.trim().toLowerCase();
      list.replaceChildren();
      const add=(label,href,fn)=>{
        if(!label.toLowerCase().includes(term))return;
        const item=node(href?'a':'button','tc-option',label);
        if(href)item.href=href;
        else item.type='button';
        item.onclick=()=>{dialog.close();if(fn)fn()};
        list.append(item);
      };
      for(const [title,path,admin] of routes){
        if(admin && root.dataset.admin!=='1')continue;
        const local=rail && path.startsWith('#') && rail.parentElement.querySelector('[data-view="'+path.slice(1)+'"]');
        if(local && (local.hidden||local.disabled||local.style.display==='none'&&admin))continue;
        if(local)add(title,null,()=>local.click());
        else add(title,'/admin'+path);
      }
      const settings=window.TronclassAppSettings;
      if(settings){
        const target=settings.resolvedTheme()==='dark'?'light':'dark';
        add(target==='light'?'切換淺色模式':'切換深色模式',null,()=>settings.set({theme:target}));
      }
      const logout=document.getElementById('logoutBtn');
      if(logout)add('登出',null,()=>logout.click());
      if(!list.children.length)list.append(node('p','tc-empty','沒有符合的功能'));
    }
    button.onclick=()=>{
      search.value='';
      status.textContent=[root.dataset.account,document.querySelector('#rollcallLiveStatus .label')?.textContent,rail&&document.getElementById('lastUpdated')?.textContent].filter(Boolean).join(' · ');
      render();dialog.showModal();search.focus();
    };
    search.oninput=render;
    search.onkeydown=e=>{
      if(e.key==='Escape'){e.preventDefault();dialog.close();return}
      if(e.key==='ArrowDown'){e.preventDefault();list.querySelector('.tc-option')?.focus()}
      if(e.key==='Enter')list.querySelector('.tc-option')?.click();
    };
    dialog.onclick=e=>{
      if(e.target!==dialog)return;
      const r=dialog.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
    };
    document.addEventListener('keydown',e=>{
      if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.target.closest('input,textarea,select,[contenteditable],dialog')&&!document.querySelector('dialog[open],.modal.visible,.modal-backdrop.visible')){
        e.preventDefault();button.click();
      }
    });
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>setTimeout(install,0));
  else install();
})();
