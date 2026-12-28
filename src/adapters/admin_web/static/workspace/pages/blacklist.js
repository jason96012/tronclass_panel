/* ══════════════════════════════════════════════════════════════════════════
   IP 黑名單 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/blacklist.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('blacklist', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/blacklist → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'blacklist';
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

    function esc(value){return String(value==null?'':value).replace(/[&<>"']/g,function(ch){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]})}
    function token(){return''}
    // BLACKLIST_UX_V1（fix58）：已封鎖的 IP（來自上方那張表）——「最近登入失敗」
    // 據此不再顯示「加入黑名單」按鈕。伺服器也會回 blocked 旗標，兩者取聯集。
    var blockedIps={};
    var recentItems=[];
    var loading=false;
    // BLACKLIST_LIST_COLLAPSE_V1：三份清單各自的「展開／收合」狀態，以及完整
    // 資料快取（展開/收合時直接用快取重畫，不必重新打 API）。
    var expanded={blacklist:false,recent:false,geoRequests:false,hostingBlocks:false};
    var blacklistItems=[];
    var hostingBlockItems=[];
    var geoRequestItems=[];
    var geoRequestsMuted=false;
    function showMoreControl(key,total,shownCount){
      if(total<=5)return'';
      var isExpanded=!!expanded[key];
      var label=isExpanded?'顯示較少':('顯示更多（還有 '+(total-shownCount)+' 筆）');
      return '<div class="show-more-row"><button type="button" class="show-more" data-show-more="'+key+'">'+label+'</button></div>';
    }
    function toast(message,bad){
      var el=q('blToast');
      if(!el){el=document.createElement('div');el.id='blToast';el.className='toast';ownLayer.appendChild(el)}
      el.textContent=message;
      el.className='toast show'+(bad?' bad':'');
      clearTimeout(el._t);
      el._t=setTimeout(function(){el.className='toast'},2600);
    }
    // 複製 IP：手機上要貼到別的地方（防火牆、回報）時特別好用。
    // 沒有 clipboard API（或非 https）時退回 textarea + execCommand。
    function copyIp(ip){
      var done=function(){toast('已複製 '+ip)};
      var fallback=function(){
        var ta=document.createElement('textarea');ta.value=ip;ta.setAttribute('readonly','');
        ta.style.cssText='position:fixed;left:-9999px';ownLayer.appendChild(ta);
        ta.select();try{document.execCommand('copy');done()}catch(_){toast('無法複製，請長按選取',true)}
        document.body.removeChild(ta);
      };
      if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(ip).then(done,fallback);return}
      fallback();
    }
    function api(path,options){
      var u=new URL(path,location.origin); // F-03: token removed
      return fetch(u.pathname+u.search,Object.assign({credentials:'same-origin',cache:'no-store'},options||{})).then(function(res){return res.json().catch(function(){return {}}).then(function(body){if(res.status===401||res.status===403){location.replace('/admin');throw new Error('未授權')}if(!res.ok)throw new Error(body.error||('HTTP '+res.status));return body})})
    }
    function render(rows){
      blacklistItems=rows;
      blockedIps={};
      rows.forEach(function(row){if(row.ip)blockedIps[String(row.ip).trim()]=true});
      q('summary').textContent=rows.length+' 個 IP';
      if(!rows.length){
        q('content').innerHTML='<div class="empty">目前沒有黑名單 IP。</div>';
        renderRecent(recentItems);   // 黑名單變了 → 下方那張表的按鈕狀態要跟著更新
        return;
      }
      var visible=expanded.blacklist?rows:rows.slice(0,5);
      q('content').innerHTML='<table><thead><tr><th>IP</th><th>位置</th><th>封鎖時間</th><th>操作者</th><th>封鎖原因</th><th>失敗次數</th><th>操作</th></tr></thead><tbody>'+visible.map(function(row){
        var failures=Number(row.failure_count||0);var failureLabel=failures>0?failures+' 次':'-';
        var ip=String(row.ip||'');
        return '<tr>'
          +'<td class="ip" data-label="IP 位址"><span class="ip-cell">'+esc(ip)+'<button class="copy-ip" type="button" data-copy="'+esc(ip)+'" title="複製 IP">複製</button></span></td>'
          +'<td class="location" data-label="位置">'+esc(row.location||'未知位置')+'</td>'
          +'<td data-label="封鎖時間">'+esc(row.blocked_time||'-')+'</td>'
          +'<td data-label="操作者">'+esc(row.blocked_by||'-')+'</td>'
          +'<td data-label="封鎖原因">'+esc(row.reason||'未提供')+'</td>'
          +'<td data-label="失敗次數">'+esc(failureLabel)+'</td>'
          +'<td data-label="操作"><button class="danger" type="button" data-unblock="'+esc(ip)+'">解除封鎖</button></td>'
          +'</tr>'}).join('')+'</tbody></table>'+showMoreControl('blacklist',rows.length,visible.length);
      renderRecent(recentItems);   // 同上：讓「已封鎖」標籤即時反映
    }
    function load(){
      q('content').innerHTML='<div class="empty">載入中...</div>';
      return api('/admin/api/blacklist').then(function(body){render(body.items||[])})
        .catch(function(error){q('summary').textContent='';q('content').innerHTML='<div class="error">'+esc(error.message||error)+'</div>'});
    }
    // BLACKLIST_UX_V1（fix58）：原本前端自己用 isFailure() 過濾失敗事件——判斷規則
    // 已經搬到後端（admin_blacklist_recent_logins_handler），前端只負責顯示，
    // 避免同一套規則在兩個地方各寫一份（也少下載全站活動事件）。
    function fmtTime(value){if(!value)return'-';if(typeof value==='string'&&!/^\\d+(?:\\.\\d+)?$/.test(value))return value;var n=Number(value),d=new Date(n<1e11?n*1000:n);return isNaN(d.getTime())?String(value):d.toLocaleString('zh-TW',{hour12:false})}
    function renderRecent(items){
      var rows=(items||[]).slice(0,100);
      recentItems=rows;
      // 「一鍵封鎖」只針對：有 IP、且還沒被封鎖的列（去重後才顯示數量）。
      var pending=[];
      rows.forEach(function(row){var ip=String(row.ip||'').trim();if(ip&&ip!=='-'&&!(blockedIps[ip]||row.blocked)&&pending.indexOf(ip)<0)pending.push(ip)});
      var btn=q('blockAll');
      if(btn){btn.disabled=!pending.length;btn.textContent=pending.length?('一鍵封鎖未封鎖的 IP（'+pending.length+'）'):'一鍵封鎖未封鎖的 IP'}
      q('recentSummary').textContent=rows.length+' 筆';
      if(!rows.length){q('recentContent').innerHTML='<div class="empty">目前沒有登入失敗紀錄。</div>';return}
      var visible=expanded.recent?rows:rows.slice(0,5);
      q('recentContent').innerHTML='<div class="recent-table-wrap"><table class="recent-table"><thead><tr><th>時間</th><th>帳號</th><th>IP 位址</th><th>裝置</th><th>位置</th><th>結果</th><th>操作</th></tr></thead><tbody>'+visible.map(function(row){
        var account=row.account||row.account_id||row.actor||'未知帳號';
        var ip=String(row.ip||'-').trim()||'-';
        var location=row.location||'未知位置';
        var device=row.device||'未記錄';
        var isBlocked=ip!=='-'&&!!(blockedIps[ip]||row.blocked);
        // 已經在黑名單裡的 IP：只給狀態標籤，不再給「加入黑名單」按鈕
        // （同一個畫面上方的表已經有「解除封鎖」，避免按了只得到「已在名單中」）。
        var action=ip==='-'?'<span class="muted">無 IP</span>'
          :(isBlocked?'<span class="tag done" title="這個 IP 已在黑名單中">已封鎖 ✓</span>'
          :'<button class="danger" type="button" data-block-ip="'+esc(ip)+'">加入黑名單</button>');
        return '<tr>'
          +'<td data-label="時間">'+esc(row.time||fmtTime(row.timestamp))+'</td>'
          +'<td class="account" data-label="帳號">'+esc(account)+'</td>'
          +'<td class="ip" data-label="IP 位址">'+esc(ip)+'</td>'
          +'<td class="muted" data-label="裝置">'+esc(device)+'</td>'
          +'<td class="location" data-label="位置">'+esc(location)+'</td>'
          +'<td class="failure" data-label="結果">登入失敗</td>'
          +'<td class="action-cell" data-label="操作">'+action+'</td>'
          +'</tr>'}).join('')+'</tbody></table></div>'+showMoreControl('recent',rows.length,visible.length);
    }
    function loadRecent(){
      q('recentContent').innerHTML='<div class="empty">載入中...</div>';
      // BLACKLIST_UX_V1（fix58）：改用黑名單專用端點——它會附上位置（伺服器查 geoip，
      // 24 小時快取）、裝置（User-Agent 摘要）以及「是否已封鎖」。
      return api('/admin/api/blacklist/recent-logins?limit=300')
        .then(function(body){renderRecent(body.items||[])})
        .catch(function(error){q('recentSummary').textContent='';q('recentContent').innerHTML='<div class="error">'+esc(error.message||error)+'</div>'});
    }
    // HOSTING_IP_RECENT_BLOCKS_V1：「最近被雲端／VPS機房 IP 擋下」——資料來自
    // 伺服器記憶體裡的環狀緩衝區（見 hosting_ip 模組文件），純展示用途。
    function renderHostingBlocks(items){
      var rows=(items||[]).slice(0,200);
      hostingBlockItems=rows;
      q('hostingBlocksSummary').textContent=rows.length+' 筆';
      if(!rows.length){q('hostingBlocksContent').innerHTML='<div class="empty">目前還沒有攔到雲端／VPS機房 IP（或開關未開啟）。</div>';return}
      var visible=expanded.hostingBlocks?rows:rows.slice(0,5);
      q('hostingBlocksContent').innerHTML='<div class="recent-table-wrap"><table class="recent-table"><thead><tr><th>時間</th><th>IP 位址</th><th>路徑</th><th>判定來源</th></tr></thead><tbody>'+visible.map(function(row){
        return '<tr>'
          +'<td data-label="時間">'+esc(row.time||fmtTime(row.timestamp))+'</td>'
          +'<td class="ip" data-label="IP 位址"><span class="ip-cell">'+esc(row.ip||'-')+'<button class="copy-ip" type="button" data-copy="'+esc(row.ip||'')+'" title="複製 IP">複製</button></span></td>'
          +'<td class="muted" data-label="路徑">'+esc(row.path||'-')+'</td>'
          +'<td class="location" data-label="判定來源">'+esc(row.source||'未知來源')+'</td>'
          +'</tr>'}).join('')+'</tbody></table></div>'+showMoreControl('hostingBlocks',rows.length,visible.length);
    }
    function loadHostingBlocks(){
      return api('/admin/api/hosting-restrict/recent-blocks?limit=200')
        .then(function(body){renderHostingBlocks(body.items||[])})
        .catch(function(error){q('hostingBlocksSummary').textContent='';q('hostingBlocksContent').innerHTML='<div class="error">'+esc(error.message||error)+'</div>'});
    }
    function loadAll(){
      var btn=q('reload');
      if(loading)return;
      loading=true;
      if(btn){btn.disabled=true;btn.textContent='更新中…'}
      var done=function(){loading=false;if(btn){btn.disabled=false;btn.textContent='重新整理'}};
      // 四支 API 平行抓；黑名單先回來就先畫（下方表格的按鈕狀態會跟著更新）。
      Promise.all([load(),loadRecent(),loadGeoRequests(),loadHostingBlocks(),loadFingerprints()]).then(done,done);
    }
    // ADMIN_GEO_RESTRICT_V1：僅限台灣 IP 存取開關。
    var geoBusy=false;
    function renderGeoState(enabled,homeCountries){
      var stateEl=q('geoState');
      stateEl.textContent=enabled?'已開啟':'已關閉';
      stateEl.className='summary state '+(enabled?'on':'off');
      q('geoToggle').checked=!!enabled;
      var list=(homeCountries&&homeCountries.length)?homeCountries.join('、'):'TW';
      q('geoHint').textContent='開啟時，非本國（目前設定：'+list+'）的 IP 連進 /admin 會直接看到拒絕存取頁面；公開分享連結、搜尋引擎、第三方登入串接端點不受影響。查不出 IP 所在國家時（服務逾時等）一律放行，不會因此把整個台灣鎖在外面。';
    }
    function loadGeoRestrict(){
      return api('/admin/api/geo-restrict').then(function(body){renderGeoState(!!body.enabled,body.home_countries)})
        .catch(function(error){q('geoState').textContent='載入失敗';toast(error.message||String(error),true)});
    }
    q('geoToggle').addEventListener('change',async function(){
      if(geoBusy){return}
      var target=q('geoToggle');
      var next=target.checked;
      // 開啟是比較容易「把自己也鎖在外面」的方向，多一道確認；關閉則直接生效。
      if(next&&!await askOwnConfirm('確定開啟「僅限台灣 IP 存取」？\n\n開啟後，非本國 IP（含你自己若人在國外）將無法連進管理後台。若不確定自己目前的連線位置，建議先用其他方式測試過再開啟。')){
        target.checked=!next;
        return;
      }
      geoBusy=true;
      target.disabled=true;
      api('/admin/api/geo-restrict/set',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:next})})
        .then(function(body){toast(next?'已開啟「僅限台灣 IP 存取」':'已關閉「僅限台灣 IP 存取」');renderGeoState(!!body.enabled)})
        .catch(function(error){target.checked=!next;toast(error.message||String(error),true)})
        .then(function(){geoBusy=false;target.disabled=false});
    });
    // HOSTING_IP_BLOCK_V1：封鎖雲端／VPS機房 IP 開關，與上面「僅限台灣 IP」
    // 開關同一種寫法，只是另一支 API、沒有「本國清單」這個概念。
    var hostingBusy=false;
    function renderHostingState(enabled){
      var stateEl=q('hostingState');
      stateEl.textContent=enabled?'已開啟':'已關閉';
      stateEl.className='summary state '+(enabled?'on':'off');
      q('hostingToggle').checked=!!enabled;
    }
    function loadHostingRestrict(){
      return api('/admin/api/hosting-restrict').then(function(body){renderHostingState(!!body.enabled)})
        .catch(function(error){q('hostingState').textContent='載入失敗';toast(error.message||String(error),true)});
    }
    q('hostingToggle').addEventListener('change',async function(){
      if(hostingBusy){return}
      var target=q('hostingToggle');
      var next=target.checked;
      if(next&&!await askOwnConfirm('確定開啟「封鎖雲端／VPS機房 IP」？\n\n開啟後，全站（不限 /admin）會擋下判定為雲端主機／VPS 出口的連線。誤擋時可用「聯絡管理員」申請暫時放行，與「僅限台灣 IP」共用同一套放行流程。')){
        target.checked=!next;
        return;
      }
      hostingBusy=true;
      target.disabled=true;
      api('/admin/api/hosting-restrict/set',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:next})})
        .then(function(body){toast(next?'已開啟「封鎖雲端／VPS機房 IP」':'已關閉「封鎖雲端／VPS機房 IP」');renderHostingState(!!body.enabled)})
        .catch(function(error){target.checked=!next;toast(error.message||String(error),true)})
        .then(function(){hostingBusy=false;target.disabled=false});
    });
    // ADMIN_GEO_RESTRICT_V1：待處理的國外存取申請（Discord 按鈕的網頁版備援）。
    var geoRequestBusy=false;
    function renderGeoRequests(items,muted){
      var rows=items||[];
      geoRequestItems=rows;
      geoRequestsMuted=!!muted;
      q('geoRequestsSummary').textContent=rows.length+' 筆待處理'+(muted?'（通知已暫停）':'');
      var clearBtn=q('geoRequestsClearAll');
      if(clearBtn)clearBtn.disabled=!rows.length;
      var hint=q('geoRequestsMutedHint');
      if(hint)hint.hidden=!muted;
      if(!rows.length){q('geoRequestsContent').innerHTML='<div class="empty">目前沒有待處理的國外存取申請。</div>';return}
      var visible=expanded.geoRequests?rows:rows.slice(0,5);
      q('geoRequestsContent').innerHTML='<div class="recent-table-wrap"><table class="recent-table"><thead><tr><th>時間</th><th>IP 位址</th><th>位置</th><th>想前往</th><th>操作</th></tr></thead><tbody>'+visible.map(function(row){
        var ip=String(row.ip||'-');
        return '<tr>'
          +'<td data-label="時間">'+esc(row.requested_time||'-')+'</td>'
          +'<td class="ip" data-label="IP 位址">'+esc(ip)+'</td>'
          +'<td class="location" data-label="位置">'+esc(row.location||'未知位置')+'</td>'
          +'<td class="muted" data-label="想前往">'+esc(row.path||'/admin')+'</td>'
          +'<td class="action-cell" data-label="操作">'
            +'<button class="primary" type="button" data-geo-approve="'+esc(row.id)+'">暫時放行</button> '
            +'<button type="button" data-geo-dismiss="'+esc(row.id)+'">忽略</button>'
          +'</td>'
          +'</tr>'}).join('')+'</tbody></table></div>'+showMoreControl('geoRequests',rows.length,visible.length);
    }
    function loadGeoRequests(){
      return api('/admin/api/geo-restrict/requests').then(function(body){renderGeoRequests(body.items||[],!!body.muted)})
        .catch(function(error){q('geoRequestsSummary').textContent='';q('geoRequestsContent').innerHTML='<div class="error">'+esc(error.message||error)+'</div>'});
    }
    q('geoRequestsContent').addEventListener('click',async function(event){
      if(geoRequestBusy)return;
      var approve=event.target.closest('[data-geo-approve]');
      var dismiss=event.target.closest('[data-geo-dismiss]');
      var button=approve||dismiss;
      if(!button)return;
      var id=button.getAttribute(approve?'data-geo-approve':'data-geo-dismiss');
      if(approve&&!await askOwnConfirm('確定暫時放行這個 IP？\n\n放行時間一到會自動恢復限制，不需要手動收回。'))return;
      geoRequestBusy=true;
      button.disabled=true;
      var path=approve?'/admin/api/geo-restrict/requests/approve':'/admin/api/geo-restrict/requests/dismiss';
      api(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id})})
        .then(function(){toast(approve?'已暫時放行':'已忽略這筆申請');return loadGeoRequests()})
        .catch(function(error){toast(error.message||String(error),true)})
        .then(function(){geoRequestBusy=false});
    });
    // GEO_ACCESS_BURST_MUTE_V1：洗版時的「清空並恢復通知」——把目前所有待處理
    // 申請一次標成忽略（維持擋下，不放行任何人）並解除靜音，恢復逐筆通知。
    q('geoRequestsClearAll').addEventListener('click',async function(){
      if(geoRequestBusy)return;
      if(!await askOwnConfirm('確定清空目前所有待處理的國外存取申請？\n\n這些申請會全部被標成「忽略」（維持擋下，不會放行任何人），並重新開始逐筆通知。'))return;
      geoRequestBusy=true;
      var btn=q('geoRequestsClearAll');
      btn.disabled=true;
      api('/admin/api/geo-restrict/requests/clear-all',{method:'POST'})
        .then(function(body){toast('已清空 '+(body.cleared||0)+' 筆，通知已恢復');return loadGeoRequests()})
        .catch(function(error){toast(error.message||String(error),true)})
        .then(function(){geoRequestBusy=false});
    });
    // R-28：指紋封鎖管理（列表、放行 30 天、撤銷放行）。
    var fpBusy=false;
    function fpStateLabel(state){return state==='released'?'已放行':state==='blocked'?'封鎖中':'已到期'}
    function renderFingerprints(items){
      q('fpSummary').textContent=items.length+' 筆';
      if(!items.length){q('fpContent').innerHTML='<div class="empty">目前沒有指紋封鎖紀錄。</div>';return}
      q('fpContent').innerHTML='<table><thead><tr><th>IP 群組</th><th>指紋預覽</th><th>次數</th><th>狀態</th><th>封鎖到期</th><th>放行到期</th><th>操作</th></tr></thead><tbody>'+items.map(function(row){
        var released=row.state==='released';
        var action=released
          ?'<button type="button" data-fp-revoke="'+esc(row.pair)+'">撤銷放行</button>'
          :'<button class="danger" type="button" data-fp-release="'+esc(row.pair)+'">放行 30 天</button>';
        return '<tr>'
          +'<td data-label="IP 群組">'+esc(row.ip_group||'-')+'</td>'
          +'<td data-label="指紋預覽">'+esc(row.fingerprint_preview||'-')+'</td>'
          +'<td data-label="次數">'+esc(row.strikes)+'</td>'
          +'<td data-label="狀態">'+esc(fpStateLabel(row.state))+'</td>'
          +'<td data-label="封鎖到期">'+esc(fmtTime(row.blocked_until))+'</td>'
          +'<td data-label="放行到期">'+(released?esc(fmtTime(row.exempt_until)):'-')+'</td>'
          +'<td data-label="操作">'+action+'</td>'
          +'</tr>'}).join('')+'</tbody></table>';
    }
    function loadFingerprints(){
      return api('/admin/api/blacklist/fingerprints').then(function(body){renderFingerprints(body.items||[])})
        .catch(function(error){q('fpSummary').textContent='';q('fpContent').innerHTML='<div class="error">'+esc(error.message||error)+'</div>'});
    }
    q('fpContent').addEventListener('click',async function(event){
      if(fpBusy)return;
      var release=event.target.closest('[data-fp-release]');
      var revoke=event.target.closest('[data-fp-revoke]');
      var button=release||revoke;
      if(!button)return;
      var pair=button.getAttribute(release?'data-fp-release':'data-fp-revoke');
      if(release&&!await askOwnConfirm('確定放行此 IP 群組＋指紋組合 30 天？\n\n期間內此組合不會因指紋被封鎖；到期後恢復指紋規則。'))return;
      if(revoke&&!await askOwnConfirm('確定撤銷放行？\n\n撤銷後此組合再命中指紋規則會重新被封鎖。'))return;
      fpBusy=true;
      button.disabled=true;
      var path=release?'/admin/api/blacklist/fingerprints/release':'/admin/api/blacklist/fingerprints/revoke';
      api(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair:pair})})
        .then(function(){toast(release?'已放行 30 天':'已撤銷放行');return loadFingerprints()})
        .catch(function(error){toast(error.message||String(error),true)})
        .then(function(){fpBusy=false});
    });
    loadGeoRestrict();
    loadHostingRestrict();
    loadGeoRequests();
    loadHostingBlocks();
    loadFingerprints();
    q('reload').addEventListener('click',loadAll);
    // 複製 IP、展開／收合「顯示更多」（三份清單共用同一個委派監聽）。
    document.addEventListener('click',function(event){
      var copy=event.target.closest('[data-copy]');
      if(copy){copyIp(copy.getAttribute('data-copy'));return}
      var showMoreBtn=event.target.closest('[data-show-more]');
      if(showMoreBtn){
        var key=showMoreBtn.getAttribute('data-show-more');
        expanded[key]=!expanded[key];
        if(key==='blacklist')render(blacklistItems);
        else if(key==='recent')renderRecent(recentItems);
        else if(key==='geoRequests')renderGeoRequests(geoRequestItems,geoRequestsMuted);
        else if(key==='hostingBlocks')renderHostingBlocks(hostingBlockItems);
      }
    });
    q('content').addEventListener('click',async function(event){
      var button=event.target.closest('[data-unblock]');if(!button)return;
      var ip=button.getAttribute('data-unblock');
      if(!await askOwnConfirm('確定解除 '+ip+' 的封鎖？'))return;
      button.disabled=true;
      api('/admin/api/blacklist/unblock',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ip:ip})})
        .then(function(){toast('已解除 '+ip+' 的封鎖');return loadAll()})
        .catch(function(error){button.disabled=false;toast(error.message||String(error),true)});
    });
    q('recentContent').addEventListener('click',async function(event){
      var button=event.target.closest('[data-block-ip]');if(!button)return;
      var ip=button.getAttribute('data-block-ip');
      if(!await askOwnConfirm('確定將 IP '+ip+' 加入黑名單？'))return;
      button.disabled=true;
      api('/admin/api/blacklist/block',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ip:ip})})
        .then(function(){toast('已將 '+ip+' 加入黑名單');return loadAll()})
        .catch(function(error){button.disabled=false;toast(error.message||String(error),true)});
    });
    // 一鍵封鎖：把「最近登入失敗」裡還沒封鎖的 IP 一次處理掉（現在得一列一列按）。
    // 一定先列出要封鎖的 IP 讓使用者確認，且一個一個送（後端 API 是單筆語意），
    // 中途失敗會回報還剩幾個沒成功。
    q('blockAll').addEventListener('click',async function(){
      var targets=[];
      recentItems.forEach(function(row){
        var ip=String(row.ip||'').trim();
        if(ip&&ip!=='-'&&!(blockedIps[ip]||row.blocked)&&targets.indexOf(ip)<0)targets.push(ip);
      });
      if(!targets.length)return;
      var head=targets.slice(0,8).join('\n')+(targets.length>8?('\n…以及其他 '+(targets.length-8)+' 個'):'');
      if(!await askOwnConfirm('確定封鎖以下 '+targets.length+' 個 IP？\n\n'+head))return;
      var btn=q('blockAll');
      btn.disabled=true;
      var ok=0,failed=0;
      btn.textContent='封鎖中…（0/'+targets.length+'）';
      var step=function(index){
        if(index>=targets.length){
          loadAll();
          toast(failed?('已封鎖 '+ok+' 個，'+failed+' 個失敗'):('已封鎖 '+ok+' 個 IP'),failed>0);
          return;
        }
        api('/admin/api/blacklist/block',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ip:targets[index]})})
          .then(function(){ok++},function(){failed++})
          .then(function(){btn.textContent='封鎖中…（'+(ok+failed)+'/'+targets.length+'）';step(index+1)});
      };
      step(0);
    });
    loadAll();
  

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
