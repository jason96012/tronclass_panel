import { mountShell } from './design-system/app-shell.js';
import { status } from './design-system/components.js';
import { element } from './design-system/dom.js';
import { navigationGroups, routeMap, routeURL } from './route-map.js';

export const previewVisibility = permission => permission === 'review:accounts';

export function createPreviewShell(main, view) {
  const heading = element('h2','','功能入口');
  heading.id = 'preview-panel-title';
  const close = element('button','icon-button','×');
  close.type = 'button';
  close.setAttribute('aria-label','關閉');
  const panel = element('dialog','',
    element('div','section-head',heading,close),
    element('p','','此功能尚未納入獨立預覽。'));
  panel.setAttribute('aria-labelledby',heading.id);
  close.addEventListener('click',()=>panel.close());
  document.body.append(panel);
  let restore;
  const show = (label, opener) => {
    heading.textContent = label;
    restore = opener;
    panel.showModal();
  };
  panel.addEventListener('close',()=>{
    if (restore?.isConnected) restore.focus();
    restore=null;
  });
  const shell = mountShell(main,{
    title:view.route.label, currentRoute:view.route.parent??view.key,
    groups:navigationGroups, canSee:previewVisibility,
    header:{profile:'示範管理員',controlTitle:'Preview Controls',status:element('span')},
    onNavigate:(item,opener)=>show(item.label,opener)
  });
  const lab = element('a','preview-link');
  document.querySelector('.preview-controls .pop').append(lab);
  return {
    ...shell, show,
    present(next) {
      const parent = next.route.parent;
      const breadcrumb = parent ? {label:routeMap[parent].label,href:routeURL(parent)} : {label:'管理工作區'};
      shell.updatePage({title:next.route.label,breadcrumb,route:parent ?? next.key});
      lab.textContent = next.key==='lab'?'管理總覽 ↗':'Design Lab ↗';
      lab.href = routeURL(next.key==='lab'?'overview':'lab');
      status(shell.health,'獨立示範','good');
    }
  };
}
