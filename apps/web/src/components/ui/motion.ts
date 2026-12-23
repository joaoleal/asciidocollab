/**
 * Class lists that animate an overlay in and out. Radix keeps a closing overlay mounted until its exit
 * animation ends. `motion-overlay` lets `globals.css` turn all of them off for keyboard users.
 */

/**
 * A menu or dialog on its way out takes no clicks, so the second click of a double click cannot run its
 * button again. Important, because Radix sets `pointer-events: auto` inline. A dialog's backdrop is not
 * included: it catches that second click, which would otherwise land on the page behind.
 */
const INERT_WHILE_CLOSING = "data-[state=closed]:pointer-events-none!";

/** A menu, list or dialog: fades in while growing from 97 % (Reduce Motion: fade only); leaves faster. */
export const OVERLAY_MOTION = `motion-overlay data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out ${INERT_WHILE_CLOSING}`;

/**
 * An overlay that animates in but leaves at once, for one whose content goes the moment it closes: fading
 * it out would show an empty box.
 */
export const OVERLAY_ENTER_MOTION = "motion-overlay data-[state=open]:animate-overlay-in";

/** A surface that only fades, such as a dialog's backdrop. */
export const FADE_MOTION = "motion-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out";

/**
 * A tooltip: fades in after its hover delay. Moving straight from one tooltip to the next (`instant-open`)
 * shows the next at once.
 */
export const TOOLTIP_MOTION = "motion-overlay data-[state=delayed-open]:animate-fade-in data-[state=closed]:animate-fade-out";
