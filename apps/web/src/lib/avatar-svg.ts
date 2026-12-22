import { Avatar as DiceBearAvatar, Style } from '@dicebear/core';
import { DICEBEAR_STYLES, DEFAULT_AVATAR_STYLE } from '@/lib/avatars';

/** Small deterministic hash (djb2) used to namespace SVG element ids. */
export function hashToken(input: string): string {
  let hash = 5381;
  for (const character of input) {
    hash = (Math.imul(hash, 33) + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return hash.toString(36);
}

/** How one rendered avatar may move. */
export interface AvatarRenderOptions {
  /**
   * Plays the style's own animations (a wagging tail, a blink) when it has any. Defaults to `true`.
   * Viewers who ask the system for reduced motion always get a still avatar.
   */
  animated?: boolean;
}

/**
 * DiceBear derives SVG element ids from the seed, so avatars sharing inputs emit colliding ids. On one
 * page the browser resolves every `url(#id)` and `href="#id"` to the first match, so later copies render
 * with the wrong or missing mask. Suffix every id and reference with the caller's unique token to keep
 * them isolated. Animation class and keyframes names (`dba-…`, `dbk-…`) need the same: they land in the
 * page-wide stylesheet and are derived from the seed but not from the other options, so two variants of
 * one name would define the same class and the later definition would win.
 */
function namespaceSvgIds(svg: string, token: string): string {
  return svg
    .replaceAll(/\b(db[ak]-[\da-f]+-\d+)\b/g, `$1-${token}`)
    .replaceAll(/ id="([^"]+)"/g, ` id="$1-${token}"`)
    .replaceAll(/href="#([^"]+)"/g, `href="#$1-${token}"`)
    .replaceAll(/url\(#([^"()]+)\)/g, `url(#$1-${token})`);
}

/** Splits an avatar key into its catalogue style (the default for a missing or unknown one) and variant. */
function parseAvatarKey(avatarKey: string | null): { styleKey: string; variantValue: string | null } {
  const colonIndex = avatarKey ? avatarKey.indexOf(':') : -1;
  const requested = colonIndex === -1 ? (avatarKey ?? DEFAULT_AVATAR_STYLE) : avatarKey!.slice(0, colonIndex);
  return {
    styleKey: Object.hasOwn(DICEBEAR_STYLES, requested) ? requested : DEFAULT_AVATAR_STYLE,
    variantValue: colonIndex === -1 ? null : avatarKey!.slice(colonIndex + 1),
  };
}

const LONGEST_SEED = 1024;

// Each definition is parsed into a DiceBear `Style` on its first draw and kept: parsing validates and
// clones the whole definition, too much to repeat for every avatar on a page.
const parsedStyles = new Map<string, Style>();

/** The parsed DiceBear `Style` for a catalogue style, built on first use. */
function parsedStyle(styleKey: string): Style {
  let style = parsedStyles.get(styleKey);
  if (!style) {
    style = new Style(DICEBEAR_STYLES[styleKey].style);
    parsedStyles.set(styleKey, style);
  }
  return style;
}

/**
 * Tells whether the style an avatar key names has animations to play, so a still style need not be
 * redrawn when the pointer comes and goes.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns `true` when the style carries at least one animation.
 */
export function isAvatarStyleAnimated(avatarKey: string | null): boolean {
  return parsedStyle(parseAvatarKey(avatarKey).styleKey).hasAnimations();
}

/**
 * Builds a DiceBear avatar SVG string for a user. The `avatarKey` may be "style" or "style:variant":
 * for seed-varied styles the variant is the seed; for "Initial Face" the variant selects the eyes while
 * the seed stays the display name so the initials persist. `uniqueToken` namespaces this render's SVG
 * ids so the same avatar drawn elsewhere on the page can't collide with it.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @param displayName - Seeds the avatar (and stays the seed for Initial Face variants).
 * @param uniqueToken - A token unique to this rendered instance, mixed into the SVG id namespace.
 * @param renderOptions - Whether the avatar plays its style's animations.
 * @returns The avatar as an inline SVG string sized to fill its container.
 */
export function buildAvatarSvg(
  avatarKey: string | null,
  displayName: string,
  uniqueToken: string,
  { animated = true }: AvatarRenderOptions = {},
): string {
  const { styleKey, variantValue } = parseAvatarKey(avatarKey);
  const style = parsedStyle(styleKey);
  const entry = DICEBEAR_STYLES[styleKey];

  // DiceBear refuses a seed over 1024 characters by throwing, and a name can come from a peer or a git
  // author: keep its start, which is what the initials are drawn from anyway.
  let seed = '';
  let codePoints = 0;
  for (const character of displayName) {
    if (codePoints === LONGEST_SEED) break;
    seed += character;
    codePoints += 1;
  }
  const options: Record<string, unknown> = { seed, ...entry.options };
  if (variantValue !== null) {
    // Seed variants override the seed (whole avatar changes); Initial Face variants
    // override the eyes and background, leaving the name seed so the initials persist.
    const variant = entry.variants?.find((candidate) => candidate.id === variantValue);
    if (variant) Object.assign(options, variant.options);
  }
  options.animation = animated;
  const rawSvg = new DiceBearAvatar(style, options).toString();
  return namespaceSvgIds(fillContainer(rawSvg), hashToken(`${styleKey}:${variantValue ?? ''}:${seed}:${uniqueToken}`));
}

/**
 * Sizes the root `<svg>` to its container, so the outer element controls the rendered size. Only the
 * opening root tag is touched: DiceBear emits no root `width` without a `size` option, and rewriting
 * the first `width=` in the document would stretch a shape of the drawing instead.
 */
function fillContainer(svg: string): string {
  return svg.replace(/^<svg\b[^>]*>/, (rootTag) =>
    rootTag.replaceAll(/\s(?:width|height)="[^"]*"/g, '').replace(/^<svg\b/, '<svg width="100%" height="100%"'));
}
