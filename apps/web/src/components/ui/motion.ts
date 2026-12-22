/**
 * Class lists that animate an overlay in and out. Radix keeps a closing overlay mounted until its exit
 * animation ends. `motion-overlay` lets `globals.css` turn all of them off for keyboard users.
 */

/** A menu, list or dialog: fades in while growing from 97 % (Reduce Motion: fade only); leaves faster. */
export const OVERLAY_MOTION = "motion-overlay data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out";

/** A surface that only fades, such as a dialog's backdrop. */
export const FADE_MOTION = "motion-overlay data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out";

/**
 * A tooltip: fades in after its hover delay. Moving straight from one tooltip to the next (`instant-open`)
 * shows the next at once.
 */
export const TOOLTIP_MOTION = "motion-overlay data-[state=delayed-open]:animate-fade-in data-[state=closed]:animate-fade-out";
