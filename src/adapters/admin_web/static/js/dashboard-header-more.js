(function(){
  if(window.MOBILE_HEADER_TO_MORE_V1) return;
  window.MOBILE_HEADER_TO_MORE_V1 = true;
  function q(id){ return document.getElementById(id); }
  function closeMore(){
    var el=q('mobileMoreFinalV2'); if(el) el.classList.remove('visible');
  }
  function toast(text, ok){
    if(window.TronclassDashboard && window.TronclassDashboard.toast) return window.TronclassDashboard.toast(text, ok!==false);
    var el=q('toast'); if(!el){ alert(text); return; }
    el.textContent=text; el.className='toast visible '+(ok===false?'bad':'ok');
    clearTimeout(el._cpTimer); el._cpTimer=setTimeout(function(){ el.classList.remove('visible'); }, 2800);
  }
  function goView(view){
    closeMore();
    if(view==='materials' || view==='files'){
      location.href='/admin/files';
      return;
    }
    var tab=document.querySelector('.tab[data-view="'+view+'"]');
    if(tab){ tab.click(); return; }
    if(window.TronclassDashboard && window.TronclassDashboard.switchView){
      window.TronclassDashboard.switchView(view);
      return;
    }
    location.hash='#'+view;
  }
  function ensureModal(){
    if(q('changePasswordModal')) return q('changePasswordModal');
    var wrap=document.createElement('div');
    wrap.id='changePasswordModal';
    wrap.className='cp-modal';
    wrap.innerHTML='<div class="cp-card"><h3>變更密碼</h3>'+
      '<label for="cpCurrent">目前 Dashboard 密碼</label><input id="cpCurrent" type="password" autocomplete="current-password">'+
      '<label for="cpNew">新密碼（至少 10 字）</label><input id="cpNew" type="password" autocomplete="new-password">'+
      '<label for="cpConfirm">再輸入一次新密碼</label><input id="cpConfirm" type="password" autocomplete="new-password">'+
      '<div id="cpMsg"></div>'+
      '<div class="cp-actions"><button id="cpCancel" class="secondary" type="button">取消</button>'+
      '<button id="cpSave" type="button">儲存</button></div></div>';
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function(ev){ if(ev.target===wrap) hideModal(); });
    q('cpCancel').onclick=hideModal;
    q('cpSave').onclick=submitPassword;
    return wrap;
  }
  function showModal(){
    closeMore();
    var m=ensureModal();
    ['cpCurrent','cpNew','cpConfirm'].forEach(function(id){ if(q(id)) q(id).value=''; });
    var msg=q('cpMsg'); if(msg){ msg.textContent=''; msg.className=''; }
    m.classList.add('visible');
    setTimeout(function(){ if(q('cpCurrent')) q('cpCurrent').focus(); }, 50);
  }
  function hideModal(){ var m=q('changePasswordModal'); if(m) m.classList.remove('visible'); }
  async function submitPassword(){
    var cur=(q('cpCurrent')&&q('cpCurrent').value)||'';
    var n=(q('cpNew')&&q('cpNew').value)||'';
    var c=(q('cpConfirm')&&q('cpConfirm').value)||'';
    var msg=q('cpMsg');
    function set(tx,ok){ if(msg){ msg.textContent=tx||''; msg.className=ok===false?'bad':ok===true?'ok':''; } }
    if(!cur){ set('請輸入目前密碼。', false); return; }
    if(!n||!c){ set('請輸入並確認新密碼。', false); return; }
    if(n!==c){ set('兩次輸入的新密碼不一致。', false); return; }
    if(n.length<10){ set('新密碼至少 10 個字元。', false); return; }
    try{
      var res=await fetch('/admin/api/password',{
        method:'POST', credentials:'same-origin', cache:'no-store',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({current_password:cur, new_password:n})
      });
      var body=await res.json().catch(function(){return {};});
      if(!res.ok) throw new Error(body.error||body.message||('HTTP '+res.status));
      set('密碼已更新。', true);
      toast('密碼已更新');
      setTimeout(hideModal, 600);
    }catch(e){
      var m=String((e&&e.message)||e||'');
      if(m.indexOf('current Dashboard password')>=0 || m.indexOf('incorrect')>=0) m='目前密碼不正確。';
      set(m||'變更密碼失敗', false);
    }
  }
  window.tronOpenChangePassword=showModal;
})();
