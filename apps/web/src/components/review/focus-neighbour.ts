/**
 * Moves the focus to the next card of a review list, or the one before: a decided card goes away.
 *
 * @param card - The card being decided.
 */
export function focusNeighbour(card: HTMLElement | null): void {
  if (card === null) return;
  // Only within its own list: the rail behind an open dialog cannot take the focus.
  const list = card.closest('[role="dialog"], section') ?? document;
  const cards = [...list.querySelectorAll<HTMLElement>('[data-suggestion-card]')];
  const index = cards.indexOf(card);
  (cards.at(index + 1) ?? (index > 0 ? cards.at(index - 1) : undefined))?.focus();
}
