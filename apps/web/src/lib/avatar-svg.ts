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
  const colonIndex = avatarKey ? avatarKey.indexOf(':') : -1;
  const styleKey = colonIndex === -1 ? (avatarKey ?? DEFAULT_AVATAR_STYLE) : avatarKey!.slice(0, colonIndex);
  const variantValue = colonIndex === -1 ? null : avatarKey!.slice(colonIndex + 1);
  const entry = DICEBEAR_STYLES[styleKey] ?? DICEBEAR_STYLES[DEFAULT_AVATAR_STYLE];

  const options: Record<string, unknown> = { seed: displayName, ...entry.options };
  if (variantValue !== null) {
    // Seed variants override the seed (whole avatar changes); Initial Face variants
    // override the eyes and background, leaving the name seed so the initials persist.
    const variant = entry.variants?.find((candidate) => candidate.id === variantValue);
    if (variant) Object.assign(options, variant.options);
  }
  options.animation = animated;
  const rawSvg = new DiceBearAvatar(new Style(entry.style), options).toString();
  return namespaceSvgIds(fillContainer(rawSvg), hashToken(`${styleKey}:${variantValue ?? ''}:${displayName}:${uniqueToken}`));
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
