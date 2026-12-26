export function element(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className.trim();
  node.append(...children);
  return node;
}

export function decorateIcons(root, icon) {
  root.querySelectorAll('[data-icon]').forEach(node => node.replaceChildren(icon(node.dataset.icon)));
}
