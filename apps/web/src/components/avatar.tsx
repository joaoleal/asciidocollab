'use client';

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { cn } from '@/lib/utilities';
import {
  buildAvatarSvg,
  isAvatarStyleBundled,
  isAvatarStyleLoaded,
  loadAvatarStyle,
  subscribeToAvatarStyles,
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
 * the same size (marked `data-state="loading"`), which also stays if the style cannot load.
 */
export function Avatar({ avatarKey, displayName, size = 32, className, motion = 'hover' }: AvatarProperties) {
  // Stable per-instance id (identical across a server render and its hydration) so two renders of the
  // same avatar on one page get distinct SVG element ids instead of colliding.
  const instanceId = useId();
  // Generating the DiceBear SVG (constructor + 5 regex passes + hash) is pure in its inputs, so memoize
  // it. Avatars render per review card/reply/assignee, and a single rail hover re-renders the whole
  // list — without this, every avatar's SVG is rebuilt on the main thread on each hover.
  const [hovered, setHovered] = useState(false);
  const animated = motion === 'always' || (motion === 'hover' && hovered);
  const styleLoaded = useSyncExternalStore(
    subscribeToAvatarStyles,
    useCallback(() => isAvatarStyleLoaded(avatarKey), [avatarKey]),
    // The server and the hydrating client both go by what the bundle holds, never by what this page has
    // fetched since, so they agree: the default style draws at once, any other starts as the placeholder.
    useCallback(() => isAvatarStyleBundled(avatarKey), [avatarKey]),
  );
  useEffect(() => {
    // A style that cannot load keeps the placeholder; the next avatar that needs it retries the fetch.
    if (!styleLoaded) loadAvatarStyle(avatarKey).catch(() => {});
  }, [avatarKey, styleLoaded]);
  const svg = useMemo(
    () => (styleLoaded ? buildAvatarSvg(avatarKey, displayName, instanceId, { animated }) : null),
    [styleLoaded, avatarKey, displayName, instanceId, animated],
  );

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
      data-state={svg === null ? 'loading' : undefined}
      onMouseEnter={motion === 'hover' ? () => setHovered(true) : undefined}
      onMouseLeave={motion === 'hover' ? () => setHovered(false) : undefined}
      dangerouslySetInnerHTML={/* nosemgrep: react-dangerouslysetinnerhtml -- SVG is DiceBear-generated from a fixed first-party style registry, not user HTML */ { __html: svg ?? '' }}
    />
  );
}
