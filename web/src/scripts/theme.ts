/** localStorage key for the saved theme. BaseLayout's head script reads it before first paint. */
export const THEME_STORAGE_KEY = 'sedena-theme';

export type Theme = 'light' | 'dark';

const TOGGLE_SELECTOR = '[data-theme-toggle]';

function readTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.dataset.theme = 'dark';
  } else {
    delete root.dataset.theme;
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>(TOGGLE_SELECTOR)) {
    button.setAttribute('aria-pressed', String(theme === 'dark'));
  }
}

function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked (private mode, strict settings). The toggle still works on this page.
  }
}

/** Wires every [data-theme-toggle] button to flip data-theme="dark" on <html> and save the choice. */
export function initThemeToggle(): void {
  applyTheme(readTheme());

  for (const button of document.querySelectorAll<HTMLButtonElement>(TOGGLE_SELECTOR)) {
    button.addEventListener('click', () => {
      const next: Theme = readTheme() === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      saveTheme(next);
    });
  }

  // Keep other open tabs in step.
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY) {
      applyTheme(event.newValue === 'dark' ? 'dark' : 'light');
    }
  });
}
