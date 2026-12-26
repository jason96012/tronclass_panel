import { sampleDocuments } from './document-data.js';
import { renderScenario } from './scenario.js';
import { byId as $ } from './design-system/app-shell.js';
import { icon } from './design-system/icons.js';
import { element } from './design-system/dom.js';
import { fileRow, placeholder } from './design-system/components.js';
import { actionMenu, dataTable } from './design-system/collections.js';
import { confirmAction } from './design-system/confirm.js';

export function mountPage({ toast, navigate, isActive }) {
  let files=sampleDocuments.map(file=>({...file}));
  let nextId=5;
  let mode='grid';
  let state='ready';
  let uploadTimer;
  const selected=new Set();

  function preview(file) {
    const url=new URL('./document.html',location.href);
    url.searchParams.set('id',String(file.id));
    navigate(url,{document:file});
  }

  async function remove(ids) {
    if (!await confirmAction({title:'移除教材',detail:'將從本次預覽移除 '+ids.length+' 個項目。',confirmLabel:'移除'})) return;
    if (!isActive()) return;
    files=files.filter(file=>!ids.includes(file.id));
    ids.forEach(id=>selected.delete(id));
    render();
    $('search-files').focus();
    toast.show('已移除示範教材');
  }

  function checkbox(file) {
    const control=element('input');
    control.type='checkbox';
    control.checked=selected.has(file.id);
    control.setAttribute('aria-label','選取 '+file.name);
    control.addEventListener('change',()=>{
      if (control.checked) selected.add(file.id);
      else selected.delete(file.id);
      updateSelection();
    });
    return control;
  }
  function menu(file) {
    return actionMenu('操作 '+file.name,[
      {text:'預覽',action:()=>preview(file)},
      {text:'移除',action:()=>remove([file.id])}
    ],{context:true});
  }

  function tile(file) {
    const thumb=element('div','document-thumb');
    thumb.setAttribute('aria-hidden','true');
    thumb.append(file.folder?icon('folder'):
      element('div','',element('strong','','教材'),element('p','',file.text.slice(0,34))));
    const open=element('button','inline',file.folder?'查看內容 ↗':'預覽 ↗');
    open.type='button';
    open.addEventListener('click',()=>preview(file));
    const card=element('article','card stack file-tile',
      element('div','row-menu',checkbox(file),menu(file)),thumb,
      fileRow({name:file.name,detail:file.updated,folder:file.folder}),open);
    card.addEventListener('contextmenu',event=>{
      const actions=card.querySelector('details');
      if (actions.contains(event.target)) return;
      event.preventDefault();
      actions.open=true;
      actions.querySelector('.pop button').focus();
    });
    return card;
  }

  function ready() {
    const query=$('search-files').value.trim().toLowerCase();
    const filter=$('filter-files').value;
    const matches=files.filter(file=>file.name.toLowerCase().includes(query) &&
      (filter==='all'||file.folder===(filter==='folder')));
    matches.sort($('sort-files').value==='name' ?
      (a,b)=>a.name.localeCompare(b.name,'zh-Hant') : (a,b)=>b.updated.localeCompare(a.updated));
    if (!matches.length) return placeholder({title:'沒有相符教材',detail:'請改用其他名稱或類型。'});
    if (mode==='grid') return element('div','file-grid',...matches.map(tile));
    return dataTable('教材清單',['選取','名稱','更新','操作'],matches.map(file=>[
      checkbox(file),fileRow({name:file.name,detail:file.folder?'資料夾':'文件',folder:file.folder}),file.updated,menu(file)
    ]));
  }

  function updateSelection() {
    $('bulk-tools').hidden=state!=='ready'||!selected.size;
    $('selection').textContent='已選取 '+selected.size+' 個項目';
  }
  function render() {
    const disabled=state!=='ready';
    for (const id of ['search-files','filter-files','sort-files','grid-view','list-view','upload','upload-folder']) {
      $(id).disabled=disabled||(Boolean(uploadTimer)&&['upload','upload-folder'].includes(id));
    }
    $('grid-view').setAttribute('aria-pressed',String(mode==='grid'));
    $('list-view').setAttribute('aria-pressed',String(mode==='list'));
    updateSelection();
    renderScenario($('file-content'),state,ready,'目前沒有教材');
  }
  function upload(folder) {
    if (state!=='ready'||uploadTimer) return;
    $('upload-options').open=false;
    $('upload-state').hidden=false;
    $('upload-caption').textContent=folder?'示範資料夾上傳':'示範文件上傳';
    const progress=$('upload-progress');
    progress.value=0;
    uploadTimer=setInterval(()=>{
      progress.value+=20;
      if (progress.value<100) return;
      clearInterval(uploadTimer);
      uploadTimer=null;
      const id=nextId++;
      files.push({id,folder,name:(folder?'示範資料夾 ':'示範教材 ')+id+(folder?'':'.txt'),
        updated:'2026-05-19',text:'這是本地預覽產生的示範內容。'});
      render();
      toast.show('示範上傳完成');
    },150);
    render();
  }

  $('scenario').addEventListener('change',event=>{
    state=event.target.value;
    selected.clear();
    clearInterval(uploadTimer);
    uploadTimer=null;
    $('upload-state').hidden=true;
    render();
  });
  for (const id of ['search-files','sort-files','filter-files']) $(id).addEventListener('input',render);
  $('grid-view').addEventListener('click',()=>{mode='grid';render();});
  $('list-view').addEventListener('click',()=>{mode='list';render();});
  $('clear-selection').addEventListener('click',()=>{selected.clear();render();$('search-files').focus();});
  $('bulk-remove').addEventListener('click',()=>remove([...selected]));
  $('upload').addEventListener('click',()=>upload(false));
  $('upload-folder').addEventListener('click',()=>upload(true));
  render();
  return {
    leave() {
      clearInterval(uploadTimer);
      uploadTimer=null;
      $('upload-state').hidden=true;
      render();
    },
    resume:render,
    read() { return { mode }; },
    restore(data) { if (data?.mode==='list') mode='list'; }
  };
}
