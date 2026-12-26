import { byId } from './design-system/app-shell.js';
import { element } from './design-system/dom.js';
import { placeholder } from './design-system/components.js';
import { sampleDocuments } from './document-data.js';

export function mountPage({ url, payload }) {
  const id = url.searchParams.get('id');
  const file = payload?.document ?? sampleDocuments.find(item=>String(item.id)===id);
  const content = byId('document-content');
  if (!file) {
    content.replaceChildren(placeholder({
      title:'找不到教材', detail:'請返回教材雲端確認檔案。', error:true
    }));
    return;
  }
  content.replaceChildren(
    element('h2','',file.name),
    element('p','sample-note',file.folder?'示範資料夾內容摘要':'示範文件文字預覽'),
    element('p','document-preview',file.text)
  );
}
