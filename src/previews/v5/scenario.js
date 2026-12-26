import { element } from './design-system/dom.js';
import { placeholder, loadingRows } from './design-system/components.js';

export function scenarioControls() {
  const template=document.createElement('template');
  const select=element('select');
  select.id='scenario';
  for(const [value,label] of [['ready','正常資料'],['loading','載入中'],['empty','無資料'],['error','系統異常']]) {
    const option=element('option','',label);
    option.value=value;
    select.append(option);
  }
  template.content.append(element('label','scenario','預覽情境',select));
  return template;
}

export function renderScenario(target, state, ready, emptyTitle) {
  if (state==='ready') {
    target.replaceChildren(ready());
  } else if (state==='loading') {
    target.replaceChildren(loadingRows({list:'accounts',row:'account',count:3,
      leading:()=>[element('span','person skeleton-tile')]}));
  } else {
    const error=state==='error';
    target.replaceChildren(placeholder({title:error?'暫時無法讀取':emptyTitle,
      detail:error?'可在預覽控制中切換情境。':'目前沒有相符的示範資料。',error}));
  }
}
