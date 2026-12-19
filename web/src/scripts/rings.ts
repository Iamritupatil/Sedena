/**
 * Moves the active ring of each [data-rings] graphic one step inward every 1.6s, looping
 * back to the outer ring, until its Pause button stops it. With reduced motion on, it stays
 * on the ring it starts with.
 */
import { initMotionToggle, prefersReducedMotion } from './motion';

const STEP_MS = 1600;
const ACTIVE_CLASS = 'is-active';

export function initRings(): void {
  if (prefersReducedMotion()) return;

  for (const root of document.querySelectorAll<HTMLElement>('[data-rings]')) {
    const rings = Array.from(root.querySelectorAll<HTMLElement>('[data-ring]'));
    if (rings.length < 2) continue;

    let active = rings.findIndex((ring) => ring.classList.contains(ACTIVE_CLASS));
    if (active < 0) active = rings.length - 1;
    let timer: number | undefined;

    const step = (): void => {
      rings[active]?.classList.remove(ACTIVE_CLASS);
      active = (active + 1) % rings.length;
      rings[active]?.classList.add(ACTIVE_CLASS);
    };

    const start = (): void => {
      timer ??= window.setInterval(step, STEP_MS);
    };

    const stop = (): void => {
      window.clearInterval(timer);
      timer = undefined;
    };

    initMotionToggle(root.querySelector('[data-motion-toggle]'), (paused) =>
      paused ? stop() : start(),
    );
    start();
  }
}
