import { shellMarkup } from './shell-template.js';
import { mountAppearance, mountSidebar } from './appearance.js';
import { mountInteractions } from './interactions.js';
import { createToast } from './components.js';
import { element, decorateIcons } from './dom.js';
import { icon } from './icons.js';

export const byId = id => document.getElementById(id);
const mounted = new WeakMap();

export function mountShell(main, { title, groups, controls, panelMessage }) {
  if (mounted.has(main)) return mounted.get(main);
  // Only the internal, static shell template is parsed here.
  const parsed = new DOMParser().parseFromString(shellMarkup, 'text/html');
  const nodes = Array.from(parsed.body.children, node => document.importNode(node, true));
  document.body.append(...nodes);
  document.querySelector('[data-tc-content]').replaceWith(main);
  document.querySelector('[data-tc-page-title]').textContent = title;
  document.querySelector('[data-tc-panel-message]').textContent = panelMessage;
  const slot = document.querySelector('[data-tc-controls]');
  if (controls) slot.replaceWith(controls.content.cloneNode(true));
  else slot.remove();

  function navigation(target) {
    for (const group of groups) {
      const section = element('div', 'nav-group', element('span', 'nav-label', group.label));
      for (const item of group.items) {
        const button = element('button', 'nav-item', icon(item.icon), element('span', 'label', item.label));
        button.type = 'button';
        button.title = item.label;
        button.setAttribute('aria-label', item.label);
        if (item.current) button.setAttribute('aria-current', 'page');
        else button.dataset.panel = item.label;
        section.append(button);
      }
      target.append(section);
    }
  }
  navigation(byId('navigation'));
  navigation(byId('drawerNav'));
  decorateIcons(document.body, icon);

  const drawer = byId('drawer');
  const panel = byId('panel');
  const mobileNav = byId('openNav');
  mobileNav.dataset.dialog = drawer.id;
  let returnToMobile = false;
  panel.addEventListener('close', () => {
    if (returnToMobile) mobileNav.focus();
    returnToMobile = false;
  });
  document.body.addEventListener('click', event => {
    const button = event.target.closest('button[data-panel],#drawerNav [aria-current]');
    if (!button) return;
    if (drawer.open) drawer.close();
    if (!button.dataset.panel) return;
    returnToMobile = drawer.contains(button);
    byId('panelTitle').textContent = button.dataset.panel;
    panel.showModal();
  });

  mountInteractions(document.body);
  mountSidebar(byId('shell'), byId('collapse'));
  mountAppearance(document.documentElement, {
    motion: byId('motion'), ambient: byId('ambientMode'),
    themeButtons: document.querySelectorAll('[data-theme-choice]')
  });
  const shell = { toast: createToast(byId('toast')) };
  mounted.set(main, shell);
  return shell;
}

export const overviewNavigation = [
  { label:'工作區', items:[
    {icon:'home',label:'總覽',current:true}, {icon:'pulse',label:'點名監控'},
    {icon:'calendar',label:'課表'}, {icon:'folder',label:'教材雲端'}
  ] },
  { label:'管理', items:[{icon:'users',label:'帳號管理'}, {icon:'gear',label:'系統維護'}] }
];
