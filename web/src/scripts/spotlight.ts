/**
 * Tabs for [data-spotlight]: click or arrow keys select a night; the panels cross-fade in CSS.
 * It advances on its own every 6s until the visitor selects one.
 */

const ADVANCE_MS = 6000;
const ACTIVE_CLASS = 'is-active';

function setup(root: HTMLElement): void {
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotlight-tab]'));
  const panels = Array.from(root.querySelectorAll<HTMLElement>('[data-spotlight-panel]'));
  if (tabs.length === 0 || tabs.length !== panels.length) return;

  let active = Math.max(
    0,
    tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
  );
  let timer: number | undefined;

  const select = (index: number, focus = false): void => {
    active = (index + tabs.length) % tabs.length;
    tabs.forEach((tab, position) => {
      const selected = position === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      panels[position]?.classList.toggle(ACTIVE_CLASS, selected);
    });
    if (focus) tabs[active]?.focus();
  };

  const stopAdvancing = (): void => {
    if (timer === undefined) return;
    window.clearInterval(timer);
    timer = undefined;
  };

  tabs.forEach((tab, position) => {
    tab.addEventListener('click', () => {
      stopAdvancing();
      select(position);
    });
  });

  root.querySelector('[role="tablist"]')?.addEventListener('keydown', (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        next = active + 1;
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        next = active - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    stopAdvancing();
    select(next, true);
  });

  select(active);
  timer = window.setInterval(() => select(active + 1), ADVANCE_MS);
}

export function initSpotlights(): void {
  for (const root of document.querySelectorAll<HTMLElement>('[data-spotlight]')) setup(root);
}
