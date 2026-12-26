import { renderScenario } from './scenario.js';
import { byId as $ } from './design-system/app-shell.js';
import { placeholder } from './design-system/components.js';
import { actionMenu, dataTable, pagination } from './design-system/collections.js';
import { confirmAction } from './design-system/confirm.js';
import { element } from './design-system/dom.js';

export function mountPage({ toast, navigate, isActive }) {
  let rows=[
    {id:'demo-01',name:'示範帳號 A',role:'學員',status:'active'},
    {id:'demo-02',name:'示範帳號 B',role:'助教',status:'active'},
    {id:'demo-03',name:'示範帳號 C',role:'管理員',status:'pending'},
    {id:'demo-04',name:'示範帳號 D',role:'學員',status:'disabled'},
    {id:'demo-05',name:'示範帳號 E',role:'學員',status:'active'},
    {id:'demo-06',name:'示範帳號 F',role:'助教',status:'pending'}
  ];
  const statuses={active:['啟用','good'],pending:['等待',''],disabled:['停用','bad']};
  const pageSize=4;
  let page=1;
  let state='ready';
  let editing=null;

  function badge(account) {
    const [label,tone]=statuses[account.status];
    return element('span','badge '+tone,label);
  }
  function detail(account) {
    $('account-detail-title').textContent=account.name;
    $('account-detail-content').replaceChildren(
      element('p','sample-note','示範資料 · '+account.id),element('p','',account.role),element('p','',badge(account)));
    $('account-detail').showModal();
  }
  function fieldError(name,message='') {
    const control=$('account-'+name);
    const error=$(name+'-error');
    control.setAttribute('aria-invalid',String(Boolean(message)));
    error.textContent=message;
    error.hidden=!message;
  }
  function editor(account) {
    editing=account?.id??null;
    $('account-editor-title').textContent=editing?'編輯示範帳號':'新增示範帳號';
    $('account-name').value=account?.name??'';
    $('account-code').value=account?.id??'';
    $('account-role').value=account?.role??'學員';
    $('account-status').value=account?.status??'active';
    fieldError('name');
    fieldError('code');
    $('account-editor').showModal();
    $('account-form').dataset.dirty='false';
    $('account-name').focus();
  }
  async function toggle(account) {
    const disabled=account.status==='disabled';
    const label=disabled?'啟用':'停用';
    if (!await confirmAction({title:label+'帳號',detail:label+'「'+account.name+'」只會影響本次示範。',confirmLabel:label})) return;
    if (!isActive()) return;
    account.status=disabled?'active':'disabled';
    render();
    $('search-accounts').focus();
    toast.show('示範帳號已'+label);
  }
  function ready() {
    const term=$('search-accounts').value.toLowerCase().trim();
    const filter=$('filter-accounts').value;
    const data=rows.filter(row=>(filter==='all'||row.status===filter)&&
      (row.name.toLowerCase().includes(term)||row.id.toLowerCase().includes(term)));
    if (!data.length) return placeholder({title:'沒有相符帳號',detail:'請調整搜尋文字或狀態。'});
    const total=Math.ceil(data.length/pageSize);
    page=Math.min(page,total);
    const table=dataTable('示範帳號',['姓名','識別碼','角色','狀態','操作'],
      data.slice((page-1)*pageSize,page*pageSize).map(account=>[
        account.name,account.id,account.role,badge(account),
        actionMenu('操作 '+account.name,[
          {text:'查看詳情',action:()=>detail(account)},
          {text:'編輯',action:()=>editor(account)},
          {text:account.status==='disabled'?'啟用':'停用',action:()=>toggle(account)}
        ])
      ]));
    return element('div','stack',table,pagination(page,total,next=>{
      page=next;
      render();
      $('account-content').querySelector('.pagination span').focus();
    }));
  }
  function render() {
    for(const id of ['add-account','search-accounts','filter-accounts']) $(id).disabled=state!=='ready';
    renderScenario($('account-content'),state,ready,'目前沒有帳號');
  }
  $('account-form').addEventListener('input',()=>{ $('account-form').dataset.dirty='true'; });
  $('account-form').addEventListener('submit',event=>{
    event.preventDefault();
    const name=$('account-name').value.trim();
    const id=$('account-code').value.trim();
    const nameError=name?'':'請輸入顯示名稱。';
    let codeError='';
    if (!/^[A-Za-z0-9_-]{3,20}$/.test(id)) codeError='請輸入 3–20 個英數字元、連字號或底線。';
    else if (rows.some(row=>row.id.toLowerCase()===id.toLowerCase()&&row.id!==editing)) codeError='此識別碼已存在。';
    fieldError('name',nameError);
    fieldError('code',codeError);
    if (nameError||codeError) { $(nameError?'account-name':'account-code').focus(); return; }
    const entry={id,name,role:$('account-role').value,status:$('account-status').value};
    const index=rows.findIndex(row=>row.id===editing);
    if (index===-1) rows.unshift(entry);
    else rows[index]=entry;
    $('account-form').dataset.dirty='false';
    $('account-editor').close();
    page=1;
    render();
    $('search-accounts').focus();
    toast.show('示範帳號已儲存');
  });
  $('add-account').addEventListener('click',()=>editor());
  for(const id of ['search-accounts','filter-accounts']) $(id).addEventListener('input',()=>{page=1;render();});
  $('scenario').addEventListener('change',event=>{state=event.target.value;page=1;render();});
  render();
  return {
    dirty() { return $('account-editor').open && $('account-form').dataset.dirty==='true'; },
    discard() { $('account-form').dataset.dirty='false'; },
    resume:render,
    read() { return { page }; },
    restore(data) { if (Number.isInteger(data?.page) && data.page>0) page=data.page; }
  };
}
