function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    return null;
  }
}

export function mountAppearance(root, { motion, ambient, themeButtons }) {
  const updateTheme = theme => {
    root.dataset.theme = theme;
    for (const button of themeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
    }
  };

  for (const button of themeButtons) {
    button.addEventListener('click', () => {
      updateTheme(button.dataset.themeChoice);
      preference('tc.golden.theme', button.dataset.themeChoice);
    });
  }
  updateTheme(preference('tc.golden.theme') === 'dark' ? 'dark' : 'light');

  const ambientKey = 'tc.golden.v3.ambient';
  const mode = preference(ambientKey);
  ambient.value = ['off', 'soft'].includes(mode) ? mode : 'subtle';
  root.dataset.ambient = ambient.value;
  ambient.addEventListener('change', () => {
    root.dataset.ambient = ambient.value;
    preference(ambientKey, ambient.value);
  });

  const updateMotion = () => root.toggleAttribute('data-paused', motion.checked || document.hidden);
  motion.checked = preference('tc.golden.pause') === '1';
  motion.addEventListener('change', () => {
    preference('tc.golden.pause', motion.checked ? '1' : '0');
    updateMotion();
  });
  document.addEventListener('visibilitychange', updateMotion);
  updateMotion();
}

export function mountSidebar(shell, toggle) {
  const key = 'tc.golden.v3.rail';
  function setCompact(compact) {
    shell.classList.toggle('compact', compact);
    const label = compact ? '展開側欄' : '收合側欄';
    toggle.setAttribute('aria-expanded', String(!compact));
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.querySelector('.label').textContent = label;
  }
  setCompact(preference(key) === '1');
  toggle.addEventListener('click', () => {
    const compact = !shell.classList.contains('compact');
    setCompact(compact);
    preference(key, compact ? '1' : '0');
  });
}
