/* ══════════════════════════════════════════════════════════════════════════
   休息日與寒暑假 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/rest-days.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('rest-days', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/rest-days → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'rest-days';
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

const DOW=['一','二','三','四','五','六','日'];
let data=null, dayMap=new Map(), monthKeys=[], monthOffset=0;

async function parse(res){let body={};try{body=await res.json()}catch(_){}if(res.status===401||res.status===403){location.replace('/admin');throw new Error('登入已失效')}if(!res.ok)throw new Error(body.error||('HTTP '+res.status));return body}
function api(path,opts){return fetch(path,Object.assign({credentials:'same-origin',cache:'no-store'},opts||{})).then(parse)}
let selected=null;
/* REST_DAY_RANGE_V1 */
let rangeMode=false, rangeStart=null, rangeEnd=null, selectedEnd=null;
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function pd(s){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s||'');return m?new Date(Number(m[1]),Number(m[2])-1,Number(m[3])):null}
function fmtDate(s){const d=pd(s);if(!d)return s||'-';return (d.getMonth()+1)+'/'+d.getDate()+'（'+DOW[(d.getDay()+6)%7]+'）'}
function fmtLong(s){const d=pd(s);if(!d)return s||'-';return d.getFullYear()+'/'+(d.getMonth()+1)+'/'+d.getDate()+'（週'+DOW[(d.getDay()+6)%7]+'）'}
function daysBetween(a,b){const x=pd(a),y=pd(b);if(!x||!y)return null;return Math.round((y-x)/86400000)}
function reasonClass(r){return r==='週末'?'weekend':r==='國定假日'?'holiday':(r==='暑假'||r==='寒假')?'break':r==='自訂假日'?'extra':r==='停課期間'?'closed':''}

function renderToday(){
  const st=q('todayState'),sub=q('todaySub');
  q('todayDate').textContent=fmtLong(data.today);
  st.className='state '+(data.today_reason?'rest':'work');
  st.querySelector('span').textContent=data.today_reason?('今天是'+data.today_reason+'，不自動輪詢'):'上課日，自動偵測運作中';
  if(data.today_reason){
    const n=data.next_working_day, gap=n?daysBetween(data.today,n):null;
    sub.textContent=n?('下一個上課日：'+fmtLong(n)+(gap!=null?('，還有 '+gap+' 天'):'')+'，當天 00:00 起自動恢復。需要時可在 Dashboard 按「立即檢查」。'):'120 天內找不到上課日，請檢查 config/holidays.json。';
  }else{
    sub.textContent='今天依課表偵測排程與 provider 時段正常輪詢；到了週末、國定假日或寒暑假會自動暫停。';
  }
}

function renderRules(){
  const rules=[
    ['workdays（強制上課）','列在 config/holidays.json workdays 內 → 一律視為上課日，直接結束判定。'],
    ['自訂假日','列在 extra 內 → 休息日（校慶、颱風假）。'],
    ['週末','週六、週日 → 休息日。'],
    ['國定假日','內建 2026–2027 年行政院公告放假日（含補假）→ 休息日。'],
    ['寒暑假／停課期間','內建淡江寒暑假區間，或 breaks 內的自訂區間 → 休息日；區間結束後的第一個上課日恢復。'],
    ['以上皆非','上課日 → 交給課表偵測排程（07:00–19:00）與 provider 時段決定輪詢頻率。']
  ];
  const root=q('ruleSteps');root.replaceChildren();
  rules.forEach((r,i)=>{const s=el('div','step');s.appendChild(el('div','n',i+1));const t=el('div');t.appendChild(el('b',null,r[0]));t.appendChild(el('div','meta',r[1]));s.appendChild(t);root.appendChild(s)});
}

function renderBreaks(){
  const root=q('breakList');root.replaceChildren();
  const list=data.breaks||[];
  if(!list.length){root.appendChild(el('div','empty-box','目前沒有任何寒暑假／停課區間（可能已用 disable_builtin_breaks 關閉）。'));return}
  list.forEach(b=>{
    const row=el('div','row');
    const left=el('div');
    const title=el('b');title.textContent=b.name+' ';const tg=el('span','tag '+(b.builtin?'break':'closed'),b.builtin?'內建':'自訂');title.appendChild(tg);left.appendChild(title);
    const total=daysBetween(b.from,b.to);
    left.appendChild(el('div','meta',fmtLong(b.from)+' ～ '+fmtLong(b.to)+(total!=null?('，共 '+(total+1)+' 天'):'')));
    const right=el('div','right');
    right.appendChild(el('div','meta','恢復偵測'));
    right.appendChild(el('b',null,b.resume?fmtLong(b.resume):'-'));
    const today=data.today;
    if(today>=b.from&&today<=b.to){right.appendChild(el('span','tag break','進行中'))}
    else if(today<b.from){const g=daysBetween(today,b.from);right.appendChild(el('span','tag soft',g!=null?(g+' 天後開始'):'尚未開始'))}
    else right.appendChild(el('span','tag soft','已結束'));
    row.append(left,right);root.appendChild(row);
  });
}

function renderHolidays(){
  const root=q('holidayCols');root.replaceChildren();
  const list=data.holidays||[];q('holidayCount').textContent=list.length+' 天';
  const byYear=new Map();list.forEach(h=>{const y=(h.date||'').slice(0,4);if(!byYear.has(y))byYear.set(y,[]);byYear.get(y).push(h)});
  Array.from(byYear.keys()).sort().forEach(y=>{
    const col=el('div');col.appendChild(el('h3',null,y+' 年（民國 '+(Number(y)-1911)+' 年）'));
    const hl=el('div','hlist');
    byYear.get(y).forEach(h=>{const it=el('div','hitem'+(h.date<data.today?' past':''));it.appendChild(el('span','d',fmtDate(h.date)));it.appendChild(el('span',null,h.name));hl.appendChild(it)});
    col.appendChild(hl);root.appendChild(col);
  });
}

function renderOverrides(){
  const o=data.overrides||{};
  const st=q('overrideState');st.textContent=o.loaded?'已載入':'未建立（使用內建）';st.className='tag '+(o.loaded?'work':'soft');
  const fill=(id,arr,cls)=>{const box=q(id);box.replaceChildren();if(!arr||!arr.length){box.appendChild(el('span','meta','（無）'));return}arr.forEach(d=>box.appendChild(el('span','chip'+(cls?' '+cls:''),fmtLong(d))))};
  fill('ovExtra',o.extra);fill('ovWorkdays',o.workdays);
  q('ovDisable').textContent=o.disable_builtin_breaks?'true（已關閉內建寒暑假）':'false（使用內建寒暑假）';
  q('ovReload').textContent='每 '+Math.round((data.reload_interval_secs||300)/60)+' 分鐘自動重讀，改完不用重啟';
  q('ovSample').textContent='// '+(o.file||'config/holidays.json')+'（範例）\n'+JSON.stringify({extra:['2026-11-20'],workdays:['2026-04-06'],breaks:[{from:'2027-06-28',to:'2027-09-12',name:'暑假'}],disable_builtin_breaks:false},null,2);
}

function buildDayMap(){
  dayMap=new Map();const keys=new Set();
  (data.days||[]).forEach(r=>{dayMap.set(r[0],{reason:r[1],label:r[2]});keys.add(r[0].slice(0,7))});
  monthKeys=Array.from(keys).sort();
  const cur=data.today.slice(0,7);const idx=monthKeys.indexOf(cur);monthOffset=idx>=0?idx:0;
}
function visibleCount(){return window.matchMedia('(max-width:820px)').matches?1:window.matchMedia('(max-width:1100px)').matches?2:3}
function renderMonth(key){
  const y=Number(key.slice(0,4)),m=Number(key.slice(5,7));
  const box=el('div','month');
  const h=el('h3');h.appendChild(el('span',null,y+' 年 '+m+' 月'));
  const first=new Date(y,m-1,1),days=new Date(y,m,0).getDate();
  let rest=0;for(let d=1;d<=days;d++){const k=key+'-'+String(d).padStart(2,'0');const info=dayMap.get(k);if(info&&info.reason)rest++}
  h.appendChild(el('small',null,'上課 '+(days-rest)+' 天／休 '+rest+' 天'));box.appendChild(h);
  const dow=el('div','dow');DOW.forEach(x=>dow.appendChild(el('span',null,x)));box.appendChild(dow);
  const grid=el('div','days');
  const lead=(first.getDay()+6)%7;for(let i=0;i<lead;i++)grid.appendChild(el('div','day spacer'));
  for(let d=1;d<=days;d++){
    const k=key+'-'+String(d).padStart(2,'0');const info=dayMap.get(k)||{};
    const wd=(new Date(y,m-1,d).getDay()+6)%7;
    let cls='day';
    if(info.reason)cls+=' '+reasonClass(info.reason);
    else if((data.overrides&&data.overrides.workdays||[]).indexOf(k)>=0)cls+=' work';
    if(k===data.today)cls+=' today';
    if(k===selected)cls+=' selected';
    if(rangeMode&&rangeStart){const lo=rangeEnd?(rangeStart<rangeEnd?rangeStart:rangeEnd):rangeStart,hi=rangeEnd?(rangeStart<rangeEnd?rangeEnd:rangeStart):rangeStart;if(k>=lo&&k<=hi)cls+=' in-range';if(k===lo)cls+=' range-start';if(k===hi)cls+=' range-end'}
    const c=el('div',cls,d);
    c.title=k+'（週'+DOW[wd]+'）'+(info.reason?('：'+info.reason+(info.label?('・'+info.label):'')):'：上課日');
    if(data.can_edit){c.dataset.date=k;c.setAttribute('role','button');c.tabIndex=0}
    grid.appendChild(c);
  }
  box.appendChild(grid);return box;
}
/* REST_DAY_EDIT_V1 */
function isExtra(k){return ((data.overrides&&data.overrides.extra)||[]).indexOf(k)>=0}
function isWorkday(k){return ((data.overrides&&data.overrides.workdays)||[]).indexOf(k)>=0}
/* REST_DAY_RANGE_V1：範圍模式下第一次點＝起點、第二次點＝終點（自動排序），然後開面板一次套用 */
function rangeBounds(){if(!rangeStart)return null;const a=rangeStart,b=rangeEnd||rangeStart;return a<=b?[a,b]:[b,a]}
function renderRangeBar(){
  const bar=q('rangeBar');bar.classList.toggle('show',!!(data&&data.can_edit));
  q('rangeToggle').classList.toggle('on',rangeMode);q('rangeToggle').setAttribute('aria-pressed',rangeMode?'true':'false');
  const b=rangeBounds();
  q('rangeReset').hidden=!(rangeMode&&b);
  if(!rangeMode)q('rangeText').textContent='關閉：點一天就編輯那一天';
  else if(!b)q('rangeText').textContent='開啟：先點起始日，再點結束日';
  else if(!rangeEnd)q('rangeText').textContent='起始 '+fmtDate(b[0])+'，再點結束日';
  else q('rangeText').textContent=fmtDate(b[0])+' → '+fmtDate(b[1])+'（共 '+(daysBetween(b[0],b[1])+1)+' 天）';
}
function pickDay(k){
  if(!data||!data.can_edit)return;
  if(!rangeMode){openSheet(k);return}
  if(!rangeStart||rangeEnd){rangeStart=k;rangeEnd=null;renderCalendar();return}
  rangeEnd=k;renderCalendar();
  const b=rangeBounds();
  if(daysBetween(b[0],b[1])+1>366){q('message').className='message bad';q('message').textContent='一次最多只能套用 366 天，請縮小範圍。';rangeStart=k;rangeEnd=null;renderCalendar();return}
  openSheet(b[0],b[1]);
}
function openSheet(k,kEnd){
  if(!data||!data.can_edit)return;
  const isRange=!!(kEnd&&kEnd!==k);
  selected=k;selectedEnd=isRange?kEnd:null;renderCalendar();
  const info=dayMap.get(k)||{};const d=pd(k);
  if(isRange){
    const n=daysBetween(k,kEnd)+1;
    q('sheetTitle').textContent=fmtLong(k)+' → '+fmtLong(kEnd);
    let ex=0,wk=0,rest=0;for(let i=0;i<n;i++){const dd=new Date(pd(k).getTime()+i*86400000);const kk=dd.getFullYear()+'-'+String(dd.getMonth()+1).padStart(2,'0')+'-'+String(dd.getDate()).padStart(2,'0');if(isExtra(kk))ex++;if(isWorkday(kk))wk++;const inf=dayMap.get(kk);if(inf&&inf.reason)rest++}
    q('sheetMeta').textContent='共 '+n+' 天：目前 '+rest+' 天休息、'+(n-rest)+' 天上課；已有自訂 '+(ex+wk)+' 天（不用上課 '+ex+'、強制上課 '+wk+'）。套用會覆蓋範圍內所有自訂。';
    const now=q('sheetNow');now.textContent='範圍套用';now.className='tag soft';
    q('optRest').disabled=false;q('optWork').disabled=false;q('optClear').disabled=(ex+wk)===0;
    q('sheetMsg').className='msg';q('sheetMsg').textContent=(k<data.today)?'範圍包含過去日期，過去部分只影響紀錄與月曆顯示。':'';
    q('daySheet').classList.add('open');
    return;
  }
  q('sheetTitle').textContent=fmtLong(k);
  q('sheetMeta').textContent=info.reason?('目前判定：'+info.reason+(info.label?('・'+info.label):'')+'，當天不自動輪詢'):'目前判定：上課日，正常自動輪詢';
  const now=q('sheetNow');
  if(isExtra(k)){now.textContent='自訂：不用上課';now.className='tag extra'}
  else if(isWorkday(k)){now.textContent='自訂：強制上課';now.className='tag work'}
  else{now.textContent='無自訂（內建判定）';now.className='tag soft'}
  q('optRest').disabled=isExtra(k);
  q('optWork').disabled=isWorkday(k);
  q('optClear').disabled=!isExtra(k)&&!isWorkday(k);
  q('sheetMsg').className='msg';q('sheetMsg').textContent=(d&&k<data.today)?'這是過去的日期，修改只影響紀錄與月曆顯示。':'';
  q('daySheet').classList.add('open');
}
function closeSheet(){q('daySheet').classList.remove('open');selected=null;selectedEnd=null;if(data)renderCalendar()}
async function applyOverride(mode){
  if(!selected)return;
  const btns=[q('optRest'),q('optWork'),q('optClear')];btns.forEach(b=>b.disabled=true);
  q('sheetMsg').className='msg';q('sheetMsg').textContent='儲存中…';
  const k=selected, kEnd=selectedEnd, keepOffset=monthOffset;
  try{
    const body={date:k,mode:mode};if(kEnd)body.end_date=kEnd;/* REST_DAY_RANGE_V1 */
    const r=await api('/admin/api/rest-days',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    data=await api('/admin/api/rest-days');
    buildDayMap();monthOffset=keepOffset;
    if(kEnd){rangeStart=null;rangeEnd=null}
    renderToday();renderBreaks();renderOverrides();renderCalendar();
    q('sheetMsg').className='msg good';q('sheetMsg').textContent=(r&&r.message)||'已儲存';
    q('message').className='message good';q('message').textContent=(kEnd?(fmtLong(k)+' → '+fmtLong(kEnd)):fmtLong(k))+'：'+((r&&r.message)||'已儲存');
    setTimeout(()=>{if(selected===k)closeSheet()},700);
  }catch(e){
    q('sheetMsg').className='msg bad';q('sheetMsg').textContent=e.message||'儲存失敗';
    btns.forEach(b=>b.disabled=false);
  }
}
function renderCalendar(){
  const root=q('months');root.replaceChildren();
  root.classList.toggle('can-edit',!!(data&&data.can_edit));
  q('editHint').textContent=data&&data.can_edit?'點任一天可設為「不用上課」或「強制上課」，儲存後立即寫入 config/holidays.json 並套用到所有帳號。':'需要管理員權限才能在此新增或移除休息日。';
  if(!monthKeys.length){root.appendChild(el('div','empty-box','沒有月曆資料'));return}
  const n=visibleCount();
  if(monthOffset>monthKeys.length-n)monthOffset=Math.max(0,monthKeys.length-n);
  const slice=monthKeys.slice(monthOffset,monthOffset+n);
  slice.forEach(k=>root.appendChild(renderMonth(k)));
  const a=slice[0],b=slice[slice.length-1];
  q('pagerLabel').textContent=a===b?(a.slice(0,4)+' 年 '+Number(a.slice(5))+' 月'):(a.slice(0,4)+'/'+Number(a.slice(5))+' – '+b.slice(0,4)+'/'+Number(b.slice(5)));
  q('prevMonth').disabled=monthOffset<=0;q('nextMonth').disabled=monthOffset+n>=monthKeys.length;
  renderRangeBar();
}

async function boot(){
  q('message').className='message';q('message').textContent='讀取中…';
  try{
    data=await api('/admin/api/rest-days');
    renderToday();renderRules();renderBreaks();renderHolidays();renderOverrides();buildDayMap();renderCalendar();
    q('serverTime').textContent='伺服器時間：'+(data.server_time||'-')+'｜每次載入即時重新計算';
    q('message').textContent='';
  }catch(e){q('message').className='message bad';q('message').textContent=e.message||'讀取失敗'}
}
/* REST_DAY_EDIT_V1：事件委派（CSP 不允許 inline handler） */
q('months').addEventListener('click',ev=>{const t=ev.target.closest('.day[data-date]');if(t)pickDay(t.dataset.date)});
q('months').addEventListener('keydown',ev=>{if(ev.key!=='Enter'&&ev.key!==' ')return;const t=ev.target.closest('.day[data-date]');if(t){ev.preventDefault();pickDay(t.dataset.date)}});
/* REST_DAY_RANGE_V1 */
q('rangeToggle').addEventListener('click',()=>{rangeMode=!rangeMode;rangeStart=null;rangeEnd=null;if(data)renderCalendar()});
q('rangeReset').addEventListener('click',()=>{rangeStart=null;rangeEnd=null;if(data)renderCalendar()});
q('optRest').addEventListener('click',()=>applyOverride('rest'));
q('optWork').addEventListener('click',()=>applyOverride('work'));
q('optClear').addEventListener('click',()=>applyOverride('clear'));
q('sheetClose').addEventListener('click',closeSheet);
q('daySheet').addEventListener('click',ev=>{if(ev.target===q('daySheet'))closeSheet()});
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&q('daySheet').classList.contains('open'))closeSheet()});
q('prevMonth').addEventListener('click',()=>{monthOffset=Math.max(0,monthOffset-visibleCount());renderCalendar()});
q('nextMonth').addEventListener('click',()=>{monthOffset=monthOffset+visibleCount();renderCalendar()});
let lastCount=visibleCount();window.addEventListener('resize',()=>{const c=visibleCount();if(c!==lastCount){lastCount=c;if(data)renderCalendar()}});
boot();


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
