import { element } from './dom.js';
import { icon } from './icons.js';

export function status(target, label, tone = '') {
  const dot = element('i', 'dot');
  dot.setAttribute('aria-hidden', 'true');
  target.className = ['health', tone].filter(Boolean).join(' ');
  target.title = label;
  target.replaceChildren(dot, element('span', 'health-label', label));
}

export function placeholder({ title, detail, error = false }) {
  const node = element('div', 'placeholder',
    element('span', error ? 'event-icon bad' : 'event-icon', icon(error ? 'alert' : 'inbox')),
    element('div', '', element('strong', '', title), element('p', '', detail)));
  if (error) node.setAttribute('role', 'status');
  return node;
}

export function skeleton(className = '') {
  return element('i', 'skeleton ' + className);
}

export function loadingRows({ list, row, count, leading }) {
  const items = Array.from({ length: count }, () =>
    element('li', row + ' skeleton-row', ...leading(),
      element('div', '', skeleton(), skeleton('short')), skeleton('row-tail')));
  const rows = element('ul', list, ...items);
  rows.setAttribute('aria-hidden', 'true');
  const wrapper = element('div', '', rows);
  wrapper.setAttribute('role', 'status');
  wrapper.setAttribute('aria-label', '載入中');
  return wrapper;
}

export function createToast(target) {
  let timeout;
  function dismiss() {
    clearTimeout(timeout);
    target.classList.remove('visible');
  }
  return {
    dismiss,
    show(message) {
      dismiss();
      target.textContent = message;
      target.classList.add('visible');
      timeout = setTimeout(dismiss, 2600);
    }
  };
}

export function fileRow({ name, detail, folder = false }) {
  const graphic = icon(folder ? 'folder' : 'book');
  return element('div', 'file-row',
    element('span', 'file-icon' + (folder ? ' is-folder' : ''), graphic),
    element('div', '', element('strong', '', name), element('p', '', detail)));
}
