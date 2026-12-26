const mounted = new WeakSet();

export function mountInteractions(root) {
  if (mounted.has(root)) return;
  mounted.add(root);

  root.addEventListener('click', event => {
    const closer = event.target.closest('[data-close]');
    const opener = event.target.closest('[data-dialog]');
    if (closer) document.getElementById(closer.dataset.close)?.close();
    if (opener) document.getElementById(opener.dataset.dialog)?.showModal();
    if (event.target instanceof HTMLDialogElement) {
      const bounds = event.target.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) event.target.close();
    }
  });

  // Native details gives keyboard activation on the summary. Restore focus on Escape.
  root.addEventListener('keydown', event => {
    const details = event.target.closest('details[open]');
    if (event.key === 'Escape' && details) {
      event.preventDefault();
      details.open = false;
      details.querySelector('summary').focus();
    }
    const menu = event.target.closest('[data-context-menu]');
    if (!menu?.open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.querySelectorAll('.pop button:not(:disabled)')];
    if (!items.length) return;
    const next = items.indexOf(document.activeElement) + (event.key === 'ArrowUp' ? -1 : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      document.activeElement === menu.querySelector('summary') && event.key === 'ArrowUp' ?
        items.length - 1 : (next + items.length) % items.length;
    event.preventDefault();
    items[index].focus();
  });

  root.addEventListener('contextmenu', event => {
    const menu = event.target.closest('[data-context-menu]');
    if (!menu) return;
    event.preventDefault();
    menu.open = true;
    menu.querySelector('.pop button:not(:disabled)')?.focus();
  });
}
