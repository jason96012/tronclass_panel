import { element } from './dom.js';

export function dataTable(label, columns, rows) {
  const headings = columns.map(column => {
    const heading = element('th','',column);
    heading.scope = 'col';
    return heading;
  });
  const table = element('table','data-table',
    element('thead','',element('tr','',...headings)),
    element('tbody','',...rows.map(row=>element('tr','',...row.map(cell=>element('td','',cell))))));
  const region = element('div','table-scroll',table);
  region.tabIndex = 0;
  region.setAttribute('role','region');
  region.setAttribute('aria-label',label);
  return region;
}

export function actionMenu(label, actions, {context=false, align='end'}={}) {
  const summary = element('summary','icon-button','⋯');
  summary.setAttribute('aria-label',label);
  const menu = element('details','actions-menu',summary,element('div','pop',
    ...actions.map(({text,action,disabled=false})=>{
      const button = element('button','subtle',text);
      button.type='button';
      button.disabled=disabled;
      button.addEventListener('click',()=>{
        menu.open=false;
        summary.focus();
        action();
      });
      return button;
    })));
  menu.dataset.menuAlign=align;
  if (context) menu.setAttribute('data-context-menu','');
  return menu;
}

export function pagination(page, pageCount, update) {
  const nav=element('nav','cluster pagination');
  nav.setAttribute('aria-label','分頁');
  const previous=element('button','button','上一頁');
  const next=element('button','button','下一頁');
  for(const [button,delta] of [[previous,-1],[next,1]]) {
    button.type='button';
    button.disabled=page+delta<1||page+delta>pageCount;
    button.addEventListener('click',()=>update(page+delta));
  }
  const label=element('span','',page+' / '+pageCount);
  label.tabIndex=-1;
  label.setAttribute('role','status');
  label.setAttribute('aria-label','第 '+page+' 頁，共 '+pageCount+' 頁');
  nav.append(previous,label,next);
  return nav;
}
