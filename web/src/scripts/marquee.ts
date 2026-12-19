/**
 * Pause / Play for each [data-marquee] logo strip. CSS stops the animation while the strip
 * has .is-paused; with reduced motion on it never runs, and the button stays hidden.
 */
import { initMotionToggle } from './motion';

const PAUSED_CLASS = 'is-paused';

export function initMarquees(): void {
  for (const strip of document.querySelectorAll<HTMLElement>('[data-marquee]')) {
    initMotionToggle(strip.querySelector('[data-motion-toggle]'), (paused) =>
      strip.classList.toggle(PAUSED_CLASS, paused),
    );
  }
}
