import { mountShell, byId as $ } from './design-system/app-shell.js';
import { element } from './design-system/dom.js';
import { fileRow, loadingRows, placeholder, status } from './design-system/components.js';

const { toast } = mountShell($('design-lab'), {
  title:'Design Lab', controls:$('preview-controls'), panelMessage:'這是共用對話框，可用 Escape 關閉。',
  groups:[{label:'元件展示',items:[{icon:'home',label:'Design Lab',current:true}]}]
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
