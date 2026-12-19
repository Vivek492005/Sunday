/**
 * Keeps the active editor tab fully visible in the tab strip, which scrolls
 * sideways when there are more tabs than fit (as VS Code does).
 *
 * Scrolls only the strip itself: Element.scrollIntoView would also scroll
 * every scrollable ancestor.
 */

export interface Span {
  left: number;
  right: number;
}

/**
 * The strip's next scrollLeft so that `item` is fully inside `view`, or null
 * when it already is. A tab wider than the view lines up with the left edge.
 */
export function revealScrollLeft(scrollLeft: number, view: Span, item: Span): number | null {
  if (item.left < view.left) return Math.max(0, scrollLeft - (view.left - item.left));
  if (item.right > view.right) {
    const overflow = item.right - view.right;
    const room = item.left - view.left;
    return scrollLeft + Math.min(overflow, room);
  }
  return null;
}

/** Scrolls the strip so its `.sunday-tab.active` tab is fully visible. */
export function revealActiveTab(strip: HTMLElement | null): void {
  const item = strip?.querySelector<HTMLElement>('.sunday-tab.active');
  if (!strip || !item) return;
  const next = revealScrollLeft(strip.scrollLeft, strip.getBoundingClientRect(), item.getBoundingClientRect());
  if (next !== null) strip.scrollLeft = next;
}
