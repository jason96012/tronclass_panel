/* ══════════════════════════════════════════════════════════════════════════
   裝置管理 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/devices.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('devices', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/devices → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'devices';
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


let data=null;
async function parse(res){let body={};try{body=await res.json()}catch(_){}if(res.status===401||res.status===403){if(res.status===401){location.replace('/admin');throw new Error('登入已失效')}}if(!res.ok)throw new Error(body.error||body.message||('HTTP '+res.status));return body}
function api(path,opts){return fetch(path,Object.assign({credentials:'same-origin',cache:'no-store'},opts||{})).then(parse)}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function fmt(ts){if(!ts)return '-';const d=new Date(ts*1000);return d.getFullYear()+'/'+(d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')}
function ago(ts,now){if(!ts)return '-';let s=Math.max(0,(now||Math.floor(Date.now()/1000))-ts);if(s<60)return '剛剛';if(s<3600)return Math.floor(s/60)+' 分鐘前';if(s<86400)return Math.floor(s/3600)+' 小時前';return Math.floor(s/86400)+' 天前'}
function iconFor(os){return /iphone|ipad|android/i.test(os)?'手':/windows|mac|linux|chrome/i.test(os)?'電':'？'}
function setMsg(t,ok){const m=q('message');m.textContent=t||'';m.className='message '+(t?(ok?'good':'bad'):'')}
function render(){
  const root=q('list');root.replaceChildren();
  const list=(data&&data.sessions)||[],now=(data&&data.server_time)||Math.floor(Date.now()/1000);
  q('statCount').textContent=String(list.length);
  const others=list.filter(s=>!s.current).length;
  q('statSub').textContent=others?('其中 '+others+' 個是其他裝置'):'只有目前這台裝置';
  q('revokeOthersBtn').disabled=others===0;
  if(!list.length){root.appendChild(el('div','empty','目前沒有任何有效登入。'));return}
  list.forEach(s=>{
    const row=el('div','dev'+(s.current?' current':''));
    row.appendChild(el('div','icon',iconFor(s.os)));
    const body=el('div');
    const title=el('b',null,(s.os||'未知裝置')+' · '+(s.browser||'未知瀏覽器'));
    if(s.current)title.appendChild(el('span','tag cur','目前裝置'));
    if(s.access_expired)title.appendChild(el('span','tag warn','待重新驗證'));
    if(s.is_viewer)title.appendChild(el('span','tag soft','檢視者'));
    body.appendChild(title);
    const meta=el('div','meta');
    meta.appendChild(document.createTextNode('IP：'+(s.ip||'-')+'　最近活動：'+ago(s.last_seen_at,now)+'（'+fmt(s.last_seen_at)+'）'));
    meta.appendChild(document.createElement('br'));
    meta.appendChild(document.createTextNode('登入時間：'+fmt(s.created_at)+'　7 天未使用將於 '+fmt(s.refresh_expires_at)+' 失效'));
    if(s.user_agent){meta.appendChild(document.createElement('br'));const ua=el('span',null,s.user_agent);ua.style.opacity='.7';ua.style.fontSize='12px';meta.appendChild(ua)}
    else if(!s.ip){meta.appendChild(document.createElement('br'));const note=el('span',null,'此登入建立於裝置管理功能啟用之前，下次在該裝置操作時會自動補上裝置與 IP 資訊。');note.style.opacity='.7';note.style.fontSize='12px';meta.appendChild(note)}
    body.appendChild(meta);
    row.appendChild(body);
    const act=el('div','act');
    if(!s.current){const b=el('button','button danger','登出此裝置');b.type='button';b.addEventListener('click',()=>revoke(s.id,b));act.appendChild(b)}
    else{const b=el('span','tag soft','要登出此裝置請用右上角登出');act.appendChild(b)}
    row.appendChild(act);
    root.appendChild(row);
  });
}
async function load(){
  try{data=await api('/admin/api/devices');render();setMsg('')}
  catch(e){setMsg(e.message||'讀取失敗',false)}
}
async function revoke(id,btn){
  if(!await askOwnConfirm('確定要登出這台裝置？它下次操作時必須重新登入。'))return;
  if(btn)btn.disabled=true;
  try{await api('/admin/api/devices/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id})});setMsg('已登出該裝置',true);await load()}
  catch(e){setMsg(e.message||'登出失敗',false);if(btn)btn.disabled=false}
}
q('revokeOthersBtn').addEventListener('click',async()=>{
  if(!await askOwnConfirm('確定要登出「其他所有裝置」？只有目前這台會保留登入。'))return;
  q('revokeOthersBtn').disabled=true;
  try{const r=await api('/admin/api/devices/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({all_others:true})});setMsg('已登出其他 '+(r.revoked||0)+' 個裝置',true);await load()}
  catch(e){setMsg(e.message||'操作失敗',false);q('revokeOthersBtn').disabled=false}
});
q('refreshBtn').addEventListener('click',load);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});
load();


    activePage = {
      dirty() { return false; },
      leave() {},
      dispose() {
        disposed = true;
        closePendingConfirm();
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
    createPage({ root: region, route: null, signal: controller.signal, standalone: true });
    window.addEventListener('pagehide', () => controller.abort(), { once: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', standaloneBoot, { once: true });
  } else {
    standaloneBoot();
  }
})();
