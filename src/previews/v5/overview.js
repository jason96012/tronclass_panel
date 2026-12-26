import { byId as $ } from './design-system/app-shell.js';
import { element } from './design-system/dom.js';
import { icon } from './design-system/icons.js';
import { status, placeholder, skeleton, loadingRows } from './design-system/components.js';

export function mountPage({ toast, navigate, show }) {

  const courses = [['09:10','資料庫系統','09:10–10:00 · 工學館 E205'],['11:10','人機互動','11:10–12:00 · 設計館 D301'],['14:10','軟體工程','14:10–15:00 · 工學館 E402']];
  const events = [['check','資料庫系統','QR Code 點名 · 已完成','09:15','good'],['pulse','人機互動','偵測到數字點名','08:56',''],['alert','資料科學導論','點名連線逾時','08:42','bad']];
  const accounts = [['林','林同學','淡江大學'],['陳','陳同學','輔仁大學']];
  let state = 'ready';
  let running = true;
  let busy = false;
  let actionTimer;

  const body = (title, detail) => element('div', '', element('h3', '', title), element('p', '', detail));

  function renderSection(id, ready, layout, title, detail) {
    let content;
    if (state === 'ready') content = ready();
    else if (state === 'loading') content = loadingRows(layout);
    else if (state === 'error') content = placeholder({title:'暫時無法讀取',detail:'可切換預覽情境查看正常畫面。',error:true});
    else content = placeholder({title,detail});
    $(id).replaceChildren(content);
  }

  function render() {
    const ready = state === 'ready';
    const loading = state === 'loading';
    const empty = state === 'empty';
    $('notice').hidden = state !== 'error';
    $('kpis').setAttribute('aria-busy', String(loading));
    status($('health'),ready||empty?'示範 · 服務正常':loading?'示範 · 讀取中':'示範 · 服務異常',ready||empty?'good':loading?'':'bad');
    status($('monitorHealth'),ready?(running?'運行中':'已暫停'):loading?'讀取中':empty?'無監控帳號':'狀態無法取得',ready&&running?'good':state==='error'?'bad':'');
    $('monitorNote').textContent = ready ? (running?'2 個示範帳號正在監控':'2 個示範帳號已暫停') : loading?'正在讀取監控狀態。':empty?'目前沒有可監控的帳號。':'目前無法取得監控狀態。';
    $('check').disabled = !ready || busy || !running;
    $('check').textContent = busy?'檢查中…':'立即檢查';
    $('toggleMonitor').disabled = !ready || busy;
    $('toggleMonitor').textContent = running?'暫停監控':'啟動監控';
    $('reauth').disabled = !ready || busy;

    const metrics = [['帳號總數','2','已建立帳號'],['運行中',running?'2':'0','目前監控帳號'],['偵測中','1','過去 30 分鐘'],['連續失敗','1','各帳號次數加總']];
    $('kpis').replaceChildren(...metrics.map(([title,value,detail]) =>
      element('div','metric',element('h2','',title),element('div','number',
        ready ? value : empty ? '0' : loading ? skeleton() : '—'),element('p','',detail))));

    renderSection('agenda', () => element('ol','agenda-list',...courses.map(([time,title,detail], index) => {
      const next = index === 1;
      const track = element('span','agenda-track');
      track.setAttribute('aria-hidden','true');
      const row = element('li',next?'agenda-row next':'agenda-row',element('time','',time),track,body(title,detail));
      if (next) row.append(element('span','badge','下一堂'));
      return row;
    })), {list:'agenda-list',row:'agenda-row',count:3,leading:()=>[skeleton('short'),element('span','agenda-track')]},
    '今日沒有排課','有課程時會依上課時間排列。');

    renderSection('events', () => element('ol','events',...events.map(([graphic,title,detail,time,tone]) =>
      element('li','event',element('span','event-icon '+tone,icon(graphic)),body(title,detail),element('time','',time)))),
      {list:'events',row:'event',count:3,leading:()=>[element('span','event-icon skeleton-tile')]},
      '沒有近期點名','有活動時會顯示最新的偵測及結果。');

    renderSection('accounts', () => element('ul','accounts',...accounts.map(([initial,name,school]) => {
      const person = element('span','person',initial);
      person.setAttribute('aria-hidden','true');
      return element('li','account',person,body(name,school),element('span',running?'badge good':'badge',running?'運行中':'已暫停'));
    })), {list:'accounts',row:'account',count:2,leading:()=>[element('span','person skeleton-tile')]},
     '還沒有帳號','已有帳號會出現在這裡。');
  }

  $('overview').addEventListener('click', event=>{
    const action=event.target.closest('[data-panel]');
    if (!action) return;
    const destination={ '教材雲端':'./materials.html', '帳號管理':'./accounts.html' }[action.dataset.panel];
    if (destination) navigate(destination);
    else show(action.dataset.panel,action);
  });
  $('scenario').addEventListener('change', event => {
    clearTimeout(actionTimer);
    busy = false;
    toast.dismiss();
    state = event.target.value;
    render();
  });
  $('check').addEventListener('click', () => {
    busy = true;
    render();
    actionTimer = setTimeout(() => {
      busy = false;
      render();
      toast.show('示範檢查完成');
    }, 850);
  });
  $('toggleMonitor').addEventListener('click', () => {
    running = !running;
    render();
    toast.show(running?'示範監控已啟動':'示範監控已暫停');
  });
  $('reauth').addEventListener('click', () => {
    $('monitorOptions').open = false;
    $('monitorOptions').querySelector('summary').focus();
    toast.show('示範重新登入完成');
  });
  render();
  return {
    resume:render,
    leave() { clearTimeout(actionTimer); busy=false; render(); }
  };
}
