import { renderScenario } from './scenario.js';
import { byId as $ } from './design-system/app-shell.js';
import { status, skeleton } from './design-system/components.js';
import { dataTable } from './design-system/collections.js';
import { element } from './design-system/dom.js';

export function mountPage({ toast, navigate, isActive }) {
  let state='ready';
  let showing=false;
  const outcomes={
    waiting:['示範 · 等待','','等待課程開放點名。'],
    success:['示範 · 成功','good','此範例代表已完成點名。'],
    failure:['示範 · 失敗','bad','此範例代表本次未完成。'],
    error:['示範 · 異常','bad','此範例代表服務狀態無法取得。']
  };
  const history=[
    ['05/18 10:10','資料庫系統','success'],
    ['05/17 14:05','軟體工程','failure'],
    ['05/17 09:15','人機互動','waiting'],
    ['05/16 13:20','資料科學導論','error']
  ];
  const permissions={
    'not-requested':['未請求定位權限',''],
    granted:['示範 · 已允許','good'],
    denied:['示範 · 已拒絕','bad']
  };
  function render() {
    const [label,tone,detail]=outcomes[$('radar-variant').value];
    const states={loading:'讀取中',empty:'沒有資料',error:'示範 · 系統異常'};
    status($('radar-health'),state==='ready'?(showing?label:'示範 · 已停止'):states[state],
      state==='ready'&&showing?tone:state==='error'?'bad':'');
    status($('location-health'),...permissions[$('permission').value]);
    const prefix='獨立預覽 · 未連接定位或點名服務';
    $('radar-note').textContent=showing&&state==='ready'&&$('show-reason').checked?prefix+'。'+detail:prefix;
    $('radar-start').disabled=state!=='ready'||showing;
    $('radar-stop').disabled=state!=='ready'||!showing;

    const stats=[['成功','1'],['失敗','1'],['等待','1'],['異常','1']];
    $('radar-metrics').setAttribute('aria-busy',String(state==='loading'));
    $('radar-metrics').replaceChildren(element('div','kpis',...stats.map(([key,value])=>
      element('div','metric',element('h3','',key),element('div','number',
        state==='ready'?value:state==='loading'?skeleton():state==='empty'?'0':'—')))));
    renderScenario($('radar-history'),state,()=>dataTable('示範點名紀錄',['時間','課程','結果'],history.map(([time,course,result])=>{
      const badge=element('span','badge '+outcomes[result][1],outcomes[result][0]);
      return [time,course,badge];
    })),'目前沒有點名紀錄');
  }
  $('radar-start').addEventListener('click',()=>{showing=true;render();toast.show('已開始展示示範狀態');});
  $('radar-stop').addEventListener('click',()=>{showing=false;render();toast.show('已停止狀態展示');});
  $('scenario').addEventListener('change',event=>{state=event.target.value;showing=false;render();});
  for (const id of ['permission','radar-variant','show-reason']) $(id).addEventListener('change',render);
  render();
  return {
    leave() { showing=false; render(); }
  };
}
