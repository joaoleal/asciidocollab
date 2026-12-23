/**
 * The colours that tell collaborators apart. Every client derives a user's colour from the user id, so
 * all of them draw the same user in the same colour, and the collab server relays only that colour.
 */

/** A user's caret colour and the tint of their selection. */
export interface PresenceColor {
  /** Primary cursor/caret colour. */
  readonly color: string;
  /** Lighter tint used for the selection-highlight background. */
  readonly colorLight: string;
}

/**
 * Fixed palette of presence colours, indexed by a hash of the user id. Each entry pairs a saturated caret
 * colour with a translucent tint for selection backgrounds.
 */
export const PRESENCE_COLOR_PALETTE: readonly PresenceColor[] = [
  { color: '#30bced', colorLight: '#30bced33' },
  { color: '#6eeb83', colorLight: '#6eeb8333' },
  { color: '#ffbc42', colorLight: '#ffbc4233' },
  { color: '#ecd444', colorLight: '#ecd44433' },
  { color: '#ee6352', colorLight: '#ee635233' },
  { color: '#9ac2c9', colorLight: '#9ac2c933' },
  { color: '#8acb88', colorLight: '#8acb8833' },
  { color: '#bd7ebe', colorLight: '#bd7ebe33' },
  { color: '#f06595', colorLight: '#f0659533' },
  { color: '#5c7cfa', colorLight: '#5c7cfa33' },
] as const;

/**
 * Maps a user id to its presence colour with a small stable string hash (FNV-1a style), so every client
 * and the server agree on it without coordination. Total over arbitrary strings, including empty and
 * non-ASCII ids.
 *
 * @param userId - The user whose colour to derive.
 * @returns The user's entry in {@link PRESENCE_COLOR_PALETTE}.
 */
export function colorForUser(userId: string): PresenceColor {
  let hash = 2_166_136_261;
  for (let index = 0; index < userId.length; index += 1) {
    hash ^= userId.codePointAt(index) ?? 0;
    // Multiply by the FNV prime, keeping the value in 32-bit unsigned range.
    hash = Math.imul(hash, 16_777_619);
  }
  const paletteIndex = (hash >>> 0) % PRESENCE_COLOR_PALETTE.length;
  return PRESENCE_COLOR_PALETTE[paletteIndex];
}
