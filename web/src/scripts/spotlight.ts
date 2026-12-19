/**
 * Tabs for [data-spotlight]: click or arrow keys select a night; the panels cross-fade in CSS.
 * It advances on its own every 6s until the visitor selects one. The advance waits while the
 * pointer is over it or focus is inside it, and while its Pause button is on. With reduced
 * motion on it never starts.
 */
import { initMotionToggle, prefersReducedMotion } from './motion';

const ADVANCE_MS = 6000;
const ACTIVE_CLASS = 'is-active';

function setup(root: HTMLElement): void {
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotlight-tab]'));
  const panels = Array.from(root.querySelectorAll<HTMLElement>('[data-spotlight-panel]'));
  if (tabs.length === 0 || tabs.length !== panels.length) return;
  const toggle = root.querySelector<HTMLButtonElement>('[data-motion-toggle]');

  let active = Math.max(
    0,
    tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
  );
  let timer: number | undefined;
  /** The visitor picked a night, so it stays put for good. */
  let stopped = prefersReducedMotion();
  let paused = false;
  let hovered = false;
  let focused = false;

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

  /** Runs the timer only while nothing holds it. */
  const sync = (): void => {
    const run = !stopped && !paused && !hovered && !focused;
    if (run && timer === undefined) {
      timer = window.setInterval(() => select(active + 1), ADVANCE_MS);
    } else if (!run && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  };

  const stopForGood = (): void => {
    stopped = true;
    if (toggle) toggle.hidden = true;
    sync();
  };

  tabs.forEach((tab, position) => {
    tab.addEventListener('click', () => {
      stopForGood();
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
    stopForGood();
    select(next, true);
  });

  root.addEventListener('mouseenter', () => {
    hovered = true;
    sync();
  });
  root.addEventListener('mouseleave', () => {
    hovered = false;
    sync();
  });
  root.addEventListener('focusin', () => {
    focused = true;
    sync();
  });
  root.addEventListener('focusout', (event) => {
    focused = event.relatedTarget instanceof Node && root.contains(event.relatedTarget);
    sync();
  });

  if (!stopped) {
    initMotionToggle(toggle, (isPaused) => {
      paused = isPaused;
      sync();
    });
  }

  select(active);
  sync();
}

export function initSpotlights(): void {
  for (const root of document.querySelectorAll<HTMLElement>('[data-spotlight]')) setup(root);
}
