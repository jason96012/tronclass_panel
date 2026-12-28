/* ══════════════════════════════════════════════════════════════════════════
   學校公告 — App Shell factory（Phase 3.1 遷移）
   --------------------------------------------------------------------------
   * 這個檔案是由 `tools/migrate_shell_page.py` 從 `static/bulletins.html` 內嵌的
     `<script>` 抽出來的，行為與原本逐行相同（只有 document 查詢改成 root 查詢，
     避免與宿主的同名 id／selector 相撞）。
   * 註冊：`TronclassWorkspacePages.register('bulletins', ctx => createPage(ctx))`
     —— factory 名稱在 routes.json，由 navigation.js 以 <script src> 白名單載入。
   * 兩種啟動路徑共用同一份實作：
       1. 被 shell 掛載 → navigation.js 呼叫 createPage(ctx)，ctx.root 是 outlet。
       2. 直接開啟 /admin/bulletins → 本檔在 DOMContentLoaded 後自行啟動。
   * 生命週期：factory 回傳 {dirty, leave, dispose}；listener 一律綁在
     ctx.signal（AbortController）上，dispose 時一次解除。
   ══════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const ROUTE_ID = 'bulletins';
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


  var list=q('list'),countEl=q('count'),filtersEl=q('filters');
  var all=[],activeCourse='',showRead=false,isAdmin=false;
  var NEW_SECS=7*86400;
  var publishBtn=q('publishBtn'),pubForm=q('pubForm');
  function esc(s){var d=document.createElement('div');d.textContent=(s==null?'':String(s));return d.innerHTML;}
  function pick(o,keys){for(var i=0;i<keys.length;i++){var v=o[keys[i]];if(v!=null&&v!==''){if(typeof v==='object'){var n=v.name||v.title||v.text;if(n!=null)return String(n);}return String(v);}}return '';}
  function ts(o){var t=pick(o,['publish_time','published_at','created_at','create_time','updated_at','updated','created','time']);if(!t)return 0;var n=Number(t);if(!isNaN(n)&&n>1e9)return n>1e12?Math.floor(n/1000):n;var d=new Date(t);return isNaN(d.getTime())?0:Math.floor(d.getTime()/1000);}
  function p2(x){return(x<10?'0':'')+x;}
  function fmtDate(t){if(!t)return '';var d=new Date(t*1000);if(isNaN(d))return '';return d.getFullYear()+'/'+p2(d.getMonth()+1)+'/'+p2(d.getDate());}
  function rel(t){if(!t)return '';var now=Math.floor(Date.now()/1000),d=now-t;
    if(d<60)return '剛剛';if(d<3600)return Math.floor(d/60)+' 分鐘前';if(d<86400)return Math.floor(d/3600)+' 小時前';
    if(d<86400*2)return '昨天';if(d<86400*7)return Math.floor(d/86400)+' 天前';return fmtDate(t);}
  function isNew(it){return !!it.ts&&(Math.floor(Date.now()/1000)-it.ts)<=NEW_SECS;}
  function cleanRaw(raw){
    if(!raw)return '';
    var t=String(raw).replace(/\r/g,'');
    t=t.replace(/[ \t]+\n/g,'\n').replace(/\n[ ]+/g,'\n').replace(/\n{3,}/g,'\n\n');
    return t.replace(/^[ \n]+/,'').replace(/[ \n]+$/,'');
  }
  // BULLETIN_TRANSLATE_V3
  // 公告內容是 iClass 的 HTML 片段。要送去翻譯、或在沒有 DOMPurify 時呈現，
  // 都必須先轉成純文字，否則畫面會出現字面的 <p>…</p>。
  // 這裡刻意不用 innerHTML / DOMParser：本頁 CSP 有 require-trusted-types-for，
  // 那些都是 Trusted Types sink，純字串處理才穩。
  var ENTITIES={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' ',ndash:'\u2013',mdash:'\u2014',hellip:'\u2026',middot:'\u00b7',lsquo:'\u2018',rsquo:'\u2019',ldquo:'\u201c',rdquo:'\u201d'};
  function decodeEntities(s){
    if(String(s).indexOf('&')<0)return String(s);
    return String(s).replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g,function(m,e){
      if(e.charAt(0)==='#'){
        var hex=(e.charAt(1)==='x'||e.charAt(1)==='X');
        var cp=hex?parseInt(e.slice(2),16):parseInt(e.slice(1),10);
        if(!isFinite(cp)||cp<=0||cp>0x10FFFF)return m;
        try{return String.fromCodePoint(cp);}catch(err){return m;}
      }
      var k=e.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITIES,k)?ENTITIES[k]:m;
    });
  }
  var TAG_RE=/<\/?[a-zA-Z][^>]*>/g;
  function stripTags(s){
    var t=String(s);
    t=t.replace(/<!--[\s\S]*?-->/g,'');
    t=t.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
    t=t.replace(/<\s*br\s*\/?\s*>/gi,'\n');
    t=t.replace(/<\s*\/?\s*(p|div|li|tr|ul|ol|table|section|article|blockquote|pre|h[1-6]|hr)\b[^>]*>/gi,'\n');
    return t.replace(TAG_RE,'');
  }
  function htmlToPlainText(raw){
    if(raw==null)return '';
    var s=String(raw);
    if(s.indexOf('<')<0&&s.indexOf('&')<0)return cleanRaw(s);
    s=decodeEntities(stripTags(s));
    // 解碼後可能又冒出標籤（&lt;p&gt; 這種二次編碼），再清一輪。
    if(TAG_RE.test(s)){TAG_RE.lastIndex=0;s=stripTags(s);}
    TAG_RE.lastIndex=0;
    return cleanRaw(s.replace(/\u00a0/g,' ').replace(/[ \t]+/g,' ').replace(/[ \t]*\n[ \t]*/g,'\n'));
  }
  function isBlank(n){
    if(n.nodeType===3)return !n.textContent.trim();
    if(n.nodeType===1){var t=n.tagName;if(t==='IMG'||t==='TABLE'||t==='IFRAME'||t==='VIDEO')return false;return !n.textContent.trim()&&!n.querySelector('img,table,iframe,video');}
    return true;
  }
  function setContent(el,raw){
    var cleaned=cleanRaw(raw);
    if(!cleaned){el.style.display='none';return;}
    if(window.DOMPurify&&DOMPurify.sanitize){el.innerHTML=DOMPurify.sanitize(cleaned,{USE_PROFILES:{html:true}});}
    else{
      // 沒有 DOMPurify 時不能直接把原始 HTML 塞進 textContent，
      // 否則使用者會看到字面的 <p>…</p>。
      el.textContent=htmlToPlainText(cleaned);
      el.style.whiteSpace='pre-wrap';
    }
    while(el.firstChild&&isBlank(el.firstChild))el.removeChild(el.firstChild);
    while(el.lastChild&&isBlank(el.lastChild))el.removeChild(el.lastChild);
    if(!el.childNodes.length)el.style.display='none';
  }
  function markRead(key,cb){
    fetch('/admin/api/bulletins/read',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:key})})
      .then(function(r){return r.json().catch(function(){return{};});})
      .then(cb).catch(function(){cb({});});
  }
  // BULLETIN_TRANSLATE_V8：背景 job 輪詢。每個 HTTP 請求都是毫秒級，
  // 反向代理不會再因為「久等」而丟出沒有內容的 502。
  var POLL_MS=600, POLL_MAX=220;   // 約 2 分鐘上限
  function pollTranslate(jobId,total,btn,cardEl,footEl,onDone){
    var tries=0;
    (function tick(){
      tries++;
      if(tries>POLL_MAX){
        btn.disabled=false;btn.textContent='重試翻譯';
        showTranslateError(cardEl,footEl,{error:'翻譯逾時（前端等待超過上限）',status:0,code:'TRANSLATE_POLL_TIMEOUT',trace_id:jobId});
        return;
      }
      getJson('/admin/api/bulletins/translate/status?job='+encodeURIComponent(jobId),function(r){
        if(r.error&&r.state==null){
          btn.disabled=false;btn.textContent='重試翻譯';
          showTranslateError(cardEl,footEl,r);return;
        }
        if(r.state==='running'){
          var n=r.finished||0,t=r.total||total||1;
          btn.textContent='翻譯中… '+n+'/'+t;
          setTimeout(tick,POLL_MS);return;
        }
        btn.disabled=false;
        if(r.state==='failed'||!r.ok){
          btn.textContent='重試翻譯';
          showTranslateError(cardEl,footEl,r);return;
        }
        onDone(r);
      });
    })();
  }
  // BULLETIN_AI_SUMMARY_V1：與翻譯相同的「背景 job + 輪詢」模式，但走 AI 密鑰。
  function pollSummary(jobId,btn,cardEl,footEl,onDone){
    var tries=0;
    (function tick(){
      tries++;
      if(tries>POLL_MAX){
        btn.disabled=false;btn.textContent='重試摘要';
        showSummaryError(cardEl,footEl,{error:'摘要逾時（前端等待超過上限）',status:0,code:'SUMMARY_POLL_TIMEOUT'});
        return;
      }
      getJson('/admin/api/ai/chat/status?job='+encodeURIComponent(jobId),function(r){
        if(r.error&&r.state==null){
          btn.disabled=false;btn.textContent='重試摘要';
          showSummaryError(cardEl,footEl,r);return;
        }
        if(r.state==='running'){setTimeout(tick,POLL_MS);return;}
        btn.disabled=false;
        if(r.state==='failed'||!r.ok){
          btn.textContent='重試摘要';
          showSummaryError(cardEl,footEl,r);return;
        }
        onDone(r);
      });
    })();
  }
  function showSummaryError(cardEl,footEl,r){
    var old=cardEl.querySelector('.smbox');if(old)old.remove();
    var box=document.createElement('div');box.className='smbox';
    var lab=document.createElement('div');lab.className='smlab';lab.textContent='摘要失敗';
    box.appendChild(lab);
    var tx=document.createElement('div');tx.className='smtext';
    tx.textContent=(r.error||'未知錯誤')+(r.code?('（'+r.code+'）'):'');
    box.appendChild(tx);
    cardEl.insertBefore(box,footEl);
  }
  // BULLETIN_TRANSLATE_V6：翻譯失敗時把完整錯誤碼顯示在卡片裡，並可一鍵複製。
  function buildDiagnosticText(r){
    var lines=[];
    lines.push('【公告翻譯失敗診斷】');
    lines.push('時間：'+new Date().toISOString());
    lines.push('訊息：'+(r.error||'(無)'));
    lines.push('HTTP 狀態：'+(r.status||'(無回應)'));
    if(r.code)lines.push('錯誤碼：'+r.code);
    if(r.trace_id)lines.push('trace_id：'+r.trace_id+'（可在 /admin/logs 搜尋）');
    if(r.diagnostics&&r.diagnostics.length){
      lines.push('分段明細：');
      r.diagnostics.forEach(function(d){
        lines.push('  第 '+d.chunk+'/'+d.total+' 段｜'+d.bytes+' bytes｜'+(d.ok?'成功':'失敗')+
          '｜上游狀態 '+(d.status==null?'無':d.status)+'｜重試 '+d.attempts+' 次｜'+d.ms+' ms');
        if(d.error)lines.push('    原因：'+d.error);
        if(d.detail)lines.push('    上游回應：'+d.detail);
      });
    }
    if(r.raw){
      lines.push('原始回應（非 JSON）：');
      lines.push('  '+r.raw.replace(/\n/g,'\n  '));
    }
    lines.push('判讀：'+interpret(r));
    lines.push('頁面：'+location.href);
    lines.push('UA：'+navigator.userAgent);
    return lines.join('\n');
  }
  // BULLETIN_TRANSLATE_V7：把常見情境直接寫成人話，省去來回猜測。
  function interpret(r){
    var raw=String(r.raw||'');
    var cfEdge=/cloudflare|bad gateway|cf-ray/i.test(raw);
    if(r.code==='TRANSLATE_PANIC')return '本服務內部 panic（已攔截）。請到 /admin/logs 以 trace_id 搜尋 panic 詳情。';
    if(r.code==='TRANSLATE_TIMEOUT')return '本服務連得到但上游 Google 超過時間預算未回應（可能被限流）。';
    if(r.code==='TRANSLATE_UPSTREAM_FAILED')return '本服務有回應，是 Google 端失敗；看上面每段的「上游狀態」。';
    if((r.status===502||r.status===504)&&cfEdge)
      return '502/504 由 Cloudflare 邊緣產生，代表本服務在處理這個請求時「沒有吐出任何回應」'+
             '（程序被重啟／OOM、或 cloudflared 與 origin 之間斷線）。'+
             '請先按下方「自我檢測」，再到 /admin/logs 看有沒有「公告翻譯開始」這一行：'+
             '有 → 卡在上游或程序中斷；沒有 → 請求根本沒進到本服務。';
    if(r.status===0)return '請求沒有送達（網路中斷或被瀏覽器阻擋）。';
    return '未分類，請把本診斷全文回報。';
  }
  function runSelfTest(target){
    target.textContent='檢測中…';
    fetch('/admin/api/bulletins/translate/selftest',{credentials:'same-origin',cache:'no-store'})
      .then(function(r){return r.text().then(function(raw){
        var j=null;try{j=JSON.parse(raw);}catch(e){}
        if(r.status===401||r.status===403){target.textContent='自我檢測需要管理員權限。';return;}
        if(!j){target.textContent='自我檢測回應非 JSON（HTTP '+r.status+'）：'+raw.slice(0,300);return;}
        var out=['自我檢測：'+(j.ok?'✅ 有可用引擎':'❌ 全部不可用')];
        (j.engines||[]).forEach(function(e){
          out.push('  '+(e.ok?'✅':'❌')+' '+e.label+
            '｜'+e.elapsed_ms+' ms'+
            (e.status!=null?'｜HTTP '+e.status:'')+
            (e.cooling_before?'｜檢測前處於冷卻':'')+
            (e.ok?('｜樣本：'+e.sample):('｜'+(e.error||''))));
          if(!e.ok&&e.detail)out.push('      '+e.detail);
        });
        if(j.hint)out.push(j.hint);
        target.textContent=out.join('\n');
      });})
      .catch(function(e){target.textContent='自我檢測失敗：'+((e&&e.message)||e);});
  }
  function showTranslateError(cardEl,footEl,r){
    var old=cardEl.querySelector('.transerr');if(old)old.remove();
    var box=document.createElement('div');box.className='transerr';
    var head=document.createElement('div');head.className='transerrhead';
    head.textContent='翻譯失敗 · HTTP '+(r.status||'無回應')+(r.trace_id?(' · trace '+r.trace_id):'');
    box.appendChild(head);
    var msg=document.createElement('div');msg.className='transerrmsg';
    msg.textContent=buildDiagnosticText(r);
    box.appendChild(msg);
    var row=document.createElement('div');row.className='transerrrow';
    var copy=document.createElement('button');copy.type='button';copy.className='readbtn';copy.textContent='複製診斷';
    copy.onclick=function(){
      var t=buildDiagnosticText(r);
      function done(){copy.textContent='已複製 ✓';setTimeout(function(){copy.textContent='複製診斷';},1600);}
      if(navigator.clipboard&&navigator.clipboard.writeText){
        navigator.clipboard.writeText(t).then(done,function(){fallback(t,done);});
      }else{fallback(t,done);}
    };
    function fallback(t,done){
      var ta=document.createElement('textarea');ta.value=t;ta.setAttribute('readonly','');
      ta.style.cssText='position:fixed;left:-9999px';ownLayer.appendChild(ta);
      ta.select();try{document.execCommand('copy');done();}catch(e){}
      document.body.removeChild(ta);
    }
    var selftest=document.createElement('button');selftest.type='button';selftest.className='readbtn';selftest.textContent='自我檢測';
    var stOut=document.createElement('div');stOut.className='transerrmsg';stOut.style.marginTop='6px';
    selftest.onclick=function(){runSelfTest(stOut);};
    var close=document.createElement('button');close.type='button';close.className='readbtn';close.textContent='關閉';
    close.onclick=function(){box.remove();};
    row.appendChild(copy);row.appendChild(selftest);row.appendChild(close);
    box.appendChild(row);box.appendChild(stOut);
    cardEl.insertBefore(box,footEl);
  }
  // ===== BULLETIN_PANEL_V1（fix53）：公告改成作業頁那樣的「面板內開啟」 =====
  // 舊版是 `window.open('/admin/tc-go?kind=bulletin','_blank')`：開新分頁、走面板代理
  // （代理會動到瀏覽器 cookie，fix38 事故的來源），而且代理只能帶到「公告列表」，
  // 看不到是哪一則。
  //
  // 現在跟作業頁（HOMEWORK_DETAIL_V1，fix41 方案 B）同一種顯示方式：
  //   卡片上「📄 內容」→ 面板內彈窗（標題／課程／日期／作者＋完整內容）
  //   同一門課的其他公告放在下方清單，可直接切換，不必關掉再點一次
  //   彈窗底部「✓ 已閱讀」= 舊版行為（標記已讀後卡片淡出）
  //   拿不到 iClass 網址時按鈕直接隱藏（不給一顆按了會壞的按鈕）
  var panel={open:false,key:null,course:''};
  // iClass 公告沒有穩定的單則深連結，因此不提供「在 iClass 開啟」（與舊版一致）。
  // 這裡的常數是為了讓「以後有深連結時只需要改這一行」。
  var BULLETIN_DEEP_LINK='';
  function panelById(k){for(var i=0;i<all.length;i++){if(all[i].key===k)return all[i];}return null;}
  function panelSame(course){
    if(!course)return [];
    return all.filter(function(x){return x.course_name===course;}).sort(function(a,b){return (b.ts||0)-(a.ts||0);});
  }
  function isImgPlaceholder(src){
    src=String(src||'');
    return !src||src.indexOf('data:')===0||src.indexOf('cid:')===0||/^about:|^javascript:/i.test(src);
  }
  function closePanel(){
    var b=q('blPanel');if(!b)return;
    attCloseView();
    b.remove();
    panel.open=false;panel.key=null;panel.course='';
    document.body.style.overflow='';
    document.removeEventListener('keydown',panelEsc);
  }
  function panelEsc(ev){
    if(ev.key!=='Escape')return;
    // BULLETIN_ATTACHMENT_V1（fix55）：正在看附件時，Esc 先回到公告內容。
    if(attView){attCloseView();renderPanel();return;}
    closePanel();
  }
  function togglePanelRead(){
    var it=panelById(panel.key);if(!it)return;
    if(it.read){renderPanel();return;}   // 已讀（含 admin 公告）→ 沒有「取消已讀」的端點，維持原狀
    var btn=q('blpRead');
    if(btn){btn.disabled=true;}
    markRead(it.key,function(){it.read=true;render();renderPanel();});
  }
  function renderPanel(){
    var it=panelById(panel.key);
    if(!it){closePanel();return;}
    var title=q('blpTitle'),meta=q('blpMeta'),
        body=q('blpBody'),host=q('blpHost'),
        sub=q('blpSub'),read=q('blpRead');
    if(!title||!body||!host)return;
    title.textContent=it.title||'(無標題)';
    // BULLETIN_ATTACHMENT_V1（fix55）：正在預覽附件時，同一個面板換成檢視器。
    if(attView){
      host.innerHTML='';
      body.scrollTop=0;
      renderAttViewer(it,host,sub,read);
      return;
    }
    var m=[];
    if(it.course_name)m.push(it.course_name);
    if(it.author)m.push(it.author);
    m.push(it.ts?fmtDate(it.ts):'');
    meta.textContent=m.filter(Boolean).join(' ・ ');
    // PANEL_HOST_V1：只清「內容容器」——清整個 body 會把下方的
    // 「同一門課的其他公告」清單（blpSub）一起清掉，切換公告後清單就消失了。
    host.innerHTML='';
    body.scrollTop=0;
    var ct=document.createElement('div');ct.className='content blp-content';
    // 與卡片同一套消毒流程（DOMPurify；沒有時退成純文字）——單一來源，不另寫一份。
    setContent(ct,it.content);
    host.appendChild(ct);
    // 圖片在面板內拿不到（需要 iClass 的 session 與相對路徑）：與作業頁一樣
    // 移除破圖，改留一行說明，避免一片破圖。說明是「有圖真的載不到」才出現，
    // 圖片正常載入時不會多一行贅字。
    var broken=0,note=null;
    var addBroken=function(n){
      broken+=n;
      if(!note){
        note=document.createElement('div');note.className='blp-imgfail';
        host.appendChild(note);
      }
      note.textContent='此公告含圖片，面板內無法顯示（'+broken+' 張）——需要圖片時請到 iClass 課程公告頁查看。';
    };
    Array.prototype.forEach.call(ct.querySelectorAll('img'),function(im){
      if(isImgPlaceholder(im.getAttribute('src'))){im.remove();addBroken(1);return;}
      im.referrerPolicy='no-referrer';
      im.addEventListener('error',function(){if(im.parentNode){im.parentNode.removeChild(im);}addBroken(1);});
    });
    // 同一門課的其他公告：面板內就近切換，不必關掉再點一次。
    var same=panelSame(it.course_name).filter(function(x){return x.key!==it.key;});
    // 附件（有的公告才有）：列出名稱／大小，可預覽或下載。
    var atts=it.attachments||[];
    if(atts.length){
      host.appendChild(attSection(atts));
    }
    sub.innerHTML='';
    if(same.length){
      var head=document.createElement('div');head.className='blp-subhead';
      head.textContent='同一門課的其他公告（'+same.length+'）';
      sub.appendChild(head);
      same.slice(0,30).forEach(function(x){
        var b=document.createElement('button');b.type='button';
        b.className='blp-item'+(x.read?'':' unread');
        var t=document.createElement('span');t.textContent=x.title||'(無標題)';
        var d=document.createElement('span');d.className='d';d.textContent=rel(x.ts);
        b.appendChild(t);b.appendChild(d);
        b.onclick=function(){panel.key=x.key;renderPanel();};
        sub.appendChild(b);
      });
    }
    if(read){
      if(it.read){read.textContent='已閱讀 ✓';read.disabled=true;}
      else{read.textContent='✓ 已閱讀';read.disabled=false;}
    }
  }
  function openPanel(it){
    if(!it)return;
    panel.open=true;panel.key=it.key;panel.course=it.course_name||'';
    var old=q('blPanel');
    if(old)old.remove();
    var back=document.createElement('div');back.className='blp-back';back.id='blPanel';
    back.addEventListener('click',function(ev){if(ev.target===back)closePanel();});
    var box=document.createElement('div');box.className='blp-box';
    var head=document.createElement('div');head.className='blp-head';
    var t=document.createElement('div');t.className='blp-title';t.id='blpTitle';
    var m=document.createElement('div');m.className='blp-meta';m.id='blpMeta';
    var x=document.createElement('button');x.type='button';x.className='blp-x';x.textContent='×';x.setAttribute('aria-label','關閉公告');
    x.title='關閉（Esc）';x.onclick=closePanel;
    head.appendChild(t);head.appendChild(m);head.appendChild(x);
    var body=document.createElement('div');body.className='blp-body';body.id='blpBody';
    var host=document.createElement('div');host.id='blpHost';host.className='blp-host';
    var sub=document.createElement('div');sub.className='blp-sub';sub.id='blpSub';
    body.appendChild(host);body.appendChild(sub);
    // BULLETIN_MOBILE_V1（fix56）：頁碼跟著捲動更新。監聽器綁在面板自己的捲動
    // 容器上——面板關閉時整個節點一起消失，不必（也不會漏）事後移除。
    body.addEventListener('scroll', attOnBodyScroll, {passive:true});
    var dl=document.createElement('div');dl.className='blp-foot';
    var sp=document.createElement('span');sp.className='spacer';
    var rd=document.createElement('button');rd.type='button';rd.className='readbtn';rd.id='blpRead';
    rd.onclick=togglePanelRead;
    var cl=document.createElement('button');cl.type='button';cl.className='readbtn';cl.textContent='關閉';cl.onclick=closePanel;
    dl.appendChild(sp);dl.appendChild(rd);dl.appendChild(cl);
    // 有深連結時才放（目前 BULLETIN_DEEP_LINK 為空 → 按鈕不會出現）。
    // 用 <a target=_blank rel=noopener> 而不是 window.open：面板本身不需要
    // 任何開新視窗的程式碼，也就沒有「不小心又繞回代理」的空間。
    if(BULLETIN_DEEP_LINK){
      var go=document.createElement('a');
      go.className='readbtn';go.id='blpGo';
      go.href=BULLETIN_DEEP_LINK;go.target='_blank';go.rel='noopener';
      go.textContent='在 iClass 開啟 ↗';
      dl.appendChild(go);
    }
    box.appendChild(head);box.appendChild(body);box.appendChild(dl);
    back.appendChild(box);ownLayer.appendChild(back);
    document.body.style.overflow='hidden';
    document.addEventListener('keydown',panelEsc);
    renderPanel();
  }
  // ===== BULLETIN_ATTACHMENT_V1（fix55）：公告附件 =====
  // 公告若有附件（iClass 的 `uploads`），在面板內直接列出名稱／大小，並可
  //   預覽：PDF（PDF.js，與教材頁同一支按需載入器）、圖片、純文字／CSV
  //   下載：走同一個代理端點（disposition=attachment）
  // 位元組一律由面板伺服器用「已保存的 iClass session」代抓——瀏覽器不碰 iClass。
  var PREVIEW_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'];
  var PREVIEW_TEXT_EXTS = ['txt', 'log', 'md', 'json', 'xml', 'yaml', 'yml', 'ini', 'conf',
                           'csv', 'tsv', 'html', 'htm', 'css', 'js', 'sh', 'py', 'rs', 'java', 'c', 'cpp'];
  var PREVIEW_BYTES_MAX = 32 * 1024 * 1024;
  var PDF_RENDER_CONCURRENCY = 2;
  // BULLETIN_MOBILE_V1（fix56）：手機的裝置像素比常是 3，一頁 A4 畫布就要 ~8 MB，
  // 十幾頁的 PDF 會把行動裝置的分頁記憶體吃爆（iOS 直接重新載入整頁）。
  // 窄螢幕上限 2 倍——肉眼幾乎看不出差別，記憶體少一半以上。
  var PDF_RATIO_MAX_MOBILE = 2;
  // 窄螢幕先畫前面幾頁就好，其餘「捲到附近才畫」：長 PDF 不必一次畫完（桌機不變）。
  var PDF_EAGER_PAGES_MOBILE = 3;
  var PDF_LAZY_MARGIN = '700px 0px';
  // 是不是手機（面板的 640px 斷點）。用函式而非常數：轉向或改視窗大小要跟著變。
  function attNarrow(){
    return !!(window.matchMedia && window.matchMedia('(max-width:640px)').matches);
  }
  var attView = null;     // 目前正在預覽的附件（null＝顯示公告內容）
  var attToken = 0;       // 世代：離開預覽時 +1，舊的非同步工作即停手
  var attPdfTasks = [];
  var attPdfDoc = null;
  var attPdfWrap = null;      // 目前的 .blp-pdf 容器（重畫時整塊換掉）
  var attPdfSlots = [];       // 每頁一個插槽（頁碼／翻頁／延遲渲染都看這個）
  var attPdfWidth = 0;        // 目前畫的目標寬度（轉向後寬度差太多就重畫）
  var attPdfObserver = null;  // 延遲渲染用（捲到附近才畫那一頁）
  var attPdfCur = 1;          // 目前看到第幾頁（給頁碼與翻頁用）

  function attExt(name){
    var m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }
  // 附件端點：cookie 帶面板 session；name 只當顯示與副檔名推斷用。
  function attUrl(a, inline){
    var u = '/admin/api/bulletins/attachment?upload_id=' + encodeURIComponent(a.id) +
            '&name=' + encodeURIComponent(a.name || '');
    return inline ? (u + '&disposition=inline') : u;
  }
  function attKind(a){
    var e = attExt(a.name);
    if (e === 'pdf') return 'pdf';
    if (PREVIEW_IMAGE_EXTS.indexOf(e) >= 0) return 'image';
    if (PREVIEW_TEXT_EXTS.indexOf(e) >= 0) return 'text';
    return 'other';
  }
  function attStopPdf(){
    attPdfTasks.forEach(function(t){ try { t.cancel(); } catch(_) {} });
    attPdfTasks = [];
    if (attPdfObserver){ try { attPdfObserver.disconnect(); } catch(_) {} attPdfObserver = null; }
    attPdfSlots = [];
    attPdfWrap = null;
    attPdfWidth = 0;
    attPdfCur = 1;
    var pg = q('blpAttPager');
    if (pg) pg.style.display = 'none';
    if (attPdfDoc){ try { attPdfDoc.destroy(); } catch(_) {} attPdfDoc = null; }
  }
  // 離開預覽：停掉渲染、釋放文件與畫布（與教材頁 PREVIEW_CANCEL_V1 同一套理由）。
  function attCloseView(){
    attToken++;
    attStopPdf();
    attView = null;
  }
  // 用 XHR 抓位元組：可以顯示進度，且與教材頁的取檔路徑語意一致。
  function attFetchBytes(a, onProgress){
    return new Promise(function(resolve, reject){
      var xhr = new XMLHttpRequest();
      xhr.open('GET', attUrl(a, true), true);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = function(ev){
        if (onProgress && ev && ev.lengthComputable) onProgress(ev.loaded, ev.total);
      };
      xhr.onload = function(){
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response){
          resolve(new Uint8Array(xhr.response));
        } else {
          var msg = '';
          try { msg = (JSON.parse(xhr.responseText || '{}').error) || ''; } catch(_) {}
          reject(new Error(msg || ('HTTP ' + xhr.status)));
        }
      };
      xhr.onerror = function(){ reject(new Error('網路連線中斷')); };
      xhr.onabort = function(){ reject(new Error('已取消')); };
      xhr.send();
    });
  }
  function attSizeLabel(n){
    n = Number(n || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  // 逐頁渲染 PDF：先畫第一頁（使用者立刻看到內容），其餘 2 路並行背景補齊。
  // BULLETIN_MOBILE_V1（fix56）：真正畫圖的部份拆成 attLayoutPdf —— 轉向或改視窗
  // 大小時，用同一支以新寬度重畫（檔案不用重抓），兩邊不會各寫一套。
  async function attRenderPdf(bytes, mine, host){
    if (window.__tronEnsureFileLib) await window.__tronEnsureFileLib('pdf');
    if (mine !== attToken) return;
    if (!window.pdfjsLib) throw new Error('PDF 檢視器未載入');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/admin/static/js/pdf.worker.min.js?v=5.6.205';
    // PDF.js 會把 ArrayBuffer 轉移（detach）給 worker，因此傳副本。
    var doc = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false, useWasm: false }).promise;
    if (mine !== attToken){ try { doc.destroy(); } catch(_) {} return; }
    if (attPdfDoc){ try { attPdfDoc.destroy(); } catch(_) {} }
    attPdfDoc = doc;
    await attLayoutPdf(doc, host, mine);
  }
  // 以「目前的容器寬度」把每一頁畫成畫布。
  //   · 首頁先畫（立刻看到內容）→ 其餘照原樣 2 路背景補齊
  //   · 窄螢幕：先畫前 PDF_EAGER_PAGES_MOBILE 頁，剩下的捲到附近才畫
  //   · 每頁一個插槽並先給佔位高度，捲軸與頁碼不會因為還沒畫而亂跳
  async function attLayoutPdf(doc, host, mine){
    if (attPdfObserver){ try { attPdfObserver.disconnect(); } catch(_) {} attPdfObserver = null; }
    // 只換掉上一次的 PDF 區塊：host 裡還有工具列（返回公告／下載）與狀態列。
    var oldWrap = host.querySelector('.blp-pdf');
    if (oldWrap) oldWrap.remove();
    var wrap = document.createElement('div'); wrap.className = 'blp-pdf';
    host.appendChild(wrap);
    var narrow = attNarrow();
    // 手機把寬度讓給內容（面板左右只留 10px），桌機沿用原本的 24px 內縮。
    var targetWidth = Math.max(narrow ? 240 : 280, (host.clientWidth || 640) - (narrow ? 0 : 24));
    var ratio = window.devicePixelRatio || 1;
    if (narrow) ratio = Math.min(ratio, PDF_RATIO_MAX_MOBILE);
    // 每頁一個 display:flex 的插槽：canvas 置中，捲動與頁碼可以定到「某一頁」。
    var slots = [];
    for (var i = 0; i < doc.numPages; i++){
      var slot = document.createElement('div'); slot.className = 'blp-pdf-page';
      wrap.appendChild(slot); slots.push(slot);
    }
    attPdfWrap = wrap; attPdfSlots = slots; attPdfWidth = targetWidth;
    var painted = [];
    var paint = async function(pageNo){
      var slot = slots[pageNo - 1];
      if (mine !== attToken || painted[pageNo - 1] || !slot) return;
      painted[pageNo - 1] = true;   // 同步先占位：同一頁不會被並行的兩路各畫一次
      var page = await doc.getPage(pageNo);
      if (mine !== attToken) return;
      var base = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: targetWidth / base.width });
      var canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = Math.floor(vp.width) + 'px';
      canvas.style.height = 'auto';
      slot.style.minHeight = Math.floor(vp.height) + 'px';
      slot.appendChild(canvas);
      var task = page.render({
        canvas: canvas, canvasContext: canvas.getContext('2d'), viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null
      });
      attPdfTasks.push(task);
      try { await task.promise; } finally {
        attPdfTasks = attPdfTasks.filter(function(t){ return t !== task; });
      }
    };
    await paint(1);
    if (mine !== attToken) return;
    // BULLETIN_MOBILE_V1（fix56）：還沒畫的頁面也要佔位 —— 先用第一頁量到的比例給
    // 其他插槽估計高度（畫到那一頁時會被實際值覆蓋）。少了這一步，背景補頁會讓
    // 整份文件的長度一直變長，捲軸位置與頁碼都會跟著跳。
    var estSlotHeight = parseFloat(slots[0] && slots[0].style.minHeight) || 0;
    if (estSlotHeight > 0){
      for (var e = 1; e < slots.length; e++){
        if (!slots[e].style.minHeight) slots[e].style.minHeight = Math.floor(estSlotHeight) + 'px';
      }
    }
    var eagerEnd = doc.numPages;
    if (narrow && PDF_EAGER_PAGES_MOBILE > 0) eagerEnd = Math.min(doc.numPages, PDF_EAGER_PAGES_MOBILE);
    if (eagerEnd > 1){
      var cursor = 2;
      var fill = async function(){
        while (mine === attToken && cursor <= eagerEnd){
          var pageNo = cursor++;
          try { await paint(pageNo); } catch(_) { if (mine !== attToken) return; }
        }
      };
      var workers = [];
      var count = Math.min(PDF_RENDER_CONCURRENCY, eagerEnd - 1);
      for (var w = 0; w < count; w++) workers.push(fill());
      Promise.all(workers).catch(function(){});
    }
    // 還沒畫的頁面：捲到附近才畫（沒有 IntersectionObserver 就照舊全部畫完）。
    if (eagerEnd < doc.numPages){
      if (window.IntersectionObserver){
        var body = q('blpBody');
        attPdfObserver = new window.IntersectionObserver(function(entries){
          entries.forEach(function(en){
            if (!en.isIntersecting || mine !== attToken) return;
            var idx = slots.indexOf(en.target);
            if (idx < 0) return;
            attPdfObserver.unobserve(en.target);
            paint(idx + 1).catch(function(){});
          });
        }, { root: body || null, rootMargin: PDF_LAZY_MARGIN });
        for (var k = eagerEnd; k < doc.numPages; k++) attPdfObserver.observe(slots[k]);
      } else {
        var rest = eagerEnd + 1;
        var fillRest = async function(){
          while (mine === attToken && rest <= doc.numPages){
            var pageNo = rest++;
            try { await paint(pageNo); } catch(_) { if (mine !== attToken) return; }
          }
        };
        var rw = [], rc = Math.min(PDF_RENDER_CONCURRENCY, doc.numPages - eagerEnd);
        for (var r = 0; r < rc; r++) rw.push(fillRest());
        Promise.all(rw).catch(function(){});
      }
    }
    attPdfCur = 1;
    var pager = q('blpAttPager');
    if (pager) pager.style.display = '';
    attSyncPdfPage();
  }
  // 捲動時更新「第 n / N 頁」：長 PDF 在手機上最需要的資訊（還有多長、現在在哪）。
  function attSyncPdfPage(){
    if (!attPdfSlots.length) return;
    var info = q('blpAttPage');
    var body = q('blpBody');
    if (!info || !body) return;
    // 黏著工具列（手機）會蓋住頂端約 56px，判定線往下挪才不會慢一頁。
    var line = body.getBoundingClientRect().top + 60;
    var cur = 1;
    for (var i = 0; i < attPdfSlots.length; i++){
      var el = attPdfSlots[i];
      if (!el) continue;
      if (el.getBoundingClientRect().top <= line) cur = i + 1;
    }
    attPdfCur = cur;
    info.textContent = '第 ' + cur + ' / ' + attPdfSlots.length + ' 頁';
  }
  var attScrollTick = false;
  function attOnBodyScroll(){
    if (attScrollTick) return;   // 一格動畫最多更新一次（捲動事件非常密集）
    attScrollTick = true;
    var run = function(){ attScrollTick = false; attSyncPdfPage(); };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run); else setTimeout(run, 60);
  }
  // 上一頁／下一頁：直接捲到目標頁開頭（面板底部被系統手勢區佔住時特別好用）。
  function attStepPdf(delta){
    if (!attPdfSlots.length) return;
    attSyncPdfPage();
    var target = attPdfCur + delta;
    if (target < 1) target = 1;
    if (target > attPdfSlots.length) target = attPdfSlots.length;
    // 已經在第一頁／最後一頁：不做事（連按不要每次都白捲一次）。
    if (target === attPdfCur) return;
    var el = attPdfSlots[target - 1];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    attPdfCur = target;
  }
  // 轉向／改視窗大小：頁面寬度跟著變（手機橫放最明顯），用新寬度重畫同一份文件。
  // 只有「寬度差超過 48px」才動 —— iOS 網址列伸縮造成的小幅變動不重畫。
  var attReflowTimer = null;
  function attReflowPdf(){
    if (!attPdfDoc || !attPdfWrap) return;
    if (attReflowTimer) clearTimeout(attReflowTimer);
    attReflowTimer = setTimeout(function(){
      attReflowTimer = null;
      var host = q('blpHost');
      if (!attPdfDoc || !attPdfWrap || !host) return;
      var want = Math.max(attNarrow() ? 240 : 280,
                          (host.clientWidth || 640) - (attNarrow() ? 0 : 24));
      if (Math.abs(want - attPdfWidth) < 48) return;
      attRepaintPdf(host);
    }, 260);
  }
  // 重畫（不重新下載檔案）：世代 +1 讓進行中的渲染全部作廢，再以目前寬度畫一次。
  function attRepaintPdf(host){
    var doc = attPdfDoc;
    if (!doc || !host) return;
    var mine = ++attToken;
    attPdfTasks.forEach(function(t){ try { t.cancel(); } catch(_) {} });
    attPdfTasks = [];
    attLayoutPdf(doc, host, mine).catch(function(){});
  }
  // 轉向／改視窗大小都走同一支（沒有 PDF 在畫時直接返回，不會做白工）。
  window.addEventListener('resize', attReflowPdf);
  window.addEventListener('orientationchange', attReflowPdf);
  // 在面板內預覽單一附件。
  async function attOpenView(a){
    if (!a) return;
    attCloseView();
    attView = a;
    var mine = attToken;
    var kind = attKind(a);
    renderPanel();                       // 由 renderPanel 依 attView 畫出檢視器
    var host = q('blpHost');
    var status = q('blpAttStatus');
    if (!host) return;
    if (status) status.textContent = '';
    try {
      if (kind === 'image'){
        var img = document.createElement('img');
        img.className = 'blp-att-img';
        img.alt = a.name || '';
        img.src = attUrl(a, true);
        if (status) status.textContent = '按 Esc 或「← 返回公告」回到公告內容';
        host.appendChild(img);
        return;
      }
      if (kind === 'text'){
        if (status) status.textContent = '正在載入附件…';
        var res = await fetch(attUrl(a, true), { credentials: 'same-origin' });
        if (mine !== attToken) return;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var text = await res.text();
        if (mine !== attToken) return;
        // 一律以純文字顯示（HTML／JS 也只看原始碼，不會被執行）。
        var pre = document.createElement('pre');
        pre.className = 'blp-att-pre';
        pre.textContent = text;
        host.appendChild(pre);
        if (status) status.textContent = '';
        return;
      }
      if (kind === 'pdf'){
        var bytes = await attFetchBytes(a, function(loaded, total){
          if (mine !== attToken || !status) return;
          var pct = total ? Math.floor(loaded * 100 / total) : 0;
          status.textContent = '正在載入 PDF… ' + pct + '%（' + attSizeLabel(loaded) +
            (total ? ' / ' + attSizeLabel(total) : '') + '）';
        });
        if (mine !== attToken) return;
        if (bytes.length > PREVIEW_BYTES_MAX) throw new Error('檔案過大，請按「下載」查看');
        if (status) status.textContent = '正在顯示 PDF…';
        await attRenderPdf(bytes, mine, host);
        if (status && mine === attToken) status.textContent = '';
        return;
      }
      // 其他格式：面板內無法解析，給明確說明＋下載（不開新分頁，維持面板內操作）。
      if (status) status.textContent = '這種格式（.' + (attExt(a.name) || '?') + '）無法在面板內預覽，請按「下載」用本機程式開啟。';
    } catch(err) {
      if (mine !== attToken) return;
      if (status) status.textContent = '無法預覽附件：' + ((err && err.message) || err);
    }
  }

  // 附件列表（公告內文下方）：名稱／大小＋預覽／下載。沒有附件時整段不出現。
  function attSection(atts){
    var box=document.createElement('div');box.className='blp-att';
    var head=document.createElement('div');head.className='blp-subhead';
    head.textContent='附件（'+atts.length+'）';
    box.appendChild(head);
    atts.forEach(function(a){
      var row=document.createElement('div');row.className='blp-att-row';
      var ext=document.createElement('span');ext.className='blp-att-ext';
      ext.textContent=(attExt(a.name)||'FILE').toUpperCase().slice(0,5);
      var name=document.createElement('span');name.className='blp-att-name';
      name.textContent=a.name||('附件-'+a.id);
      var size=document.createElement('span');size.className='blp-att-size';
      size.textContent=a.size_label||attSizeLabel(a.size);
      var acts=document.createElement('span');acts.className='blp-att-acts';
      // 面板內解析不了的格式就不給「預覽」按鈕（不給按了沒用的東西）。
      if(attKind(a)!=='other'){
        var pv=document.createElement('button');pv.type='button';pv.className='blp-att-btn';
        pv.textContent='預覽';pv.onclick=function(){attOpenView(a);};
        acts.appendChild(pv);
      }
      var dl=document.createElement('a');dl.className='blp-att-btn';dl.textContent='⬇ 下載';
      dl.href=attUrl(a,false);dl.setAttribute('download',a.name||'');dl.rel='noopener';
      acts.appendChild(dl);
      row.appendChild(ext);row.appendChild(name);row.appendChild(size);row.appendChild(acts);
      box.appendChild(row);
    });
    return box;
  }
  // 附件檢視器：面板內換頁顯示（工具列：返回公告／檔名／下載），同課清單先收起。
  function renderAttViewer(it, host, sub, read){
    var a=attView;
    if(!a){renderPanel();return;}
    sub.innerHTML='';
    var bar=document.createElement('div');bar.className='blp-att-bar';
    var back=document.createElement('button');back.type='button';back.className='blp-att-btn';
    back.textContent='← 返回公告';back.onclick=function(){attCloseView();renderPanel();};
    var name=document.createElement('span');name.className='blp-att-name';name.textContent=a.name||'';
    var dl=document.createElement('a');dl.className='blp-att-btn';dl.textContent='⬇ 下載';
    dl.href=attUrl(a,false);dl.setAttribute('download',a.name||'');dl.rel='noopener';
    bar.appendChild(back);bar.appendChild(name);bar.appendChild(dl);
    // PDF 才給頁碼與翻頁（其他格式沒有「頁」的概念）；頁數要等文件載入才知道，
    // 因此先建好、預設隱藏，attLayoutPdf 載入完成後再顯示。
    if(attKind(a)==='pdf'){
      var pager=document.createElement('span');pager.className='blp-att-pager';pager.id='blpAttPager';
      pager.style.display='none';
      var prev=document.createElement('button');prev.type='button';prev.className='blp-att-btn';
      prev.textContent='↑ 上一頁';prev.onclick=function(){attStepPdf(-1);};
      var info=document.createElement('span');info.className='blp-att-info';info.id='blpAttPage';
      info.textContent='第 1 頁';
      var next=document.createElement('button');next.type='button';next.className='blp-att-btn';
      next.textContent='↓ 下一頁';next.onclick=function(){attStepPdf(1);};
      pager.appendChild(prev);pager.appendChild(info);pager.appendChild(next);
      bar.appendChild(pager);
    }
    host.appendChild(bar);
    var st=document.createElement('div');st.className='blp-att-status';st.id='blpAttStatus';
    st.textContent='正在載入附件…';
    host.appendChild(st);
    // 檢視附件時先把「已閱讀」停用：避免誤按造成畫面重畫、把檢視器蓋掉。
    if(read){read.disabled=true;}
  }
  /* BULLETIN_SCAN_V1 helpers */
  var TONE_N=6;
  function toneOf(name){var s=String(name||''),h=0;for(var i=0;i<s.length;i++){h=(h*31+s.charCodeAt(i))|0;}return Math.abs(h)%TONE_N;}
  var colorProbe=null;
  function rgbOf(v){
    if(!colorProbe){colorProbe=document.createElement('span');colorProbe.style.display='none';ownLayer.appendChild(colorProbe);}
    colorProbe.style.color='';colorProbe.style.color=v;
    if(!colorProbe.style.color)return null;
    var m=getComputedStyle(colorProbe).color.match(/[\d.]+/g);
    if(!m||m.length<3)return null;
    return [+m[0],+m[1],+m[2]];
  }
  function lumOf(rgb){return (0.2126*rgb[0]+0.7152*rgb[1]+0.0722*rgb[2])/255;}
  // 公告正文常帶 inline 白底（從 iClass 貼過來），深色主題下會變成白色色塊；只清掉淺色底，文字深色也一併還原為主題色
  function normalizeLightBg(root){
    root.querySelectorAll('[style]').forEach(function(el){
      var bg=el.style.backgroundColor||el.style.background;
      if(!bg)return;
      var rgb=rgbOf(bg);
      if(!rgb||lumOf(rgb)<=0.85)return;
      el.style.backgroundColor='';el.style.background='';
      var fg=el.style.color?rgbOf(el.style.color):null;
      if(fg&&lumOf(fg)<0.35)el.style.color='';
    });
    root.querySelectorAll('[bgcolor]').forEach(function(el){
      var rgb=rgbOf(el.getAttribute('bgcolor'));
      if(rgb&&lumOf(rgb)>0.85)el.removeAttribute('bgcolor');
    });
  }
  // BULLETIN_MASONRY_V1：桌機雙欄瀑布式排列，依原順序放入較矮的欄
  // BULLETIN_TIER_LAYOUT_V1：依裝置寬度決定欄數——電腦 ≥1100px 三欄、平板 761–1099px 兩欄、手機 ≤760px 單欄。
  function colCount(){
    if(window.matchMedia('(min-width:1100px)').matches)return 3;
    if(window.matchMedia('(min-width:821px)').matches)return 2;
    return 1;
  }
  function packCols(){
    var cards=[].slice.call(list.querySelectorAll('.card'));
    cards.sort(function(a,b){return (+a.dataset.seq)-(+b.dataset.seq);});
    list.querySelectorAll('.mcol').forEach(function(col){col.remove();});
    cards.forEach(function(c){list.appendChild(c);});
    var n=colCount();
    if(!list.classList.contains('cols')||n<2||cards.length<2)return;
    var cols=[];
    for(var i=0;i<n;i++){var col=document.createElement('div');col.className='mcol';list.appendChild(col);cols.push(col);}
    cards.forEach(function(c){
      var target=cols[0];
      for(var j=1;j<cols.length;j++){if(cols[j].offsetHeight<target.offsetHeight)target=cols[j];}
      target.appendChild(c);
    });
  }
  var rzTimer=null;
  window.addEventListener('resize',function(){clearTimeout(rzTimer);rzTimer=setTimeout(packCols,120);});
  // 長公告預設收合，超出高度才顯示「展開全文」
  function fitClamp(c){
    var ct=c.querySelector('.content');
    var old=c.querySelector('.moretbtn');if(old)old.remove();
    if(!ct||!ct.classList.contains('clamp'))return;
    if(ct.scrollHeight<=ct.clientHeight+4){ct.classList.remove('clamp');return;}
    var b=document.createElement('button');b.type='button';b.className='moretbtn';b.textContent='展開全文';
    b.onclick=function(){var open=c.classList.toggle('expanded');b.textContent=open?'收合':'展開全文';packCols();};
    ct.insertAdjacentElement('afterend',b);
  }
  function card(it){
    var c=document.createElement('article');c.className='card'+(it.read?' read':'');
    c.dataset.tone=String(toneOf(it.course_name));
    var r1=document.createElement('div');r1.className='row1';
    if(it.course_name){var b=document.createElement('span');b.className='badge';b.textContent=it.course_name;r1.appendChild(b);}
    if(it.pinned){var p=document.createElement('span');p.className='pin';p.textContent='置頂';r1.appendChild(p);}
    if(!it.read&&isNew(it)){var nw=document.createElement('span');nw.className='new';nw.textContent='NEW';r1.appendChild(nw);}
    var dt=document.createElement('span');dt.className='date';dt.textContent=fmtDate(it.ts);r1.appendChild(dt);
    c.appendChild(r1);
    var h=document.createElement('h2');h.textContent=it.title||'(無標題)';c.appendChild(h);
    var m=document.createElement('div');m.className='meta';var meta=[];if(it.author)meta.push(it.author);meta.push(rel(it.ts));m.textContent=meta.join('・');c.appendChild(m);
    var ct=document.createElement('div');ct.className='content clamp';setContent(ct,it.content);normalizeLightBg(ct);c.appendChild(ct);
    var foot=document.createElement('div');foot.className='cardfoot';
    var sp=document.createElement('span');sp.className='spacer';foot.appendChild(sp);
    // BULLETIN_AI_SUMMARY_V1：一則公告一個「摘要」按鈕，點擊後把標題＋正文濃縮。
    var sm=document.createElement('button');sm.type='button';sm.className='smbtn';sm.textContent='摘要';
    sm.onclick=function(){
      var box=c.querySelector('.smbox');
      if(box){box.remove();sm.classList.remove('on');sm.textContent='摘要';return;}
      sm.disabled=true;sm.textContent='摘要中…';
      // 用純文字（標題＋正文）送給 AI；保持精簡、去掉過長的空白。
      var src=(htmlToPlainText(it.title||'')+'\n'+htmlToPlainText(it.content||'')).trim();
      if(!src){sm.disabled=false;sm.textContent='摘要';return;}
      postJson('/admin/api/ai/summarize',{text:src},function(r){
        if(r.error){sm.disabled=false;sm.textContent='重試摘要';showSummaryError(c,foot,r);return;}
        if(r.job_id){pollSummary(r.job_id,sm,c,foot,renderSummary);return;}
        sm.disabled=false;renderSummary(r);
      });
      function renderSummary(r){
        sm.disabled=false;sm.classList.add('on');sm.textContent='收起摘要';
        var d=document.createElement('div');d.className='smbox';
        var lab=document.createElement('div');lab.className='smlab';
        lab.textContent='⚡ 重點摘要'+(r.model?(' · '+r.model):'');
        d.appendChild(lab);
        var tx=document.createElement('div');tx.className='smtext';
        tx.textContent=r.text||'（沒有產生內容）';
        d.appendChild(tx);
        if(r.key_name){
          var meta=document.createElement('div');meta.className='smmeta';
          meta.textContent='由「'+r.key_name+'」生成';
          d.appendChild(meta);
        }
        c.insertBefore(d,foot);
        // 摘要框出現後滾到可見位置。
        if(d.scrollIntoView)d.scrollIntoView({block:'nearest'});
      }
    };
    foot.appendChild(sm);
    // BULLETIN_PANEL_V1（fix53）：改成作業頁那樣的「面板內開啟」。
    // 舊版是 window.open('/admin/tc-go?kind=bulletin','_blank')——開新分頁、走面板代理
    // （代理會動到瀏覽器 cookie，fix38 事故的來源），而且只能到列表、看不到是哪一則。
    var ic=document.createElement('button');ic.type='button';ic.className='tcinfo';
    ic.textContent='📄 內容';ic.title='在面板內看這則公告的完整內容（不開新分頁、不需登入 iClass）';
    ic.onclick=function(){openPanel(it);};
    foot.appendChild(ic);
    // BULLETIN_TRANSLATE_V1
    var tr=document.createElement('button');tr.type='button';tr.className='trbtn';tr.textContent='翻譯';
    tr.onclick=function(){
      var box=c.querySelector('.transbox');
      if(box){box.remove();tr.textContent='翻譯';return;}
      tr.disabled=true;tr.textContent='翻譯中…';
      var src=(htmlToPlainText(it.title||'')+'\n'+htmlToPlainText(it.content||'')).trim();
      // BULLETIN_TRANSLATE_ZH_V1: 所有公告一律翻譯成繁體中文。
      // BULLETIN_TRANSLATE_V8：後端改為背景 job，這裡送出後改用輪詢取進度／結果。
      postJson('/admin/api/bulletins/translate',{text:src,tl:'zh-TW'},function(r){
        if(r.error){tr.disabled=false;tr.textContent='重試翻譯';showTranslateError(c,foot,r);return;}
        if(r.job_id&&r.translated==null){pollTranslate(r.job_id,r.total||r.chunks||1,tr,c,foot,renderTranslation);return;}
        tr.disabled=false;renderTranslation(r);
      });
      function renderTranslation(r){
        tr.disabled=false;tr.textContent='收起翻譯';
        var d=document.createElement('div');d.className='transbox';
        var lab=document.createElement('div');lab.className='translab';
        var eng=r.engine?('·'+r.engine):'';
        var cached=r.cached?'·快取':'';
        lab.textContent=(r.tl==='en'?'翻譯（英文':'翻譯（繁體中文')+eng+cached+'）';
        // BULLETIN_TRANSLATE_V4：分段翻譯時若有片段失敗，明確告知（該段保留原文）。
        if(r.partial&&r.note){
          var warn=document.createElement('div');
          warn.style.cssText='font-size:11px;font-weight:600;color:var(--warn);margin-bottom:4px';
          warn.textContent='⚠ '+r.note;
          d.appendChild(lab);d.appendChild(warn);
        }else{
          d.appendChild(lab);
        }
        var tx=document.createElement('div');tx.textContent=htmlToPlainText(r.translated||'');d.appendChild(tx);
        c.insertBefore(d,foot);
      }
    };
    foot.appendChild(tr);
    if(isAdmin&&it.source==='admin'){
      var del=document.createElement('button');del.type='button';del.className='delbtn';del.textContent='刪除';
      del.onclick=function(){if(!confirm('確定刪除這則管理員公告？'))return;del.disabled=true;delApi(it.id,function(){all=all.filter(function(x){return x.key!==it.key;});render();});};
      foot.appendChild(del);
    }
    if(!it.read){
      var btn=document.createElement('button');btn.type='button';btn.className='readbtn';btn.textContent='✓ 已閱讀';
      btn.onclick=function(){btn.disabled=true;markRead(it.key,function(){it.read=true;c.classList.add('gone');setTimeout(render,220);});};
      foot.appendChild(btn);
    }else{
      var tag=document.createElement('span');tag.className='readtag';tag.textContent='已閱讀';foot.appendChild(tag);
    }
    var open=document.createElement('button');
    open.type='button';open.className='bl-open';
    function line(tag,cls,text){
      var node=document.createElement(tag);node.className=cls;node.textContent=text;
      open.appendChild(node);return node;
    }
    var topic=line('span','bl-topic',it.course_name||'校務公告');
    if(it.pinned){
      var pin=document.createElement('em');pin.textContent='置頂';topic.appendChild(pin);
    }
    line('strong','',it.title||'無標題');
    var preview=htmlToPlainText(it.content||'').trim();
    if(preview)line('span','bl-preview',preview.slice(0,180));
    var info=[it.read?'已讀':'未讀',it.author,rel(it.ts)];
    if(it.attachments&&it.attachments.length)info.push(it.attachments.length+' 個附件');
    line('small','',info.filter(Boolean).join(' · '));
    open.onclick=function(){openPanel(it);};
    c.prepend(open);
    var tools=document.createElement('button');
    tools.type='button';tools.className='bl-extra';tools.textContent='⋯';
    tools.setAttribute('aria-expanded','false');
    tools.setAttribute('aria-label','公告操作 '+it.title);
    tools.onclick=function(){
      var expanded=c.classList.toggle('tools-open');
      tools.setAttribute('aria-expanded',String(expanded));
      if(expanded && foot.getBoundingClientRect().bottom>innerHeight-110)
        open.scrollIntoView({block:'center'});
    };
    c.appendChild(tools);
    c.appendChild(foot);
    return c;
  }
  var course=q('blCourse'),unreadTab=q('blUnread'),allTab=q('blAll');
  course.onchange=function(){activeCourse=course.value;buildFilters();};
  unreadTab.onclick=function(){showRead=false;buildFilters();};
  allTab.onclick=function(){showRead=true;buildFilters();};
  function render(){
    var items=all.slice();
    if(activeCourse)items=items.filter(function(x){return x.course_name===activeCourse;});
    items.sort(function(a,b){return (b.pinned?1:0)-(a.pinned?1:0)||(b.ts||0)-(a.ts||0);});
    unreadTab.textContent='未讀 '+items.filter(function(x){return !x.read;}).length;
    unreadTab.setAttribute('aria-pressed',String(!showRead));
    allTab.setAttribute('aria-pressed',String(showRead));
    var visible=showRead?items:items.filter(function(x){return !x.read;});
    var unread=all.filter(function(x){return !x.read;}).length;
    countEl.textContent=unread?(unread+' 則未讀'):'全部已讀';
    var sr=q('showReadChip');if(sr)sr.textContent='顯示已閱讀（'+(all.length-unread)+'）';
    list.innerHTML='';
    list.classList.toggle('cols',!activeCourse&&visible.length>3);
    if(!visible.length){list.innerHTML='<div class="empty">'+(showRead?'目前沒有公告':'目前沒有未讀公告')+'</div>';return;}
    visible.forEach(function(it,i){var c=card(it);c.dataset.seq=String(i);list.appendChild(c);});
    list.querySelectorAll('.card').forEach(fitClamp);
    packCols();
  }
  function buildFilters(){
    filtersEl.innerHTML='';
    var sr=document.createElement('button');sr.type='button';sr.id='showReadChip';sr.className='chip ghost'+(showRead?' active':'');sr.onclick=function(){showRead=!showRead;buildFilters();render();};filtersEl.appendChild(sr);
    var names=[];all.forEach(function(x){if(x.course_name&&names.indexOf(x.course_name)<0)names.push(x.course_name);});
    names.sort();
    if(names.indexOf(activeCourse)<0)activeCourse='';
    course.replaceChildren(new Option('全部課程',''));
    names.forEach(function(name){course.add(new Option(name,name));});
    course.value=activeCourse;
    if(names.length<2){render();return;}
    names.sort();
    var mk=function(label,val){var c=document.createElement('button');c.type='button';c.className='chip'+(activeCourse===val?' active':'');c.textContent=label;c.onclick=function(){activeCourse=val;buildFilters();render();};filtersEl.appendChild(c);};
    mk('全部','');names.forEach(function(n){mk(n,n);});
    render();
  }
  function load(){
    list.innerHTML='<div class="skel"></div><div class="skel"></div>';
    fetch('/admin/api/bulletins',{credentials:'same-origin',cache:'no-store'}).then(function(r){
      if(!r.ok)return r.json().catch(function(){return{};}).then(function(j){throw new Error(j.error||('HTTP '+r.status));});
      return r.json();
    }).then(function(body){
      isAdmin=!!body.is_admin;
      if(publishBtn)publishBtn.style.display=isAdmin?'inline-flex':'none';
      all=(body.items||[]).map(function(x){x.ts=x.ts||ts(x);return x;});
      buildFilters();
    }).catch(function(e){
      list.innerHTML='<div class="err">讀取公告失敗：'+esc(e.message||e)+'</div>';
    });
  }
  // BULLETIN_TRANSLATE_V6
  // 舊版 `r.json().catch(()=>({}))` 會把非 JSON 的回應整個吞掉，
  // 於是像 Cloudflare Tunnel 回的 502 HTML 只剩下「HTTP 502」四個字，
  // 完全看不到錯誤碼。改成永遠保留原始狀態碼與回應內文。
  function getJson(path,cb){
    var st=0,done=false;
    function once(o){if(!done){done=true;cb(o);}}
    fetch(path,{credentials:'same-origin',cache:'no-store'})
      .then(function(r){
        st=r.status;
        return r.text().then(function(raw){
          var j=null;try{j=JSON.parse(raw);}catch(e){}
          if(!r.ok){
            once({error:(j&&j.error)||('HTTP '+r.status),status:r.status,code:(j&&j.code)||'',
                  trace_id:(j&&j.trace_id)||'',diagnostics:(j&&j.diagnostics)||null,
                  raw:j?'':String(raw||'').slice(0,600)});
            return;
          }
          once(j||{});
        });
      })
      .catch(function(e){once({error:(e&&e.message)||'網路錯誤（請求未送達或被中斷）',status:st});});
  }
  function postJson(path,data,cb){
    var st=0,done=false;
    function once(o){if(!done){done=true;cb(o);}}
    fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(data||{})})
      .then(function(r){
        st=r.status;
        return r.text().then(function(raw){
          var j=null;try{j=JSON.parse(raw);}catch(e){}
          if(!r.ok){
            once({
              error:(j&&j.error)||('HTTP '+r.status),
              status:r.status,
              code:(j&&j.code)||'',
              trace_id:(j&&j.trace_id)||'',
              diagnostics:(j&&j.diagnostics)||null,
              raw:j?'':String(raw||'').slice(0,600)
            });
            return;
          }
          once(j||{});
        });
      })
      .catch(function(e){once({error:(e&&e.message)||'網路錯誤（請求未送達或被中斷）',status:st});});
  }
  function delApi(id,cb){postJson('/admin/api/bulletins/admin/delete',{id:id},cb);}
  if(publishBtn)publishBtn.onclick=function(){pubForm.style.display=pubForm.style.display==='flex'?'none':'flex';};
  var pubCancel=q('pubCancel'),pubSubmit=q('pubSubmit');
  if(pubCancel)pubCancel.onclick=function(){pubForm.style.display='none';};
  if(pubSubmit)pubSubmit.onclick=function(){
    var t=q('pubTitle').value.trim();
    var c=q('pubContent').value.trim();
    if(!t){alert('請輸入公告標題');return;}
    pubSubmit.disabled=true;
    postJson('/admin/api/bulletins/admin',{title:t,content:c},function(r){
      pubSubmit.disabled=false;
      if(r.error){alert('發佈失敗：'+r.error);return;}
      q('pubTitle').value='';q('pubContent').value='';
      pubForm.style.display='none';load();
    });
  };
  q('refresh').onclick=load;
  load();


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
