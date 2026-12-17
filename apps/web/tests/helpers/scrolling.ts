const SCROLLS = /(^|\s)overflow(-y)?-(auto|scroll)(\s|$)/;

/**
 * Finds every box that scrolls vertically inside another one that does too, so two scrollbars would be
 * drawn side by side.
 *
 * @param root - Where to look; itself included.
 * @returns The inner boxes' class names, so a failing test says which list it is.
 */
export function nestedScrollers(root: Element): string[] {
  const scrollers = [root, ...root.querySelectorAll('*')].filter((element) => SCROLLS.test(element.getAttribute('class') ?? ''));
  return scrollers
    .filter((inner) => scrollers.some((outer) => outer !== inner && outer.contains(inner)))
    .map((element) => element.getAttribute('class') ?? '');
}
