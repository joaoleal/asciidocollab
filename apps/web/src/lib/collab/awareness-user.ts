import { colorForUser } from './color-for-user';

/**
 * The application-supplied `user` field each client publishes over Yjs awareness
 * (contract: collab-awareness-user.md). Read by every other client to render
 * remote cursors, selection highlights, name labels, and the presence bar.
 */
export interface AwarenessUser {
  /** Stable application user id — derives the colour and dedupes tabs in the bar. */
  userId: string;
  /** Display name shown on the remote cursor label and presence bar. */
  name: string;
  /** Primary cursor/caret colour, derived deterministically from userId. */
  color: string;
  /** Lighter tint of `color` used for the selection-highlight background. */
  colorLight: string;
  /**
   * DiceBear avatar key ("style" or "style:variant"); null for the default style, absent from older clients.
   * Typed `unknown` because a peer publishes whatever it likes: read it through {@link peerAvatarKey}.
   */
  avatarKey?: unknown;
}

/**
 * Reads the avatar key a peer published, keeping it only when it is a string. Awareness is not validated
 * by the server, so a peer could publish a number or an object, which would throw in the avatar code.
 *
 * @param value - The `avatarKey` field as received from a peer's awareness state.
 * @returns The key, or null (the default style) for anything that is not a string.
 */
export function peerAvatarKey(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Identity inputs for the local user, sourced from the auth/profile context. */
export interface AwarenessUserIdentity {
  /** Stable application user id. */
  userId: string;
  /** Display name. */
  name: string;
  /** DiceBear avatar key ("style" or "style:variant"), or null for the default style. */
  avatarKey?: string | null;
}

/**
 * Builds the awareness `user` field for the local client, attaching the
 * deterministic presence colours so all clients agree on a user's colour without
 * server coordination (research D9).
 */
export function buildAwarenessUser(identity: AwarenessUserIdentity): AwarenessUser {
  const { color, colorLight } = colorForUser(identity.userId);
  return {
    userId: identity.userId,
    name: identity.name,
    color,
    colorLight,
    avatarKey: identity.avatarKey ?? null,
  };
}
