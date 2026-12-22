'use client';

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { cn } from '@/lib/utilities';
import {
  type AvatarStyleStatus,
  avatarStyleStatus,
  buildAvatarSvg,
  isAvatarStyleAnimated,
  isAvatarStyleBundled,
  subscribeToAvatarStyles,
  waitForAvatarStyle,
} from '@/lib/avatar-svg';

/**
 * When an avatar plays its style's animation: `always` (a preview, such as the account page's variant
 * grid), only while the pointer is over it (`hover`, the default, because most avatars stay on screen
 * beside the document), or never (`still`).
 */
export type AvatarMotion = 'always' | 'hover' | 'still';

interface AvatarProperties {
  avatarKey: string | null;
  displayName: string;
  size?: number;
  className?: string;
  motion?: AvatarMotion;
}

/**
 * Renders a DiceBear avatar SVG. The avatarKey may be "style" or "style:variant".
 * For seed-varied styles the variant is the seed; for "Initial Face" the variant
 * selects the eyes while the seed stays the display name so the initials persist.
 *
 * The SVG element ids are namespaced per instance (via {@link buildAvatarSvg}) so the *same* user's
 * avatar — which shows up in the file tree, outline, presence bar, editor caret, and their review
 * comments all at once — never collides ids with its other copies. A collision makes the browser
 * resolve every `url(#id)` to the first match, so later copies render with the wrong or missing mask
 * (a robot's sunglasses lenses coming out hollow, for example).
 *
 * Every style but the default loads on first use, so until it arrives the avatar is a muted circle of
 * the same size, marked `data-state="loading"`, or `data-state="error"` once the style is known never to
 * draw on this page.
 */
export function Avatar({ avatarKey, displayName, size = 32, className, motion = 'hover' }: AvatarProperties) {
  // Stable per-instance id (identical across a server render and its hydration) so two renders of the
  // same avatar on one page get distinct SVG element ids instead of colliding.
  const instanceId = useId();
  const [hovered, setHovered] = useState(false);
  const status = useSyncExternalStore(
    subscribeToAvatarStyles,
    useCallback(() => avatarStyleStatus(avatarKey), [avatarKey]),
    // The server and the hydrating client both go by what the bundle holds, never by what this page has
    // fetched since, so they agree: the default style draws at once, any other starts as the placeholder.
    useCallback((): AvatarStyleStatus => (isAvatarStyleBundled(avatarKey) ? 'ready' : 'loading'), [avatarKey]),
  );
  // A style that cannot load keeps the placeholder and is retried while this avatar waits for it.
  useEffect(() => (status === 'loading' ? waitForAvatarStyle(avatarKey) : undefined), [avatarKey, status]);
  // A style with nothing to animate draws the same either way, so hovering it changes nothing.
  const animated =
    status === 'ready' && isAvatarStyleAnimated(avatarKey) && (motion === 'always' || (motion === 'hover' && hovered));
  // Generating the DiceBear SVG (a render of the cached style, then four namespacing passes and the
  // root resize) is pure in its inputs, so memoize it. Avatars render per review card, reply and
  // assignee, and a single rail hover re-renders the whole list: without this every avatar's SVG would
  // be rebuilt on the main thread on each hover.
  const placeholderState = status === 'loading' ? 'loading' : 'error';
  const svg = useMemo(() => {
    if (status !== 'ready') return null;
    try {
      return buildAvatarSvg(avatarKey, displayName, instanceId, { animated });
    } catch {
      // A definition DiceBear rejects keeps the placeholder rather than breaking the page around it.
      return null;
    }
  }, [status, avatarKey, displayName, instanceId, animated]);

  // The circular crop lives here — not at each call site — so every avatar (review comments, presence
  // bar, file-tree/outline markers, account menu) renders as the same clipped circle. Callers pass
  // only context-specific extras via `className`, such as an overlap ring.
  return (
    <span
      className={cn(
        'inline-block shrink-0 overflow-hidden rounded-full [&>svg]:!h-full [&>svg]:!w-full',
        svg === null && 'bg-muted',
        className,
      )}
      style={{ width: size, height: size }}
      data-state={svg === null ? placeholderState : undefined}
      // Only a hovering pointer animates the avatar: a tap on a menu or tile is not a look at it.
      onPointerEnter={motion === 'hover' ? (event) => setHovered(event.pointerType !== 'touch') : undefined}
      // Always listening, so a leave while `motion` is briefly something else still ends the hover.
      onPointerLeave={() => setHovered(false)}
      dangerouslySetInnerHTML={/* nosemgrep: react-dangerouslysetinnerhtml -- SVG is DiceBear-generated from a fixed first-party style registry, not user HTML */ { __html: svg ?? '' }}
    />
  );
}
