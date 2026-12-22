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

// The label for a peer that published no usable name, on its caret and in the presence lists alike.
const ANONYMOUS_PEER_NAME = 'Anonymous';

// y-codemirror's own default for a peer that publishes no colour.
const STOCK_PEER_COLOR = { color: '#30bced', colorLight: '#30bced33' };

// The colours this app publishes are hex; anything else (an empty string, a CSS expression) is not used.
// A caret colour is opaque, since its flag's text colour is worked out from it; a tint may be translucent.
const OPAQUE_HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;
const HEX_TINT = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;

/**
 * Reads a caret colour a peer published, keeping it only when it is an opaque hex colour, so it is safe
 * to put in a style and its flag text can be made readable on it.
 *
 * @param value - The colour field as received from a peer.
 * @param fallback - Used when the value is not an opaque hex colour.
 * @returns The peer's colour, or `fallback`.
 */
export function peerColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && OPAQUE_HEX_COLOR.test(value) ? value : fallback;
}

/**
 * Reads a selection tint a peer published, keeping it only when it is a hex colour, translucent or not.
 *
 * @param value - The tint field as received from a peer.
 * @param fallback - Used when the value is not a hex colour.
 * @returns The peer's tint, or `fallback`.
 */
function peerTint(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_TINT.test(value) ? value : fallback;
}

/**
 * The tint for a peer's selection when the peer published none: its own caret colour at 20% opacity,
 * as y-codemirror derives it, when that colour is usable; the derived tint otherwise.
 */
function fallbackTint(peerColorValue: unknown, derivedTint: string): string {
  if (typeof peerColorValue !== 'string' || !OPAQUE_HEX_COLOR.test(peerColorValue)) return derivedTint;
  const hex = peerColorValue.length === 4 ? peerColorValue.slice(1).replaceAll(/./g, '$&$&') : peerColorValue.slice(1);
  return `#${hex}33`;
}

/**
 * Replaces, in place, every peer colour in the received awareness states that is not a hex colour. The
 * stock y-codemirror remote selections read `user.color` and `user.colorLight` straight into inline
 * styles, so a peer could otherwise publish CSS (`red; position: fixed; inset: 0`) that covers everyone
 * else's editor. Only this client's copy of a peer's state changes.
 *
 * @param states - The awareness states, keyed by client id, as the awareness holds them.
 * @param localClientId - This client's own id, whose state is left alone.
 */
export function cleanPeerColors(states: Map<number, Record<string, unknown>>, localClientId: number): void {
  for (const [clientId, state] of states) {
    if (clientId === localClientId || typeof state.user !== 'object' || state.user === null) continue;
    const user: PeerAwarenessUser = state.user;
    // Without an id there is no ring colour to match, so the stock y-codemirror default applies.
    const derived = typeof user.userId === 'string' && user.userId !== '' ? colorForUser(user.userId) : STOCK_PEER_COLOR;
    // Rewrite only what is unsafe: a rewritten state no longer matches the peer's heartbeats, each of
    // which then counts as a change. The stock plugin derives a missing tint from the colour itself.
    const color = peerColor(user.color, derived.color);
    // A short `#abc` would become the invalid `#abc33`, though, so that one gets a full tint.
    const needsTint = Boolean(user.colorLight) || color.length === 4;
    const colorLight = needsTint ? peerTint(user.colorLight, fallbackTint(color, derived.colorLight)) : user.colorLight;
    if (color !== user.color || colorLight !== user.colorLight) state.user = { ...user, color, colorLight };
  }
}

/**
 * Reads a name a peer published, keeping it only when it has something to show.
 *
 * @param value - The name field as received from a peer.
 * @returns The name, or `Anonymous` for anything that is not a non-blank string.
 */
export function peerName(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' ? value : ANONYMOUS_PEER_NAME;
}

/**
 * Reads a peer's published `user` field into a usable identity. A peer without a string id is left out
 * (it cannot be deduped); a missing name reads as `Anonymous`, unusable colours are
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
    name: peerName(user.name),
    color: peerColor(user.color, derived.color),
    colorLight: peerTint(user.colorLight, fallbackTint(user.color, derived.colorLight)),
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
