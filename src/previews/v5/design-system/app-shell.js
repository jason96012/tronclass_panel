import { shellMarkup } from './shell-template.js';
import { mountAppearance, mountSidebar } from './appearance.js';
import { mountInteractions } from './interactions.js';
import { createToast } from './components.js';
import { element, decorateIcons } from './dom.js';
import { icon } from './icons.js';

export const byId = id => document.getElementById(id);
const mounted = new WeakMap();

function routeHref(value) {
  if (!value) return null;
  const route = new URL(value, document.baseURI);
  return ['http:', 'https:'].includes(route.protocol) && route.origin === location.origin ? route.href : null;
}

export function mountShell(main, {
  title, groups = [], currentRoute, canSee = () => false, controls, header = {},
  breadcrumb = { label:'管理工作區' }, onNavigate
}) {
  if (mounted.has(main)) return mounted.get(main);
  if (byId('shell')) throw new Error('Only one App Shell may be mounted per document.');
  const parsed = new DOMParser().parseFromString(shellMarkup, 'text/html');
  document.body.append(...Array.from(parsed.body.children, node => document.importNode(node, true)));
  const query = selector => document.querySelector(selector);
  query('[data-tc-content]').replaceWith(main);
  query('[data-tc-brand]').textContent = header.brand ?? 'TronClass Panel';
  query('[data-tc-brand-context]').textContent = header.context ?? '管理工作區';
  query('[data-tc-mobile-brand]').textContent = header.mobileBrand ?? 'TronClass';
  const parent = query('[data-tc-breadcrumb]');
  function updateHeading(label, parentRoute) {
    const href = routeHref(parentRoute.href);
    if (href) {
      const link = element('a', '', parentRoute.label);
      link.href = href;
      parent.replaceChildren(link);
    } else parent.textContent = parentRoute.label;
    query('[data-tc-page-title]').textContent = label;
  }
  updateHeading(title, breadcrumb);
  query('[data-tc-control-title]').textContent = header.controlTitle ?? '外觀設定';
  const preferences = query('.preview-controls summary');
  preferences.setAttribute('aria-label', header.controlTitle ?? '外觀設定');
  preferences.title = header.controlTitle ?? '外觀設定';
  byId('drawerTitle').textContent = header.context ?? '管理工作區';
  if (header.profile) query('[data-tc-profile]').textContent = header.profile;
  else byId('profile').hidden = true;
  if (header.status) byId('health').replaceChildren(header.status);
  else byId('health').hidden = true;

  const slot = query('[data-tc-controls]');
  if (controls) slot.replaceChildren(controls.content.cloneNode(true));

  const drawer = byId('drawer');
  const mobileNav = byId('openNav');
  mobileNav.dataset.dialog = drawer.id;
  function navigation(target) {
    for (const group of groups) {
      const visible = group.items.filter(item => !item.permission || canSee(item.permission));
      if (!visible.length) continue;
      const section = element('div', 'nav-group', element('span', 'nav-label', group.label));
      for (const item of visible) {
        const href = routeHref(item.href);
        const control = element(href ? 'a' : 'button','nav-item',icon(item.icon),element('span','label',item.label));
        if (href) control.href = href;
        else control.type = 'button';
        control.title = item.label;
        control.setAttribute('aria-label', item.label);
        control.dataset.tcRoute = item.id;
        if (item.id === currentRoute) control.setAttribute('aria-current','page');
        if (!href) {
          control.addEventListener('click', () => {
            const fromDrawer = drawer.open;
            if (fromDrawer) drawer.close();
            onNavigate?.(item, fromDrawer ? mobileNav : control);
          });
        }
        section.append(control);
      }
      target.append(section);
    }
  }
  navigation(byId('navigation'));
  navigation(byId('drawerNav'));
  decorateIcons(document.body, icon);
  mountInteractions(document.body);
  mountSidebar(byId('shell'), byId('collapse'));
  mountAppearance(document.documentElement, {
    motion:byId('motion'), ambient:byId('ambientMode'),
    themeButtons:document.querySelectorAll('[data-theme-choice]')
  });
  const shell = {
    toast:createToast(byId('toast')), health:byId('health'), controls:slot,
    updatePage({ title, breadcrumb, route }) {
      updateHeading(title,breadcrumb);
      for (const item of document.querySelectorAll('[data-tc-route]')) {
        if (item.dataset.tcRoute === route) item.setAttribute('aria-current','page');
        else item.removeAttribute('aria-current');
      }
    }
  };
  mounted.set(main,shell);
  return shell;
}
