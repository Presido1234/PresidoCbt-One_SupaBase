// Light / dark theme toggle. Saves choice in localStorage; falls back to OS preference.
(function () {
  const root = document.documentElement;
  const STORAGE_KEY = 'cbtTheme';
  const saved = localStorage.getItem(STORAGE_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  let theme = saved || (prefersDark ? 'dark' : 'light');

  function apply(next) {
    theme = next;
    root.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
    const btn = document.getElementById('theme-toggle');
    if (btn) btn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  }

  root.setAttribute('data-theme', theme);

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'theme-toggle';
    btn.className = 'theme-toggle';
    btn.setAttribute('aria-label', 'Toggle light or dark mode');
    btn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    btn.addEventListener('click', () => apply(theme === 'dark' ? 'light' : 'dark'));
    const navActions = document.getElementById('nav-actions') || document.querySelector('.nav-actions');
    if (navActions) {
      navActions.appendChild(btn);
    } else {
      document.body.appendChild(btn);
    }
  });

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
      if (!localStorage.getItem(STORAGE_KEY)) apply(event.matches ? 'dark' : 'light');
    });
  }
})();
