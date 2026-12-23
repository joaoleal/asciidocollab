import { DISPLAY_NAME_MAX_CHARACTERS, withoutHiddenCharacters, type AwarenessUser } from '@asciidocollab/shared';
import { colorForUser } from './color-for-user';

/**
 * The application-supplied `user` field each client publishes over Yjs awareness. Read by every other
 * client to render remote cursors, selection highlights, name labels, and the presence bar; the collab
 * server relays it only in this shape and only from the user it names.
 */
export type { AwarenessUser } from '@asciidocollab/shared';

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
 * server coordination; the collab server relays only these colours. A name stored before the
 * display-name rules existed is brought within them, or the server would relay nothing for this user.
 *
 * @param identity - The signed-in user's id, name and avatar.
 * @returns The `user` field to publish.
 */
export function buildAwarenessUser(identity: AwarenessUserIdentity): AwarenessUser {
  const { color, colorLight } = colorForUser(identity.userId);
  return {
    userId: identity.userId,
    name: publishableName(identity.name),
    color,
    colorLight,
    avatarKey: identity.avatarKey ?? null,
  };
}

/** A name the collab server relays: without hidden characters, cut to the longest allowed, never empty. */
function publishableName(name: string): string {
  const visible = [...withoutHiddenCharacters(name)].slice(0, DISPLAY_NAME_MAX_CHARACTERS).join('');
  return visible.trim() === '' ? '?' : visible;
}
