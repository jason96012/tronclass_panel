import { routeMap, routeURL, resolveRoute } from './route-map.js';
import { createPreviewShell, previewVisibility } from './preview-shell.js';
import { scenarioControls } from './scenario.js';
import { decorateIcons, element } from './design-system/dom.js';
import { icon } from './design-system/icons.js';
import { placeholder } from './design-system/components.js';

const initial = resolveRoute(location.href);
const first = document.querySelector('main');
const shell = createPreviewShell(first,initial);
const drawer = document.getElementById('drawer');
const preferences = document.querySelector('.preview-controls');
const cached = new Map();
const documents = new Map();
const storageKey = 'tc.golden.v5.navigation';
const historyKey = 'tcGoldenNavigation';
const pendingText = '此表單尚未儲存。確定離開並捨棄變更？';
const trackedFields = {
  overview:['scenario'],
  materials:['scenario','search-files','sort-files','filter-files'],
  accounts:['scenario','search-accounts','filter-accounts'],
  radar:['scenario','permission','radar-variant','show-reason'],
  lab:['lab-width']
};

function readStorage(key) {
  try { return JSON.parse(sessionStorage.getItem(storageKey+':'+key)) ?? {}; }
  catch { return {}; }
}
function writeStorage(key,value) {
  try { sessionStorage.setItem(storageKey+':'+key,JSON.stringify(value)); }
  catch { /* Navigation remains available with storage disabled. */ }
}

let current;
let request;
let pendingHref;
let sequence = 0;
let index = history.state?.[historyKey] ?? 0;
let recoveryIndex = null;
let unloadAttached = false;
const receivedStamp = history.state?.[historyKey] !== undefined;
history.replaceState({...history.state,[historyKey]:index},'',location.href);
history.scrollRestoration = 'manual';

function controlsFor(key, source) {
  const template = source.querySelector('#preview-controls');
  if (template) return template.content.cloneNode(true);
  if (key==='lab'||key==='document') return document.createDocumentFragment();
  return scenarioControls().content;
}

function buildView(match, source, module, payload) {
  const main = source.querySelector('main#'+match.route.id);
  if (!main) throw new Error('invalid preview fragment');
  return { match, main, module, payload, controls:controlsFor(match.key,source),
    dialogs:[...source.querySelectorAll('body > dialog:not(#drawer):not([aria-labelledby=preview-panel-title])')].filter(node=>node.id),
    hooks:null };
}

function fieldValues(key) {
  return Object.fromEntries((trackedFields[key] ?? []).flatMap(id=>{
    const field = document.getElementById(id);
    if (!field) return [];
    return [[id,field.type==='checkbox'?field.checked:field.value]];
  }));
}

function remember() {
  if (!current?.module) return;
  writeStorage(current.match.key,{
    fields:fieldValues(current.match.key), view:current.hooks?.read?.(),
    scroll:window.scrollY
  });
}

function restore(view,saved) {
  for (const id of trackedFields[view.match.key] ?? []) {
    const field = document.getElementById(id);
    const value = saved.fields?.[id];
    if (!field || value === undefined) continue;
    if (field.type==='checkbox') field.checked = value===true;
    else field.value = value;
    field.dispatchEvent(new Event(field.type==='search'?'input':'change'));
  }
  view.hooks?.restore?.(saved.view);
  view.hooks?.resume?.();
}

function beforeUnload(event) {
  if (current?.hooks?.dirty?.()) {
    event.preventDefault();
    event.returnValue = '';
  }
}

function syncUnload() {
  const dirty = Boolean(current?.hooks?.dirty?.());
  if (dirty===unloadAttached) return;
  unloadAttached=dirty;
  if (dirty) window.addEventListener('beforeunload',beforeUnload);
  else window.removeEventListener('beforeunload',beforeUnload);
}

function allowedToLeave() {
  if (current?.hooks?.dirty?.() && !window.confirm(pendingText)) return false;
  return true;
}

function closeContainers() {
  current?.hooks?.discard?.();
  syncUnload();
  if (drawer.open) drawer.close();
  if (preferences.open) preferences.open=false;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  shell.toast.dismiss();
}

function ensureStyle(match) {
  if (!match.route.style) return;
  const url=new URL(match.route.style,routeURL(match.key)).href;
  if ([...document.querySelectorAll('link[rel=stylesheet]')].some(link=>link.href===url)) return;
  const link=element('link');
  link.rel='stylesheet';
  link.href=url;
  document.head.append(link);
}

function addBack(view) {
  const parent=view.match.route.parent;
  if (!parent || view.main.querySelector('.page-back')) return;
  const back=element('a','inline page-back','← 返回'+routeMap[parent].label);
  back.href=routeURL(parent);
  view.main.prepend(back);
}

function scrollToLocation(view,saved, focus) {
  if (focus) {
    const heading=view.main.querySelector('h1');
    if (heading) {
      heading.tabIndex=-1;
      heading.focus({preventScroll:true});
    }
  }
  const id = view.match.url.hash.slice(1);
  let anchor;
  try { anchor = id ? document.getElementById(decodeURIComponent(id)) : null; }
  catch { anchor = null; }
  if (anchor && view.main.contains(anchor)) anchor.scrollIntoView();
  else window.scrollTo(0,saved.scroll??0);
}

function commit(view,{ focus=true, restoreScroll=true }={}) {
  if (current) {
    remember();
    closeContainers();
    current.hooks?.leave?.();
    current.controls=document.createDocumentFragment();
    current.controls.append(...shell.controls.childNodes);
    current.dialogs.forEach(dialog=>dialog.remove());
  }
  const previous=current?.main??first;
  if (previous!==view.main) previous.replaceWith(view.main);
  shell.controls.replaceChildren(view.controls);
  for (const dialog of view.dialogs) if (dialog.ownerDocument!==document || !dialog.isConnected) document.body.append(dialog);
  current=view;
  ensureStyle(view.match);
  addBack(view);
  shell.present(view.match);
  document.title=view.match.route.label+' · TronClass Panel';
  preferences.querySelector('summary').removeAttribute('aria-busy');
  view.main.removeAttribute('aria-busy');
  decorateIcons(view.main,icon);
  view.dialogs.forEach(dialog=>decorateIcons(dialog,icon));
  const saved=readStorage(view.match.key);
  if (view.module && !view.hooks) {
    view.hooks=view.module.mountPage({
      toast:shell.toast, navigate, show:shell.show, url:view.match.url, payload:view.payload,
      isActive:()=>current===view
    }) ?? {};
    restore(view,saved);
  } else {
    view.hooks?.resume?.();
  }
  scrollToLocation(view,restoreScroll?saved:{},focus);
}

function errorView(match,code) {
  const messages={
    401:['示範 Session 已逾時','重新取得頁面前請在正式系統重新登入。'],
    403:['沒有此頁面的權限','請返回工作區，或請管理員檢查授權。'],
    404:['找不到此頁面','請檢查網址，或返回工作區。'],
    network:['頁面暫時無法載入','請確認連線後重試。']
  };
  const [title,detail]=messages[code]??messages.network;
  const retry=element('button','button','重試');
  retry.type='button';
  retry.addEventListener('click',()=>navigate(match.url,{replace:true}));
  const home=element('a','inline page-back','返回工作區');
  home.href=routeURL('overview');
  return {
    match, controls:document.createDocumentFragment(), dialogs:[], hooks:null,
    main:element('main','workspace stack',element('h1','',title),
      placeholder({title:'未載入頁面內容',detail,error:true}),element('div','cluster',retry,home))
  };
}

async function load(match, options, signal) {
  if (match.route.permission && !previewVisibility(match.route.permission)) return errorView(match,403);
  const existing=cached.get(match.key);
  if (existing && match.key!=='document') {
    existing.match=match;
    return existing;
  }
  try {
    const response=await fetch(routeURL(match.key),{signal,redirect:'error',credentials:'same-origin'});
    if (!response.ok) return errorView(match,response.status);
    const type=response.headers.get('content-type')??'';
    if (!type.includes('text/html')) throw new Error('Unexpected fragment content type');
    const source=new DOMParser().parseFromString(await response.text(),'text/html');
    const module=await match.route.load();
    return buildView(match,source,module,options);
  } catch(error) {
    if (signal.aborted) throw error;
    return errorView(match,'network');
  }
}

async function navigate(value,{pop=false,replace=false,document:documentData,focus=true}={}) {
  const match=resolveRoute(value);
  if (!match) return;
  if (!pop && !replace && pendingHref===match.url.href) return;
  if (match.url.href===current?.match.url.href && current.module && !replace) {
    if (request) {
      request.abort();
      sequence++;
      request=null;
      pendingHref=null;
      current.main.removeAttribute('aria-busy');
    }
    if (drawer.open) drawer.close();
    return;
  }
  if (!pop && match.key!==current?.match.key && !allowedToLeave()) return;
  // A different hash on an already mounted route does not destroy its editable content.
  if (current?.module && match.key===current.match.key &&
      match.url.search===current.match.url.search && !request && !replace) {
    if (!pop) history.pushState({[historyKey]:++index},'',match.url);
    current.match=match;
    if (drawer.open) drawer.close();
    scrollToLocation(current,readStorage(match.key),false);
    return;
  }
  if (match.key==='document' && documentData) {
    documents.set(match.url.searchParams.get('id'),documentData);
  }
  request?.abort();
  const operation=new AbortController();
  const ticket=++sequence;
  request=operation;
  pendingHref=match.url.href;
  if (drawer.open) drawer.close();
  current?.main.setAttribute('aria-busy','true');
  try {
    const payloadDocument = match.key==='document' ? documents.get(match.url.searchParams.get('id')) : undefined;
    const view=await load(match,{document:payloadDocument},operation.signal);
    if (ticket!==sequence||operation.signal.aborted) return;
    if (!pop) {
      if (replace) history.replaceState({...history.state,[historyKey]:index},'',match.url);
      else history.pushState({[historyKey]:++index},'',match.url);
    }
    if (view.module && match.key!=='document') cached.set(match.key,view);
    commit(view,{focus,restoreScroll:true});
  } catch(error) {
    if (!operation.signal.aborted) throw error;
  } finally {
    if (ticket===sequence) {
      request=null;
      pendingHref=null;
      current?.main.removeAttribute('aria-busy');
    }
  }
}

// One controller owns internal links and protected close actions; browser defaults
// remain available for modified clicks, downloads and non-preview origins.
document.addEventListener('click',event=>{
  const anchor=event.target.closest('a[href]');
  if (!anchor || event.defaultPrevented || event.button!==0 ||
      event.metaKey||event.ctrlKey||event.altKey||event.shiftKey ||
      anchor.hasAttribute('download') || (anchor.target && anchor.target!=='_self')) return;
  if (resolveRoute(anchor.href)) {
    event.preventDefault();
    navigate(anchor.href);
  }
});
document.addEventListener('click',event=>{
  const editor=document.getElementById('account-editor');
  const close=event.target.closest('[data-close="account-editor"]');
  const rect=event.target===editor ? editor.getBoundingClientRect() : null;
  const backdrop=rect && (event.clientX<rect.left || event.clientX>rect.right ||
    event.clientY<rect.top || event.clientY>rect.bottom);
  if ((close || backdrop) && current?.hooks?.dirty?.()) {
    if (!allowedToLeave()) {
      event.stopImmediatePropagation();
      event.preventDefault();
    } else {
      current.hooks.discard();
      syncUnload();
    }
  }
},true);
document.addEventListener('cancel',event=>{
  if (event.target.id==='account-editor' && current?.hooks?.dirty?.()) {
    if (!allowedToLeave()) event.preventDefault();
    else current.hooks.discard();
    syncUnload();
  }
},true);
document.addEventListener('close',syncUnload,true);
document.addEventListener('input',syncUnload);
document.addEventListener('submit',()=>queueMicrotask(syncUnload));
window.addEventListener('pagehide',remember);
window.addEventListener('popstate',event=>{
  const target=event.state?.[historyKey];
  if (recoveryIndex!==null && target===recoveryIndex) {
    recoveryIndex=null;
    return;
  }
  if (resolveRoute(location.href)?.key!==current?.match.key && !allowedToLeave() && Number.isInteger(target) && target!==index) {
    recoveryIndex=index;
    history.go(index-target);
    return;
  }
  if (Number.isInteger(target)) index=target;
  navigate(location.href,{pop:true});
});
// Keep the parent state across direct links and reload. The document payload is
// deliberately ephemeral; only curated samples resolve after a fresh reload.
const firstModule=await initial.route.load();
const initialView=buildView(initial,document,firstModule);
if (initial.key!=='document') cached.set(initial.key,initialView);
commit(initialView,{focus:false,restoreScroll:receivedStamp||!initial.url.hash});
