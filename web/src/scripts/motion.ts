/**
 * Shared pieces for things that move on their own: the reduced-motion check and the
 * Pause / Play button (src/components/MotionToggle.astro).
 */

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Shows a [data-motion-toggle] button and switches it between Pause and Play.
 * The button stays hidden with reduced motion on, since nothing moves then.
 */
export function initMotionToggle(
  button: HTMLButtonElement | null,
  onChange: (paused: boolean) => void,
): void {
  if (!button || prefersReducedMotion()) return;

  const subject = button.dataset.motionLabel ?? '';
  let paused = false;

  const render = (): void => {
    const action = paused ? 'Play' : 'Pause';
    button.textContent = action;
    button.setAttribute('aria-label', subject ? `${action} ${subject}` : action);
  };

  button.addEventListener('click', () => {
    paused = !paused;
    render();
    onChange(paused);
  });

  render();
  button.hidden = false;
}
