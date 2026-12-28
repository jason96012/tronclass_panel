/* ══════════════════════════════════════════════════════════════════════════
   更新時間 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/update-times.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('update-times', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/update-times → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'update-times';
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
    function clearLifecycle() {
      /* PAGE_TIMER_CLEANUP_V1：update-times 每 30 秒自動重讀，
         離開頁面必須停掉，否則會留在背景持續打 API。 */
      try { if (timer) { clearInterval(timer); timer = null; } } catch { /* ignore */ }
    }

let data=null,timer=null;
async function parse(res){let body={};try{body=await res.json()}catch(_){}if(res.status===401){location.replace('/admin?next=%2Fadmin%2Fupdate-times');throw new Error('登入已失效')}if(!res.ok)throw new Error(body.error||body.message||('HTTP '+res.status));return body}
function api(path){return fetch(path,{credentials:'same-origin',cache:'no-store'}).then(parse)}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function pad(n){return String(n).padStart(2,'0')}
function fmt(ts){if(!ts)return '-';const d=new Date(ts*1000);return d.getFullYear()+'/'+pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds())}
function fmtShort(ts){if(!ts)return '-';const d=new Date(ts*1000),n=new Date();const same=d.toDateString()===n.toDateString();return (same?'今天 ':(pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '))+pad(d.getHours())+':'+pad(d.getMinutes())}
function ago(ts,now){if(!ts)return '尚未執行';let s=Math.max(0,now-ts);if(s<45)return '剛剛';if(s<90)return '1 分鐘內';if(s<3600)return Math.floor(s/60)+' 分鐘前';if(s<86400)return Math.floor(s/3600)+' 小時 '+Math.floor((s%3600)/60)+' 分前';return Math.floor(s/86400)+' 天 '+Math.floor((s%86400)/3600)+' 小時前'}
function interval(sec){if(!sec)return '-';if(sec%86400===0)return (sec/86400)+' 天';if(sec%3600===0)return (sec/3600)+' 小時';if(sec%60===0)return (sec/60)+' 分鐘';return sec+' 秒'}
/* 新鮮度：ok_at 在 2× 間隔內＝正常；2–6×＝略逾期；更久＝逾期；失敗時間晚於成功＝失敗 */
function grade(okAt,errAt,intervalSecs,now){
  if(!okAt&&!errAt)return 'idle';
  if(errAt&&errAt>okAt)return 'bad';
  if(!intervalSecs)return 'ok';
  const age=now-okAt;
  if(age<=intervalSecs*2)return 'ok';
  if(age<=intervalSecs*6)return 'warn';
  return 'bad';
}
const gradeLabel={ok:'正常',warn:'略逾期',bad:'逾期／失敗',idle:'尚未執行',pause:'休息中',off:'未啟用'};
function pill(g){return el('span','pill '+g,gradeLabel[g]||g)}
/* 統一的「時間格」：粗體相對時間＋絕對時間＋（成功說明）＋（失敗訊息） */
function cell(stamp,intervalSecs,now,opts){
  opts=opts||{};
  const okAt=stamp?(stamp.ok_at||0):0,errAt=stamp?(stamp.error_at||0):0;
  const g=opts.forceGrade||grade(okAt,errAt,intervalSecs,now);
  const box=el('div');
  const line=el('div');line.appendChild(el('span','ago',okAt?ago(okAt,now):(opts.emptyText||'尚未執行')));line.appendChild(document.createTextNode(' '));line.appendChild(pill(g));box.appendChild(line);
  if(okAt)box.appendChild(el('span','abs',fmt(okAt)));
  if(stamp&&stamp.ok_detail)box.appendChild(el('span','detail',stamp.ok_detail));
  if(errAt&&errAt>=okAt){box.appendChild(el('span','err','最近失敗 '+fmtShort(errAt)+(stamp.error?'：'+stamp.error:'')))}
  return box;
}
function renderSched(){
  const list=data.schedulers||[],now=data.server_time;
  const tb=q('schedTable').tBodies[0];tb.replaceChildren();
  const cards=q('schedCards');cards.replaceChildren();
  list.forEach(s=>{
    const st=s.stamp||{};const g=grade(st.ok_at,st.error_at,s.interval_secs,now);
    /* 表格 */
    const tr=el('tr');
    const name=el('td','name');name.appendChild(el('b',null,s.label));name.appendChild(el('i',null,s.hint||''));tr.appendChild(name);
    const t1=el('td');if(st.ok_at){t1.appendChild(el('div','ago',ago(st.ok_at,now)));t1.appendChild(el('span','abs',fmt(st.ok_at)));if(st.ok_detail)t1.appendChild(el('span','detail',st.ok_detail))}else t1.appendChild(el('span','detail','尚未執行'));tr.appendChild(t1);
    tr.appendChild(el('td',null,interval(s.interval_secs)));
    const t3=el('td');t3.appendChild(pill(g));tr.appendChild(t3);
    const t4=el('td');if(st.error_at){t4.appendChild(el('div','ago',ago(st.error_at,now)));t4.appendChild(el('span','abs',fmt(st.error_at)));if(st.error)t4.appendChild(el('span','err',st.error))}else t4.appendChild(el('span','detail','無'));tr.appendChild(t4);
    tb.appendChild(tr);
    /* 卡片 */
    const c=el('div','mcard');const h=el('div','head');const hb=el('div');hb.appendChild(el('b',null,s.label));hb.appendChild(el('i',null,s.hint||''));h.appendChild(hb);h.appendChild(pill(g));c.appendChild(h);
    c.appendChild(mrow('最後成功',cellPlain(st.ok_at,now,st.ok_detail)));
    c.appendChild(mrow('預期間隔',el('span',null,interval(s.interval_secs))));
    if(st.error_at)c.appendChild(mrow('最近失敗',cellPlain(st.error_at,now,st.error,true)));
    cards.appendChild(c);
  });
  if(!list.length){cards.appendChild(el('div','empty','沒有排程器資料'))}
}
function cellPlain(ts,now,detail,isErr){const b=el('div');if(ts){b.appendChild(el('div','ago',ago(ts,now)));b.appendChild(el('span','abs',fmt(ts)));if(detail)b.appendChild(el('span',isErr?'err':'detail',detail))}else b.appendChild(el('span','detail','尚未執行'));return b}
function mrow(k,v){const r=el('div','mrow');r.appendChild(el('span','k',k));const vv=el('div','v');vv.appendChild(v);r.appendChild(vv);return r}
function renderAccounts(){
  const list=data.accounts||[],now=data.server_time;
  q('accSub').textContent=list.length?('共 '+list.length+' 個帳號'+(data.is_admin||data.is_viewer?'':'（只顯示你自己的帳號）')):'沒有帳號';
  const tb=q('accTable').tBodies[0];tb.replaceChildren();
  const cards=q('accCards');cards.replaceChildren();
  if(!list.length){cards.appendChild(el('div','empty','沒有帳號資料'));return}
  const bulletinInterval=(data.schedulers||[]).filter(s=>s.kind==='bulletin_poll').map(s=>s.interval_secs)[0]||300;
  const hwInterval=(data.schedulers||[]).filter(s=>s.kind==='homework_prefetch').map(s=>s.interval_secs)[0]||240;
  list.forEach(a=>{
    const title=(a.user_name||a.username||a.account_id)+(a.is_self?'（你）':'');
    const sub=a.account_id+(a.username&&a.username!==a.account_id?' · '+a.username:'')+(a.monitor_running?' · 監控中':' · 監控未執行');
    /* 點名輪詢：只用記憶體時間；monitor 沒跑時顯示 idle 而非 bad */
    /* 課外時段輪詢間隔最長可到 60 分鐘（detection_schedule outside_interval），
       以 3600 秒當寬容值避免上課以外的時間整排變紅；休息日／夜間則直接標「休息中」。 */
    const paused=!!data.poll_pause_reason;
    const pollStamp={ok_at:a.rollcall_poll_at,error_at:0,ok_detail:paused?('休息中：'+data.poll_pause_reason):''};
    const pollGrade=!a.monitor_running?'off':(paused?'pause':null);
    const pollTol=Math.max(a.rollcall_poll_interval_secs||60,3600);
    const pollCell=()=>cell(pollStamp,pollTol,now,{forceGrade:pollGrade,emptyText:a.monitor_running?'尚未輪詢':'監控未執行'});
    /* 作業：取 update_times 與 SQLite 快照較新者 */
    const hw=Object.assign({},a.homework||{});if((a.homework_snapshot_at||0)>(hw.ok_at||0)){hw.ok_at=a.homework_snapshot_at;hw.ok_detail=hw.ok_detail||'快照'}
    const hwCell=()=>cell(hw,hwInterval,now,{emptyText:'尚無資料'});
    const buCell=()=>cell(a.bulletins,bulletinInterval,now,{emptyText:'尚無資料'});
    const tt=a.timetable_sync;const ttStamp=tt?{ok_at:tt.last_success_at,ok_detail:tt.last_summary,error_at:(tt.consecutive_failures>0?tt.last_attempt_at:0),error:tt.last_error}:null;
    const ttCell=()=>cell(ttStamp,86400,now,{forceGrade:(tt&&tt.enabled)?null:'off',emptyText:(tt&&tt.enabled)?'尚未同步':'未開啟自動同步'});
    /* 晨間摘要一天一次（grade 以 2× 間隔為正常）：平日 18h → 36h 內正常；
       週六／日／一（週末不發）放寬到 2 天 → 4 天內正常。 */
    const dow=new Date(now*1000).getDay();
    const dgTol=(dow===0||dow===6||dow===1)?2*86400:18*3600;
    const dgStamp=Object.assign({},a.morning_digest||{});if(a.morning_digest_enabled&&a.morning_digest_time)dgStamp.ok_detail=(dgStamp.ok_detail?dgStamp.ok_detail+' · ':'')+'每日 '+a.morning_digest_time;
    const dgCell=()=>cell(dgStamp,dgTol,now,{forceGrade:a.morning_digest_enabled?null:'off',emptyText:a.morning_digest_enabled?'尚未送出':'未啟用'});
    /* 表格 */
    const tr=el('tr');const name=el('td','name');name.appendChild(el('b',null,title));name.appendChild(el('i',null,sub));tr.appendChild(name);
    [pollCell,hwCell,buCell,ttCell,dgCell].forEach(fn=>{const td=el('td');td.appendChild(fn());tr.appendChild(td)});
    tb.appendChild(tr);
    /* 卡片 */
    const c=el('div','mcard');const h=el('div','head');const hb=el('div');hb.appendChild(el('b',null,title));hb.appendChild(el('i',null,sub));h.appendChild(hb);c.appendChild(h);
    c.appendChild(mrow('點名輪詢',pollCell()));c.appendChild(mrow('作業清單',hwCell()));c.appendChild(mrow('課程公告',buCell()));c.appendChild(mrow('課表自動同步',ttCell()));c.appendChild(mrow('晨間摘要',dgCell()));
    cards.appendChild(c);
  });
}
function renderTop(){
  const now=data.server_time;
  q('statStarted').textContent=fmtShort(data.started_at);
  q('statStartedSub').textContent='已運作 '+ago(data.started_at,now).replace('前','');
  q('statNow').textContent=fmt(now).slice(11);
  q('statNowSub').textContent=fmt(now).slice(0,10)+' · 每 30 秒自動更新';
}
function render(){renderTop();renderSched();renderAccounts()}
function setMsg(t,bad){const m=q('message');m.textContent=t||'';m.className='message'+(bad?' bad':'')}
async function load(){
  const btn=q('refreshBtn');btn.disabled=true;
  try{data=await api('/admin/api/update-times');render();setMsg('')}
  catch(e){setMsg(e.message||'讀取失敗',true)}
  finally{btn.disabled=false}
}
function schedule(){if(timer)clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)load()},30000)}
q('refreshBtn').addEventListener('click',load);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});
load();schedule();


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
