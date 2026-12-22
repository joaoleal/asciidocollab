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
// Definitions DiceBear rejected, remembered so each is validated once rather than on every draw.
const unusableStyles = new Set<string>();
const pendingStyles = new Map<string, Promise<void>>();
const styleListeners = new Set<() => void>();
// How many avatars on the page are waiting for each style that has not arrived yet.
const styleWaiters = new Map<string, number>();

// A failed fetch is retried while an avatar still waits for that style, first after five seconds and then
// twice as long each time, up to a minute. After five retries the style is given up for ten minutes, or
// until the browser next comes online: by then the chunk is most likely gone (a redeploy removes the old
// build's chunks), and if the server was only down for a while, the next try finds it back.
const FIRST_RETRY_DELAY_MS = 5000;
const LONGEST_RETRY_DELAY_MS = 60_000;
const MOST_RETRIES = 5;
const GIVE_UP_FOR_MS = 10 * 60_000;
const retryCounts = new Map<string, number>();
const abandonedStyles = new Set<string>();
// The timer that wants each given-up style again, cancelled when coming online wants it sooner.
const giveUpTimers = new Map<string, ReturnType<typeof setTimeout>>();
// A run of failures (the retry count and the next delay) survives an avatar leaving, since editor
// widgets are rebuilt every time a caret moves; only a quiet minute past the backoff window ends it.
const QUIET_BEFORE_FRESH_RUN_MS = 60_000;
const retryDelays = new Map<string, number>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
// When the backoff after a style's latest failure ends, on the monotonic clock so a wall-clock step
// cannot stretch it. It outlives the waiters, so an avatar that unmounts and mounts again (a virtualised
// row, a reconnecting peer) cannot refetch before then.
const retryNotBefore = new Map<string, number>();

/** Forgets a style's run of failures, so its next failure backs off from the shortest delay again. */
function forgetFailures(styleKey: string): void {
  retryCounts.delete(styleKey);
  retryDelays.delete(styleKey);
  retryNotBefore.delete(styleKey);
}

// Giving up and backing off guard against a chunk that is gone or a server under strain, not against
// being offline: when the connection comes back, every failed style is fetched at once for the avatars
// still waiting, and an abandoned one is wanted again by the avatars still showing it.
globalThis.addEventListener?.('online', () => {
  const failed = new Set([...retryNotBefore.keys(), ...abandonedStyles]);
  if (failed.size === 0) return;
  for (const styleKey of failed) forgetFailures(styleKey);
  abandonedStyles.clear();
  for (const timer of giveUpTimers.values()) clearTimeout(timer);
  giveUpTimers.clear();
  for (const [styleKey, timer] of retryTimers) {
    clearTimeout(timer);
    retryTimers.delete(styleKey);
    loadAvatarStyle(styleKey).catch(() => {});
  }
  for (const listener of styleListeners) listener();
});

/** Queues the next fetch of a style for `delay` from now, unless nothing waits for it or one is queued. */
function queueRetry(styleKey: string, delay: number): void {
  if (!styleWaiters.get(styleKey) || retryTimers.has(styleKey)) return;
  retryTimers.set(
    styleKey,
    setTimeout(() => {
      retryTimers.delete(styleKey);
      if (styleWaiters.get(styleKey)) loadAvatarStyle(styleKey).catch(() => {});
    }, delay),
  );
}

/** Backs off after a failed fetch: the next one waits five seconds, then twice as long each time. */
function scheduleRetry(styleKey: string): void {
  const retries = retryCounts.get(styleKey) ?? 0;
  if (retries >= MOST_RETRIES) {
    abandonedStyles.add(styleKey);
    for (const listener of styleListeners) listener();
    clearTimeout(giveUpTimers.get(styleKey));
    giveUpTimers.set(
      styleKey,
      setTimeout(() => {
        giveUpTimers.delete(styleKey);
        abandonedStyles.delete(styleKey);
        forgetFailures(styleKey);
        for (const listener of styleListeners) listener();
      }, GIVE_UP_FOR_MS),
    );
    return;
  }
  retryCounts.set(styleKey, retries + 1);
  const delay = retryDelays.get(styleKey) ?? FIRST_RETRY_DELAY_MS;
  retryDelays.set(styleKey, Math.min(delay * 2, LONGEST_RETRY_DELAY_MS));
  retryNotBefore.set(styleKey, performance.now() + delay);
  queueRetry(styleKey, delay);
}

/**
 * The parsed DiceBear `Style` for a loaded definition, built on first use and kept; `undefined` while it
 * has not loaded, or for good once DiceBear has rejected it.
 */
function parsedStyle(styleKey: string): Style | undefined {
  let style = parsedStyles.get(styleKey);
  if (style) return style;
  const definition = loadedStyles.get(styleKey);
  if (!definition || unusableStyles.has(styleKey)) return undefined;
  try {
    style = new Style(definition);
  } catch {
    unusableStyles.add(styleKey);
    return undefined;
  }
  parsedStyles.set(styleKey, style);
  return style;
}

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

/** Where an avatar's style stands: drawable, still on its way, or never going to draw on this page. */
export type AvatarStyleStatus = 'ready' | 'loading' | 'failed';

/**
 * Tells whether the style an avatar key names can be drawn, is still loading, or has failed for good
 * (DiceBear rejected its definition, or every retry of its fetch failed).
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns The style's status.
 */
export function avatarStyleStatus(avatarKey: string | null): AvatarStyleStatus {
  const { styleKey } = parseAvatarKey(avatarKey);
  if (loadedStyles.has(styleKey)) return parsedStyle(styleKey) ? 'ready' : 'failed';
  return abandonedStyles.has(styleKey) ? 'failed' : 'loading';
}

/**
 * Tells whether the style an avatar key names has animations to play, so a still style need not be
 * redrawn when the pointer comes and goes.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns `true` once the style has loaded and carries at least one animation.
 */
export function isAvatarStyleAnimated(avatarKey: string | null): boolean {
  return parsedStyle(parseAvatarKey(avatarKey).styleKey)?.hasAnimations() ?? false;
}

/**
 * Fetches the style an avatar key names, once however many avatars ask. A failed fetch is forgotten, so
 * the next request tries again, and while any avatar still waits for the style it is retried on a timer,
 * so a placeholder does not outlive a passing network failure. Avatars call {@link waitForAvatarStyle},
 * which also stops the retries once nothing waits; this one-shot fetch is for callers that only await it.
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
      .then(
        (definition) => {
          loadedStyles.set(styleKey, definition);
          clearTimeout(retryTimers.get(styleKey));
          retryTimers.delete(styleKey);
          forgetFailures(styleKey);
          for (const listener of styleListeners) listener();
        },
        (error: unknown) => {
          scheduleRetry(styleKey);
          throw error;
        },
      )
      .finally(() => pendingStyles.delete(styleKey));
    pendingStyles.set(styleKey, pending);
  }
  return pending;
}

/**
 * Marks an avatar as waiting for its style and starts the fetch. While anything waits for a style, a
 * failed fetch is retried (see {@link loadAvatarStyle}); once nothing does, the retries stop.
 *
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @returns Ends this avatar's wait: call it when the avatar is drawn or goes away. Calling it again
 * does nothing.
 */
export function waitForAvatarStyle(avatarKey: string | null): () => void {
  if (avatarStyleStatus(avatarKey) !== 'loading') return () => {};
  const { styleKey } = parseAvatarKey(avatarKey);
  styleWaiters.set(styleKey, (styleWaiters.get(styleKey) ?? 0) + 1);
  // Within a backoff window the queued retry does the next fetch, so mounting avatars cannot hammer the
  // server; past it, fetch at once.
  const backoffLeft = (retryNotBefore.get(styleKey) ?? 0) - performance.now();
  // A fetch still in flight is no quiet period, however long it hangs.
  if (backoffLeft < -QUIET_BEFORE_FRESH_RUN_MS && !pendingStyles.has(styleKey)) forgetFailures(styleKey);
  if (backoffLeft > 0) queueRetry(styleKey, backoffLeft);
  else if (!retryTimers.has(styleKey)) loadAvatarStyle(avatarKey).catch(() => {});
  let waiting = true;
  return () => {
    if (!waiting) return;
    waiting = false;
    const remaining = (styleWaiters.get(styleKey) ?? 1) - 1;
    if (remaining > 0) {
      styleWaiters.set(styleKey, remaining);
      return;
    }
    styleWaiters.delete(styleKey);
    clearTimeout(retryTimers.get(styleKey));
    retryTimers.delete(styleKey);
  };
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
 * has not loaded yet (see {@link loadAvatarStyle}) or when DiceBear rejected its definition.
 * @throws {Error} DiceBear's validation error when it rejects the options (the catalogue passing an
 * option the style does not declare); callers keep their placeholder instead.
 */
export function buildAvatarSvg(
  avatarKey: string | null,
  displayName: string,
  uniqueToken: string,
  { animated = true }: AvatarRenderOptions = {},
): string | null {
  const { styleKey, variantValue } = parseAvatarKey(avatarKey);
  const style = parsedStyle(styleKey);
  if (!style) return null;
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
 * otherwise as soon as it loads, whoever loads it (a retry, or a React avatar of the same style).
 * Meanwhile the element carries `data-state="loading"`, and `data-state="error"` if the style can never
 * be drawn, as a React `Avatar` does, so its styles can show the same muted placeholder.
 *
 * @param element - Receives the SVG markup and the loading state.
 * @param avatarKey - The configured style/variant key, or null for the default style.
 * @param displayName - Seeds the avatar.
 * @param uniqueToken - A token unique to this rendered instance, mixed into the SVG id namespace.
 * @param renderOptions - Whether the avatar plays its style's animations.
 * @returns Stops waiting for the style; call it when the editor discards the element, so a style that
 * never arrives is not retried for an avatar nobody sees.
 */
export function renderAvatarInto(
  element: Pick<HTMLElement, 'innerHTML' | 'dataset'>,
  avatarKey: string | null,
  displayName: string,
  uniqueToken: string,
  renderOptions?: AvatarRenderOptions,
): () => void {
  const draw = () => {
    let svg: string | null = null;
    try {
      svg = buildAvatarSvg(avatarKey, displayName, uniqueToken, renderOptions);
    } catch {
      // DiceBear rejected the options; the placeholder stays.
    }
    // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method -- SVG is DiceBear-generated from a fixed first-party style registry, not user HTML
    element.innerHTML = svg ?? '';
    if (svg === null) element.dataset.state = 'error';
    else delete element.dataset.state;
  };
  if (avatarStyleStatus(avatarKey) === 'ready') {
    draw();
    return () => {};
  }
  let stopWaiting: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  const update = () => {
    const status = avatarStyleStatus(avatarKey);
    if (status === 'loading') {
      element.dataset.state = 'loading';
      stopWaiting ??= waitForAvatarStyle(avatarKey);
      return;
    }
    stopWaiting?.();
    stopWaiting = null;
    if (status === 'ready') {
      unsubscribe?.();
      draw();
      return;
    }
    // Failed: keep listening, since a style given up on is tried again when the browser is back online.
    element.innerHTML = '';
    element.dataset.state = 'error';
  };
  unsubscribe = subscribeToAvatarStyles(update);
  update();
  return () => {
    unsubscribe?.();
    stopWaiting?.();
    stopWaiting = null;
  };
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
