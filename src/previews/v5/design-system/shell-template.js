export const shellMarkup = `
<div class="ambient" aria-hidden="true"><i></i><i></i><i></i></div>
<div class="shell" id="shell">
 <aside class="rail" id="sidebar">
  <div class="brand"><span class="mark" data-icon="brand"></span><span class="label"><strong data-tc-brand></strong><small data-tc-brand-context></small></span></div>
  <nav aria-label="主要導覽" id="navigation"></nav>
  <div class="rail-bottom"><button id="collapse" class="nav-item" type="button" title="收合側欄" aria-label="收合側欄" aria-expanded="true" aria-controls="sidebar"><span data-icon="sidebar"></span><span class="label">收合側欄</span></button></div>
 </aside>
 <div class="stage">
  <header class="top">
   <div class="breadcrumb"><button class="icon-button mobile-menu" type="button" id="openNav" aria-label="開啟導覽" data-icon="menu"></button><span data-tc-breadcrumb></span><span aria-hidden="true">/</span><strong data-tc-page-title></strong><span class="mobile-brand" data-tc-mobile-brand></span></div>
   <div class="utilities">
    <span class="health" id="health"></span>
    <div class="theme" role="group" aria-label="顯示主題">
     <button class="icon-button" type="button" data-theme-choice="light" aria-pressed="true" title="淺色模式" aria-label="淺色模式" data-icon="sun"></button>
     <button class="icon-button" type="button" data-theme-choice="dark" aria-pressed="false" title="深色模式" aria-label="深色模式" data-icon="moon"></button>
    </div>
    <details class="preview-controls"><summary class="icon-button" aria-label="外觀設定" title="外觀設定" data-icon="gear"></summary><div class="pop"><strong data-tc-control-title></strong><span data-tc-controls></span><label class="scenario">背景光暈<select id="ambientMode"><option value="off">關閉</option><option value="subtle">極淡</option><option value="soft">柔和</option></select></label><label><input type="checkbox" id="motion"> 暫停背景動畫</label></div></details>
    <details id="profile"><summary class="icon-button" aria-label="使用者選單"><span class="avatar">TC</span></summary><div class="pop"><strong data-tc-profile></strong></div></details>
   </div>
  </header>
<div data-tc-content></div>
 </div>
</div>
<dialog class="drawer" id="drawer" aria-labelledby="drawerTitle"><div class="section-head"><h2 id="drawerTitle"></h2><button class="icon-button" type="button" data-close="drawer" aria-label="關閉導覽" data-icon="close"></button></div><nav aria-label="手機導覽" id="drawerNav"></nav></dialog>
<div id="toast" class="toast" role="status"></div>
`;
