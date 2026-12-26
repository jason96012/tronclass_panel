import { element } from './dom.js';

export function confirmAction({ title, detail, confirmLabel='確認', opener=document.activeElement }) {
  const heading = element('h2','',title);
  heading.id='tc-confirm-title';
  const action = element('button','primary',confirmLabel);
  const cancel = element('button','button','取消');
  action.type=cancel.type='button';
  const dialog = element('dialog','stack',heading,element('p','',detail),element('div','cluster',cancel,action));
  dialog.setAttribute('aria-labelledby',heading.id);
  document.body.append(dialog);
  return new Promise(resolve=>{
    cancel.addEventListener('click',()=>dialog.close('cancel'));
    action.addEventListener('click',()=>dialog.close('confirm'));
    dialog.addEventListener('close',()=>{
      const confirmed=dialog.returnValue==='confirm';
      dialog.remove();
      if (opener?.isConnected) opener.focus();
      resolve(confirmed);
    },{once:true});
    dialog.showModal();
    cancel.focus();
  });
}
