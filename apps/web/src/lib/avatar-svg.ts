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

// Style definitions arrive on demand and are kept for the page's life; the bundled default is there from
// the start, so its avatars never wait. Each is parsed into a DiceBear `Style` on its first draw.
const loadedStyles = new Map<string, object>(
  Object.entries(DICEBEAR_STYLES).flatMap(([key, entry]) => (entry.bundled ? [[key, entry.bundled] as const] : [])),
);
const parsedStyles = new Map<string, Style>();
const pendingStyles = new Map<string, Promise<void>>();
const styleListeners = new Set<() => void>();

/**
 * Tells whether the style an avatar key names ships in the bundle, which holds on the server and the
 * client alike, so both can draw it on the first render.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns `true` for the bundled default style (and the keys that fall back to it).
 */
export function isAvatarStyleBundled(avatarKey: string | null): boolean {
  return DICEBEAR_STYLES[parseAvatarKey(avatarKey).styleKey].bundled !== undefined;
}

/**
 * Tells whether the style an avatar key names is ready to draw.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns `true` when {@link buildAvatarSvg} can draw the key now.
 */
export function isAvatarStyleLoaded(avatarKey: string | null): boolean {
  return loadedStyles.has(parseAvatarKey(avatarKey).styleKey);
}

/**
 * Fetches the style an avatar key names, once however many avatars ask. A failed fetch is forgotten, so
 * the next request tries again rather than keeping a placeholder for the rest of the page's life.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns Resolves once the style is ready to draw.
 * @throws {Error} The fetch's own error when the definition cannot be loaded.
 */
export function loadAvatarStyle(avatarKey: string | null): Promise<void> {
  const { styleKey } = parseAvatarKey(avatarKey);
  if (loadedStyles.has(styleKey)) return Promise.resolve();
  let pending = pendingStyles.get(styleKey);
  if (!pending) {
    pending = DICEBEAR_STYLES[styleKey]
      .load()
      .then((definition) => {
        loadedStyles.set(styleKey, definition);
        for (const listener of styleListeners) listener();
      })
      .finally(() => pendingStyles.delete(styleKey));
    pendingStyles.set(styleKey, pending);
  }
  return pending;
}

/**
 * Registers a callback run each time another style finishes loading, so a waiting avatar can redraw.
 *
 * @param listener - Called after each style arrives.
 * @returns Removes the callback.
 */
export function subscribeToAvatarStyles(listener: () => void): () => void {
  styleListeners.add(listener);
  return () => {
    styleListeners.delete(listener);
  };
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
 * @returns The avatar as an inline SVG string sized to fill its container, or `null` while its style
 * has not loaded yet (see {@link loadAvatarStyle}).
 */
export function buildAvatarSvg(
  avatarKey: string | null,
  displayName: string,
  uniqueToken: string,
  { animated = true }: AvatarRenderOptions = {},
): string | null {
  const { styleKey, variantValue } = parseAvatarKey(avatarKey);
  const definition = loadedStyles.get(styleKey);
  if (!definition) return null;
  let style = parsedStyles.get(styleKey);
  if (!style) {
    style = new Style(definition);
    parsedStyles.set(styleKey, style);
  }
  const entry = DICEBEAR_STYLES[styleKey];

  const options: Record<string, unknown> = { seed: displayName, ...entry.options };
  if (variantValue !== null) {
    // Seed variants override the seed (whole avatar changes); Initial Face variants
    // override the eyes and background, leaving the name seed so the initials persist.
    const variant = entry.variants?.find((candidate) => candidate.id === variantValue);
    if (variant) Object.assign(options, variant.options);
  }
  options.animation = animated;
  const rawSvg = new DiceBearAvatar(style, options).toString();
  return namespaceSvgIds(fillContainer(rawSvg), hashToken(`${styleKey}:${variantValue ?? ''}:${displayName}:${uniqueToken}`));
}

/**
 * Draws an avatar into an element outside React (an editor widget): at once when its style is ready,
 * otherwise as soon as it loads. Meanwhile the element carries `data-state="loading"`, as a React
 * `Avatar` does, so its styles can show the same muted placeholder; it keeps that state if the style
 * cannot load or cannot be drawn.
 *
 * @param element - Receives the SVG markup and the loading state.
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @param displayName - Seeds the avatar.
 * @param uniqueToken - A token unique to this rendered instance, mixed into the SVG id namespace.
 * @param renderOptions - Whether the avatar plays its style's animations.
 */
export function renderAvatarInto(
  element: Pick<HTMLElement, 'innerHTML' | 'dataset'>,
  avatarKey: string | null,
  displayName: string,
  uniqueToken: string,
  renderOptions?: AvatarRenderOptions,
): void {
  const draw = () => {
    // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method -- SVG is DiceBear-generated from a fixed first-party style registry, not user HTML
    element.innerHTML = buildAvatarSvg(avatarKey, displayName, uniqueToken, renderOptions) ?? '';
    delete element.dataset.state;
  };
  if (isAvatarStyleLoaded(avatarKey)) {
    draw();
    return;
  }
  element.dataset.state = 'loading';
  // A style that cannot load, or a definition DiceBear rejects, leaves the placeholder; a later avatar
  // retries the fetch.
  loadAvatarStyle(avatarKey)
    .then(draw)
    .catch(() => {});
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
