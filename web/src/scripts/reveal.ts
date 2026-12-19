/**
 * Appear animation for [data-reveal] elements.
 *
 * global.css hides them (only when the head script has added the .js class) and
 * transitions them in when .is-revealed is added. Each element reveals once, when
 * 15% of it is in view. Siblings that come into view together stagger by 0.15s,
 * in document order.
 */

const REVEALED_CLASS = 'is-revealed';
const STAGGER_SECONDS = 0.15;
const THRESHOLD = 0.15;

function byDocumentOrder(a: Element, b: Element): number {
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function reveal(elements: HTMLElement[]): void {
  [...elements].sort(byDocumentOrder).forEach((element, index) => {
    element.style.setProperty('--reveal-delay', `${index * STAGGER_SECONDS}s`);
    element.classList.add(REVEALED_CLASS);
  });
}

export function initReveal(): void {
  const elements = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
  if (elements.length === 0) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion || !('IntersectionObserver' in window)) {
    for (const element of elements) element.classList.add(REVEALED_CLASS);
    return;
  }

  const observer = new IntersectionObserver(
    (entries, currentObserver) => {
      // Group what entered in this batch by parent, so only true siblings stagger.
      const groups = new Map<Element | null, HTMLElement[]>();
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        currentObserver.unobserve(element);
        const siblings = groups.get(element.parentElement);
        if (siblings) {
          siblings.push(element);
        } else {
          groups.set(element.parentElement, [element]);
        }
      }
      for (const siblings of groups.values()) reveal(siblings);
    },
    { threshold: THRESHOLD },
  );

  for (const element of elements) observer.observe(element);
}
