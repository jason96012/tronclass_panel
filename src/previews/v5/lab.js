import { byId as $ } from './design-system/app-shell.js';
import { element } from './design-system/dom.js';
import { fileRow, loadingRows, placeholder, status } from './design-system/components.js';

import { pagination } from './design-system/collections.js';
import { confirmAction } from './design-system/confirm.js';

export function mountPage({ toast, show }) {
  $('design-lab').addEventListener('click',event=>{
    const action=event.target.closest('[data-panel]');
    if (action) show(action.dataset.panel,action);
  });
  status($('health'),'獨立示範','good');
  status($('lab-health'),'運行中','good');
  $('file-folder').append(fileRow({name:'課堂講義',detail:'資料夾',folder:true}));
  $('file-doc').append(fileRow({name:'課程大綱.pdf',detail:'PDF · 240 KB'}));
  $('lab-empty').append(placeholder({title:'沒有檔案',detail:'新增檔案後會顯示在這裡。'}));
  $('lab-error').append(placeholder({title:'暫時無法讀取',detail:'請稍後再試。',error:true}));
  $('lab-skeleton').append(loadingRows({
    list:'accounts',row:'account',count:2,
    leading:()=>[element('span','person skeleton-tile')]
  }));
  $('lab-width').addEventListener('change', event => {
    $('design-lab').dataset.sampleWidth = event.target.value;
  });
  $('design-lab').addEventListener('click', event => {
    const action = event.target.closest('button[data-message]');
    if (!action) return;
    const parent = action.closest('details');
    if (parent) {
      parent.open = false;
      parent.querySelector('summary').focus();
    }
    toast.show(action.dataset.message);
  });

  function showPage(page) {
    $('lab-pages').replaceChildren(pagination(page,3,next=>{
      showPage(next);
      $('lab-pages').querySelector('.pagination span').focus();
    }));
  }
  showPage(1);
  $('lab-confirm').addEventListener('click',async()=>{
    if (await confirmAction({title:'確認示範',detail:'共用確認對話框會將選擇傳回呼叫端。'})) {
      toast.show('已確認示範操作');
    }
  });
}
