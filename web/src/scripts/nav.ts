/**
 * Mobile menu for the navbar (below 1200px). The menu button toggles .is-open on the
 * navbar, which shows the drawer, and opening it moves focus to the first link.
 * Escape, a link click, focus leaving the navbar or growing past the breakpoint closes it.
 */

const OPEN_CLASS = 'is-open';
const DESKTOP_QUERY = '(min-width: 1200px)';

export function initNavMenu(): void {
  const navbar = document.querySelector<HTMLElement>('[data-navbar]');
  const button = navbar?.querySelector<HTMLButtonElement>('[data-nav-menu]');
  const drawer = navbar?.querySelector<HTMLElement>('[data-nav-drawer]');
  if (!navbar || !button || !drawer) return;

  const isOpen = (): boolean => navbar.classList.contains(OPEN_CLASS);

  const setOpen = (open: boolean, restoreFocus = false): void => {
    navbar.classList.toggle(OPEN_CLASS, open);
    document.documentElement.classList.toggle('nav-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    drawer.inert = !open;
    if (open) drawer.querySelector<HTMLElement>('a')?.focus();
    if (!open && restoreFocus) button.focus();
  };

  setOpen(false);

  button.addEventListener('click', () => setOpen(!isOpen()));

  drawer.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) setOpen(false, true);
  });

  // Tab past the last link (or Shift+Tab out of the bar) closes the menu.
  navbar.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (isOpen() && next instanceof Node && !navbar.contains(next)) setOpen(false);
  });

  window.matchMedia(DESKTOP_QUERY).addEventListener('change', (event) => {
    if (event.matches && isOpen()) setOpen(false);
  });
}
