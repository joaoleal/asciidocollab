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
  /** DiceBear avatar key ("style" or "style:variant"); null for the default style, absent from older clients. */
  avatarKey?: string | null;
}

/**
 * The `user` field as another client published it. The collab server does not validate awareness, so
 * a peer can put anything in any field: read it through {@link readPeerUser} or {@link peerAvatarKey}.
 */
export type PeerAwarenessUser = { readonly [Field in keyof AwarenessUser]?: unknown };

/** The label for a peer that published no usable name, on its caret and in the presence lists alike. */
export const ANONYMOUS_PEER_NAME = 'Anonymous';

/**
 * Reads a peer's published `user` field into a usable identity. A peer without a string id is left out
 * (it cannot be deduped); a missing name reads as {@link ANONYMOUS_PEER_NAME}, unusable colours are
 * derived from the id as the peer's own client would have, and an unusable avatar key reads as the
 * default style.
 *
 * @param value - The `user` field of a peer's awareness state.
 * @returns The identity, or null when the peer published no usable id.
 */
export function readPeerUser(value: unknown): AwarenessUser | null {
  if (typeof value !== 'object' || value === null) return null;
  const user: PeerAwarenessUser = value;
  if (typeof user.userId !== 'string' || user.userId === '') return null;
  const derived = colorForUser(user.userId);
  return {
    userId: user.userId,
    name: typeof user.name === 'string' ? user.name : ANONYMOUS_PEER_NAME,
    color: typeof user.color === 'string' ? user.color : derived.color,
    colorLight: typeof user.colorLight === 'string' ? user.colorLight : derived.colorLight,
    avatarKey: peerAvatarKey(user.avatarKey),
  };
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
