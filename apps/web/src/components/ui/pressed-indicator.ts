/**
 * The 2 px primary bar drawn inside the bottom edge of a pressed toggle or a chosen option.
 *
 * The fill alone measures about 1.1–1.4:1 against the bar around it, so the bar is what tells every user the
 * state; an inset shadow draws it without moving the content or changing the control's height.
 */
export const PRESSED_INDICATOR = "shadow-[inset_0_-2px_0_0_hsl(var(--primary))]";
