(() => {
  'use strict';
  const root = document.documentElement;
  const initialId = root.dataset.workspaceRoute;
  if (!initialId || root.dataset.auth !== 'ok' || window.TronclassWorkspace) return;

  const registered = new Map();
  const positions = new Map();
  const localDashboardViews = new Set(['overview', 'accounts', 'rollcall', 'maintenance']);
  const routeScope = new AbortController();
  let currentScope = new AbortController();
  let current = initialId;
  let replaying = false;
  let warningAttached = false;
  let disposed = false;
  let catalog = [];
  let ambient;
  const chrome = document.createElement('div');
  chrome.className = 'tc6-page-head';
  const crumbs = document.createElement('nav');
  crumbs.className = 'tc6-breadcrumb';
  crumbs.setAttribute('aria-label', '頁面位置');
  chrome.append(crumbs);

  function routeFromLocation() {
    if (initialId !== 'overview') return initialId;
    switch (location.hash) {
      case '#accounts': return 'accounts';
      case '#rollcall': return 'attendance';
      case '#maintenance': return 'maintenance';
      default: return 'overview';
    }
  }

  function safeLink(route, className) {
    const url = new URL(route.url, location.origin);
    if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) return null;
    const link = document.createElement('a');
    if (className) link.className = className;
    link.href = url.href;
    link.textContent = route.title;
    return link;
  }

  function display(id) {
    const route = catalog.find(candidate => candidate.id === id);
    if (!route) return;
    const byId = key => catalog.find(candidate => candidate.id === key);
    const chain = [route];
    const seen = new Set([route.id]);
    for (let parent = byId(route.parent); parent && !seen.has(parent.id); parent = byId(parent.parent)) {
      chain.unshift(parent);
      seen.add(parent.id);
    }

    const items = [];
    for (const entry of chain) {
      if (items.length) {
        const separator = document.createElement('span');
        separator.textContent = '/';
        separator.setAttribute('aria-hidden', 'true');
        items.push(separator);
      }
      const node = entry !== route && entry.url ? safeLink(entry) : document.createElement('span');
      if (!node) continue;
      node.textContent = entry.breadcrumb;
      if (entry === route) node.setAttribute('aria-current', 'page');
      items.push(node);
    }
    crumbs.replaceChildren(...items);
    chrome.querySelector('.tc6-back')?.remove();
    const parent = byId(route.back);
    const back = parent?.url && safeLink(parent, 'tc6-back');
    if (back) {
      back.textContent = '← 返回' + parent.title;
      chrome.prepend(back);
    }
    document.title = route.title + ' · TronClass Panel';
    if (initialId === 'overview') {
      for (const link of document.querySelectorAll('.tab[data-view]')) {
        if (link.dataset.view === (location.hash.slice(1) || 'overview')) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    }
  }

  function dirty() {
    return registered.get(current)?.dirty?.() === true;
  }

  function beforeUnload(event) {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  function updateDirty() {
    const needed = dirty();
    if (needed === warningAttached) return;
    warningAttached = needed;
    if (needed) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  function permitLeave() {
    return !dirty() || window.confirm('尚未儲存變更，確定離開此頁面？');
  }

  function changeView(destination) {
    if (destination === current) return;
    positions.set(current, scrollY);
    const owner = registered.get(current);
    currentScope.abort();
    owner?.leave?.();
    owner?.dispose?.();
    currentScope = new AbortController();
    current = destination;
    registered.get(current)?.resume?.(currentScope.signal);
    updateDirty();
    display(current);
    requestAnimationFrame(() => scrollTo(0, positions.get(current) ?? 0));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    currentScope.abort();
    routeScope.abort();
    registered.get(current)?.leave?.();
    registered.get(current)?.dispose?.();
    registered.clear();
    positions.clear();
    if (warningAttached) window.removeEventListener('beforeunload', beforeUnload);
  }

  // Page owners register explicit lifecycle hooks. The controller never
  // intercepts API requests or restarts sessions, upload, SSE or scanning.
  window.TronclassWorkspace = Object.freeze({
    register(id, owner) {
      if (disposed || registered.has(id)) return false;
      registered.set(id, owner);
      if (id === current) owner.resume?.(currentScope.signal);
      updateDirty();
      return true;
    },
    updateDirty,
    routes() { return catalog.slice(); }
  });

  document.addEventListener('click', event => {
    if (replaying || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (initialId === 'overview') {
      const trigger = event.target.closest('.tab[data-view], button[data-switch]');
      const view = trigger?.dataset.view ?? trigger?.dataset.switch;
      if (localDashboardViews.has(view) && location.hash !== '#' + view) {
        if (!permitLeave()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        // The existing Dashboard owns activation and still replaces its hash.
        // Seed a history entry before its existing, synchronous click handler.
        history.pushState(null, '', '#' + view);
        queueMicrotask(() => changeView(routeFromLocation()));
      }
    }
  }, {capture:true, signal:routeScope.signal});

  window.addEventListener('popstate', () => {
    if (initialId !== 'overview' || !localDashboardViews.has(location.hash.slice(1) || 'overview')) return;
    const destination = routeFromLocation();
    if (destination === current) return;
    if (!permitLeave()) {
      const route = catalog.find(candidate => candidate.id === current);
      if (route?.url) {
        const url = new URL(route.url,location.origin);
        history.pushState(null,'',location.pathname+location.search+url.hash);
      }
      return;
    }
    const view = location.hash.slice(1) || 'overview';
    const trigger = [...document.querySelectorAll('.tab[data-view]')].find(button => button.dataset.view === view);
    if (!trigger || trigger.hidden || trigger.disabled) return;
    replaying = true;
    try { trigger.click(); } finally { replaying = false; }
    changeView(destination);
  }, {signal:routeScope.signal});

  window.addEventListener('pagehide', dispose, {once:true});
  // A restored document may contain an expired session or a prior role. The
  // original Rust handler must revalidate before this controller can be reused.
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      chrome.hidden = true;
      ambient?.remove();
      location.reload();
    }
  });
  window.addEventListener('tronclass:runtime:clear-status-cache', () => {
    positions.clear();
  }, {signal:routeScope.signal});

  function startAmbient() {
    ambient = document.createElement('div');
    ambient.className = 'tc6-ambient';
    ambient.setAttribute('aria-hidden','true');
    for (let index=0; index<3; index++) ambient.append(document.createElement('i'));
    document.body.prepend(ambient);
    try {
      const mode = localStorage.getItem('tc.golden.v3.ambient');
      root.dataset.workspaceAmbient = ['off','soft'].includes(mode) ? mode : 'subtle';
    } catch {
      root.dataset.workspaceAmbient = 'subtle';
    }
    const pause = () => root.toggleAttribute('data-workspace-paused',document.hidden);
    document.addEventListener('visibilitychange',pause,{signal:routeScope.signal});
    pause();
  }

  async function mount() {
    const target = document.querySelector('main, header.top-header');
    if (!target) return;
    try {
      const response = await fetch('/admin/static/workspace/routes.json', {
        credentials:'same-origin', redirect:'error', signal:routeScope.signal
      });
      if (!response.ok) return;
      const routes = await response.json();
      if (!Array.isArray(routes) || disposed) return;
      // Display-only selection. The underlying route handlers still decide access.
      catalog = routes.filter(route => route.permission !== 'admin' || root.dataset.admin === '1');
      current = routeFromLocation();
      if (initialId === 'overview') target.prepend(chrome);
      else if (target.matches('header')) target.after(chrome);
      else target.prepend(chrome);
      display(current);
      startAmbient();
    } catch {
      // Existing navigation remains usable if optional navigation metadata is unavailable.
    }
  }
  mount();
})();
