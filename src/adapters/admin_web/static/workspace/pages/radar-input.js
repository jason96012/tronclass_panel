/* ══════════════════════════════════════════════════════════════════════════
   雷達設定 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/radar-input.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('radar-input', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/radar-input → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'radar-input';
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
    let disposed = false;
    function clearLifecycle() {
      tc6Timers.forEach((id) => window.clearInterval(id));
      tc6Timers.length = 0;
    }


  var state={provider:'',providers:[],live:[],history:[],coords:[],effective:[],busy:false,geo:null};
  function txt(el,text,cls){if(!el)return;el.textContent=text==null?'':text;if(cls!==undefined)el.className=cls}
  function api(path,opts){
    return fetch(path,Object.assign({credentials:'same-origin',cache:'no-store'},opts||{})).then(function(res){
      return res.json().catch(function(){return {}}).then(function(body){
        if(!res.ok){var e=new Error((body&&body.error)||('HTTP '+res.status));e.status=res.status;throw e}
        return body;
      });
    });
  }
  function say(el,text,kind){txt(el,text,kind?('msgs '+kind):'msgs')}
  function fmtTime(ts){
    if(!ts)return '—';
    var d=new Date(ts*1000),p=function(n){return (n<10?'0':'')+n};
    return (d.getMonth()+1)+'/'+d.getDate()+' '+p(d.getHours())+':'+p(d.getMinutes());
  }
  /* MISSING_FIELD_GUARD_V1（Phase 4.2.1）：缺值／非數字顯示「—」，不印 NaN。 */
  function isNum(v){return v!==null&&v!==undefined&&v!==''&&isFinite(Number(v))}
  function fmtCoord(lat,lon){return (isNum(lat)&&isNum(lon))?(Number(lat).toFixed(6)+', '+Number(lon).toFixed(6)):'—'}
  function fmtId(id){return (id===null||id===undefined||id==='')?'—':('#'+id)}
  function fmtSecs(total){
    total=Math.max(0,Math.floor(total||0));
    var m=Math.floor(total/60),s=total%60;
    return m>0?(m+':'+(s<10?'0':'')+s):(s+' 秒');
  }
  function parseCoordText(text){
    var parts=String(text||'').replace(/[，、]/g,',').replace(/[()（）]/g,' ').split(/[\s,]+/).filter(Boolean);
    return parts.map(Number);
  }
  function readFields(){
    var latRaw=q('latInput').value.trim(),lonRaw=q('lonInput').value.trim();
    var both=[latRaw,lonRaw].filter(function(v){return v!==''});
    var lat=NaN,lon=NaN;
    if(both.length===2){lat=Number(latRaw);lon=Number(lonRaw)}
    else if(both.length===1){var p=parseCoordText(both[0]);if(p.length===2){lat=p[0];lon=p[1]}}
    return {latitude:lat,longitude:lon};
  }
  function validate(lat,lon){
    if(!isFinite(lat)||!isFinite(lon))return '請輸入緯度與經度（例如 25.037300 與 121.431500）';
    if(lat<-90||lat>90)return '緯度必須在 -90 ～ 90 之間';
    if(lon<-180||lon>180)return '經度必須在 -180 ～ 180 之間';
    if(lat===0&&lon===0)return '座標 (0, 0) 幾乎一定是沒拿到位置，請重新確認';
    return '';
  }
  function fillCoords(lat,lon){
    q('latInput').value=Number(lat).toFixed(6);
    q('lonInput').value=Number(lon).toFixed(6);
  }

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function fillProviders(){
    var sel=q('providerSelect'),old=state.provider;
    sel.replaceChildren();
    state.providers.forEach(function(name){
      var o=document.createElement('option');o.value=name;o.textContent=name;sel.appendChild(o);
    });
    if(old&&state.providers.indexOf(old)>=0)sel.value=old;
    else if(state.providers.length)sel.value=state.providers[0];
  }
  function renderChips(){
    var box=q('coordChips');box.replaceChildren();
    var list=state.coords.length?state.coords:state.effective;
    if(!list.length){var s=document.createElement('span');s.className='hint';s.textContent='（這個 provider 目前沒有設定座標）';box.appendChild(s);return}
    var label=document.createElement('span');label.className='hint';label.style.alignSelf='center';
    label.textContent=state.coords.length?'面板設定：':'生效座標：';
    box.appendChild(label);
    list.slice(0,12).forEach(function(pair,i){
      var b=document.createElement('button');b.type='button';
      b.textContent=(i+1)+'. '+fmtCoord(pair[0],pair[1]);
      b.addEventListener('click',function(){fillCoords(pair[0],pair[1])});
      box.appendChild(b);
    });
  }
  function renderLive(){
    var list=q('liveList');list.replaceChildren();
    txt(q('liveBadge'),state.live.length+' 場');
    if(!state.live.length){
      var e=document.createElement('div');e.className='empty';
      e.textContent='目前沒有等待中的雷達點名。點名一發生、面板註冊輸入頁之後就會出現在這裡。';
      list.appendChild(e);return;
    }
    state.live.forEach(function(entry){
      var item=document.createElement('div');item.className='item';

      var top=document.createElement('div');top.className='top';
      var b=document.createElement('b');b.textContent=entry.course_name||('點名 '+entry.rollcall_id);
      top.appendChild(b);
      var badge=document.createElement('span');
      var pending=Number(entry.pending_count||0);
      badge.className='badge '+(pending===0?'ready':'warn');
      badge.textContent=pending===0?'已點到':'等待中';
      top.appendChild(badge);
      var left=document.createElement('span');left.className='badge config';
      left.textContent='剩 '+fmtSecs(entry.expires_in_secs);
      top.appendChild(left);
      item.appendChild(top);

      var meta=document.createElement('div');meta.className='meta';
      meta.textContent='點名 ID '+fmtId(entry.rollcall_id)+'｜已點到 '+Number(entry.completed_count||0)+'／'+Number(entry.total_count||0)+' 個帳號';
      item.appendChild(meta);
      if(entry.submitted_point){
        var sent=document.createElement('div');sent.className='meta';
        sent.textContent='已送出座標：'+fmtCoord(entry.submitted_point.latitude,entry.submitted_point.longitude)
          +(entry.submitted_point.from_device?'（裝置定位）':'');
        item.appendChild(sent);
      }
      if(entry.last_error){
        var err=document.createElement('div');err.className='meta bad';
        err.textContent='上次結果：'+entry.last_error;
        item.appendChild(err);
      }

      var ops=document.createElement('div');ops.className='ops';
      var use=document.createElement('button');use.type='button';use.className='secondary';
      use.textContent='帶入已送出座標';
      use.disabled=!entry.submitted_point;
      use.addEventListener('click',function(){
        if(!entry.submitted_point)return;
        fillCoords(entry.submitted_point.latitude,entry.submitted_point.longitude);
        say(q('pageMsg'),'已帶入「'+(entry.course_name||entry.rollcall_id)+'」的座標，按送出即可重送。','info');
      });
      ops.appendChild(use);

      var send=document.createElement('button');send.type='button';
      send.textContent='只送這一場';
      send.addEventListener('click',function(){submit({target:'rollcall',rollcall_id:entry.rollcall_id})});
      ops.appendChild(send);
      item.appendChild(ops);

      list.appendChild(item);
    });
  }
  function renderRollcallOptions(){
    var sel=q('rollcallSelect'),old=sel.value;
    sel.replaceChildren();
    state.live.forEach(function(entry){
      var o=document.createElement('option');
      o.value=String(entry.rollcall_id);
      o.textContent=(entry.course_name||'點名')+'（'+fmtId(entry.rollcall_id)+'・'+Number(entry.pending_count||0)+' 個等待中）';
      sel.appendChild(o);
    });
    if(old&&state.live.some(function(entry){return String(entry.rollcall_id)===old}))sel.value=old;
  }
  function renderHistory(){
    var body=q('historyBody'),mobile=q('historyMobile');
    body.replaceChildren();mobile.replaceChildren();
    if(!state.history.length){
      body.appendChild((function(){var tr=document.createElement('tr');var td=document.createElement('td');
        td.colSpan=6;td.className='empty';td.textContent='還沒有從這一頁送出過座標。';tr.appendChild(td);return tr})());
      var e=document.createElement('div');e.className='empty';e.textContent='還沒有從這一頁送出過座標。';mobile.appendChild(e);
      return;
    }
    state.history.slice(0,20).forEach(function(row){
      var tr=document.createElement('tr');
      function cell(text,cls){var td=document.createElement('td');td.textContent=text==null?'':text;if(cls)td.className=cls;tr.appendChild(td);return td}
      cell(fmtTime(row.timestamp),'num');
      cell((row.course_name?row.course_name+'　':'')+fmtId(row.rollcall_id));
      cell(fmtCoord(row.latitude,row.longitude),'num');
      cell(row.from_device?'裝置定位':'手動');
      cell(String(Number(row.delivered_count||0)));
      cell(row.added_to_panel?'已加入':'—');
      body.appendChild(tr);
    });
    state.history.slice(0,5).forEach(function(row){
      var item=document.createElement('div');item.className='item';
      var top=document.createElement('div');top.className='top';
      var b=document.createElement('b');b.textContent=fmtCoord(row.latitude,row.longitude);top.appendChild(b);
      var badge=document.createElement('span');badge.className='badge config';badge.textContent=fmtTime(row.timestamp);top.appendChild(badge);
      item.appendChild(top);
      var meta=document.createElement('div');meta.className='meta';
      meta.textContent=(row.course_name||'—')+(row.rollcall_id?'（#'+row.rollcall_id+'）':'')
        +'｜送出 '+Number(row.delivered_count||0)+' 個帳號'+(row.added_to_panel?'｜已加入面板':'');
      item.appendChild(meta);
      if(row.note){var note=document.createElement('div');note.className='meta';note.textContent=row.note;item.appendChild(note)}
      mobile.appendChild(item);
    });
  }
  function renderAll(){
    fillProviders();renderChips();renderLive();renderRollcallOptions();renderHistory();
    txt(q('statLive'),String(state.live.length));
    txt(q('statAccounts'),String(state.live.reduce(function(sum,entry){return sum+Number(entry.pending_count||0)},0)));
    txt(q('sourceBadge'),state.coords.length?'面板已設定 '+state.coords.length+' 組座標':'沿用設定檔的座標','badge '+(state.coords.length?'ready':'config'));
    txt(q('submitHint'),state.live.length?('目前有 '+state.live.length+' 場點名在等座標'):'目前沒有等待中的點名（也可以勾選存進面板）');
  }

  // ── 讀取 ────────────────────────────────────────────────────────────────
  async function load(provider){
    say(q('pageMsg'),'讀取中…','info');
    try{
      var path='/admin/api/radar/input';
      if(provider)path+='?provider='+encodeURIComponent(provider);
      var body=await api(path);
      state.providers=body.providers||[];
      state.provider=body.provider||'';
      state.coords=Array.isArray(body.known_coords)?body.known_coords:[];
      state.effective=Array.isArray(body.effective_coords)?body.effective_coords:[];
      state.live=Array.isArray(body.live)?body.live:[];
      state.history=Array.isArray(body.history)?body.history:[];
      renderAll();
      if(body.hint){say(q('pageMsg'),body.hint,'bad');return}
      say(q('pageMsg'),'', 'info');
      if(!state.live.length&&!state.history.length){
        say(q('pageMsg'),'目前沒有等待中的雷達點名；座標仍可先存進面板設定。','info');
      }
    }catch(e){
      say(q('pageMsg'),'讀取失敗：'+e.message,'bad');
    }
  }

  // ── 送出 ────────────────────────────────────────────────────────────────
  async function submit(overrides){
    if(state.busy)return;
    var opts=overrides||{};
    var target=opts.target||q('targetSelect').value;
    var point=readFields();
    var invalid=validate(point.latitude,point.longitude);
    if(invalid){say(q('pageMsg'),invalid,'bad');return}
    if(!state.provider){say(q('pageMsg'),'請先選擇 provider','bad');return}
    var rollcallId=opts.rollcall_id;
    if(target==='rollcall'){
      rollcallId=rollcallId||Number(q('rollcallSelect').value||0);
      if(!rollcallId){say(q('pageMsg'),'沒有可以指定的點名（目前沒有等待中的點名）','bad');return}
    }
    state.busy=true;
    q('submitBtn').disabled=true;q('saveBarSubmit').disabled=true;
    txt(q('saveBarState'),'送出中…');
    say(q('pageMsg'),'正在送出座標 '+fmtCoord(point.latitude,point.longitude)+'…','info');
    try{
      var body=await api('/admin/api/radar/input',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({
          provider:state.provider,
          latitude:point.latitude,longitude:point.longitude,
          from_device:!!state.geo,
          accuracy:state.geo&&state.geo.accuracy!=null?state.geo.accuracy:null,
          target:target,rollcall_id:rollcallId||null,
          add_to_panel:q('addToPanel').checked
        })
      });
      var good=(body.note||('已送出，共 '+Number(body.delivered_count||0)+' 個帳號'));
      say(q('pageMsg'),good,'good');
      txt(q('saveBarState'),good);
      state.geo=null;
      await load(state.provider);
    }catch(e){
      say(q('pageMsg'),'送出失敗：'+e.message,'bad');
      txt(q('saveBarState'),'送出失敗');
    }finally{
      state.busy=false;
      q('submitBtn').disabled=false;q('saveBarSubmit').disabled=false;
    }
  }

  // ── 事件 ────────────────────────────────────────────────────────────────
  q('providerSelect').addEventListener('change',function(){load(q('providerSelect').value)});
  q('reloadBtn').addEventListener('click',function(){load(state.provider)});
  q('targetSelect').addEventListener('change',function(){
    q('rollcallField').style.display=q('targetSelect').value==='rollcall'?'':'none';
  });
  q('submitBtn').addEventListener('click',function(){submit(null)});
  q('saveBarSubmit').addEventListener('click',function(){submit(null)});
  [q('latInput'),q('lonInput')].forEach(function(el){
    el.addEventListener('keydown',function(ev){if(ev.key==='Enter')submit(null)});
    el.addEventListener('paste',function(ev){
      var text=(ev.clipboardData||window.clipboardData).getData('text')||'';
      var parts=parseCoordText(text);
      if(parts.length===2&&parts.every(function(v){return isFinite(v)})){
        ev.preventDefault();fillCoords(parts[0],parts[1]);
      }
    });
  });
  q('locateBtn').addEventListener('click',function(){
    if(typeof navigator.geolocation==='undefined'){
      say(q('pageMsg'),'這個瀏覽器不支援定位，請直接輸入座標','bad');return;
    }
    say(q('pageMsg'),'正在取得位置…（瀏覽器可能會詢問權限）','info');
    navigator.geolocation.getCurrentPosition(function(position){
      state.geo={accuracy:position.coords.accuracy};
      fillCoords(position.coords.latitude,position.coords.longitude);
      var acc=position.coords.accuracy==null?'':('（±'+Math.round(position.coords.accuracy)+' 公尺）');
      say(q('pageMsg'),'已取得目前位置'+acc+'，按「送出座標」送出。','good');
    },function(error){
      var message='取得位置失敗';
      if(error&&error.code===1)message='你拒絕了定位權限（可在瀏覽器設定重新允許）';
      else if(error&&error.code===2)message='目前拿不到位置（訊號或系統定位服務）';
      else if(error&&error.code===3)message='取得位置逾時';
      say(q('pageMsg'),message+'，請直接輸入座標','bad');
    },{enableHighAccuracy:true,timeout:15000,maximumAge:60000});
  });

  if(typeof navigator.geolocation==='undefined'){
    txt(q('geoNote'),'此瀏覽器不支援定位，請直接輸入座標');
  }else{
    txt(q('geoNote'),'定位需要 HTTPS；面板已啟用。');
  }
  q('rollcallField').style.display='none';
  load('');
  // 手機版每 30 秒自動更新等待中的點名（電腦版手動重整）。
  tc6SetInterval(function(){
    if(window.matchMedia&&window.matchMedia('(max-width:820px)').matches&&!state.busy)load(state.provider);
  },30000);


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
