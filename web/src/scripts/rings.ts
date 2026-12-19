/**
 * Moves the active ring of each [data-rings] graphic one step inward every 1.6s, looping
 * back to the outer ring. With reduced motion on, it stays on the ring it starts with.
 */

const STEP_MS = 1600;
const ACTIVE_CLASS = 'is-active';

export function initRings(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  for (const root of document.querySelectorAll<HTMLElement>('[data-rings]')) {
    const rings = Array.from(root.querySelectorAll<HTMLElement>('[data-ring]'));
    if (rings.length < 2) continue;

    let active = rings.findIndex((ring) => ring.classList.contains(ACTIVE_CLASS));
    if (active < 0) active = rings.length - 1;

    window.setInterval(() => {
      rings[active]?.classList.remove(ACTIVE_CLASS);
      active = (active + 1) % rings.length;
      rings[active]?.classList.add(ACTIVE_CLASS);
    }, STEP_MS);
  }
}
