/**
 * The awareness state a collaboration client may publish, one schema per room shape. The collab server
 * relays a state only when it matches, so every client can read its peers' states as these types; the
 * web client builds its own state from the same types.
 */
import { z } from 'zod';
import { DISPLAY_NAME_MAX_CHARACTERS, displayNameHasHiddenCharacters } from './display-name';
import { colorForUser } from './presence-color';
import { isPresenceRoom } from './room-names';

/** The root `Y.Text` of a content room that the editor binds to, and the only one a cursor may name. */
export const COLLAB_TEXT_NAME = 'codemirror';

/** Far longer than any user id the API issues (UUIDs). */
const USER_ID_MAX_LENGTH = 64;

/** How the stateless message that a client's awareness id is taken starts; the refused id follows. */
const AWARENESS_ID_TAKEN = 'asciidocollab:awareness-id-taken:';

/**
 * Builds the stateless message the collab server sends a connection whose awareness client id is bound to
 * another user: the client then publishes under a fresh id, or nobody would see it. The message names the
 * id, so a client that has already moved on ignores a late one.
 *
 * @param clientId - The client id whose states were refused.
 * @returns The message to send.
 */
export function awarenessIdTakenMessage(clientId: number): string {
  return `${AWARENESS_ID_TAKEN}${clientId}`;
}

/**
 * Reads the client id out of a stateless message from the collab server.
 *
 * @param message - Any stateless payload.
 * @returns The id the message says is taken, or null when it says something else.
 */
export function takenAwarenessId(message: unknown): number | null {
  if (typeof message !== 'string' || !message.startsWith(AWARENESS_ID_TAKEN)) return null;
  const digits = message.slice(AWARENESS_ID_TAKEN.length);
  if (!/^\d{1,16}$/.test(digits)) return null;
  const clientId = Number(digits);
  return Number.isSafeInteger(clientId) ? clientId : null;
}

/** The longest avatar key the API accepts. */
const AVATAR_KEY_MAX_LENGTH = 50;

const nonNegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** A Yjs item id, as `Y.RelativePosition` serialises it. */
const yjsIdSchema = z.strictObject({ client: nonNegativeInteger, clock: nonNegativeInteger });

/**
 * One end of a selection, as y-codemirror publishes it: a `Y.RelativePosition` on the editor's root text.
 * A position naming any other type, or none, is refused: y-codemirror resolves it against the document
 * without checking, and a bad one throws inside every peer's editor update.
 */
const relativePositionSchema = z.strictObject({
  type: z.null(),
  tname: z.literal(COLLAB_TEXT_NAME),
  item: yjsIdSchema.nullable(),
  assoc: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
});

/** The identity every client publishes under the `user` field. */
export const awarenessUserSchema = z.strictObject({
  /** The publishing user's id; the server relays the state only from a connection signed in as this user. */
  userId: z.string().min(1).max(USER_ID_MAX_LENGTH),
  /** Display name, shown on the caret flag and in the presence lists. */
  // Two UTF-16 units per character at most, checked first so the count runs only over a short string.
  name: z
    .string()
    .min(1)
    .max(DISPLAY_NAME_MAX_CHARACTERS * 2)
    .refine((name) => [...name].length <= DISPLAY_NAME_MAX_CHARACTERS && !displayNameHasHiddenCharacters(name)),
  /** Caret colour: the one derived from `userId`, which y-codemirror writes straight into an inline style. */
  color: z.string(),
  /** Selection tint: the caret colour with an alpha channel, derived from `userId` too. */
  colorLight: z.string(),
  /** DiceBear avatar key ("style" or "style:variant"); null for the default style. */
  avatarKey: z.string().max(AVATAR_KEY_MAX_LENGTH).nullable(),
}).refine((user) => {
  const own = colorForUser(user.userId);
  return user.color === own.color && user.colorLight === own.colorLight;
});

/** The identity every client publishes under the `user` field of its awareness state. */
export type AwarenessUser = z.infer<typeof awarenessUserSchema>;

/** The selection y-codemirror publishes under the `cursor` field. */
const cursorSchema = z.strictObject({ anchor: relativePositionSchema, head: relativePositionSchema });

const documentStateSchema = z.strictObject({
  user: awarenessUserSchema.optional(),
  cursor: cursorSchema.nullable().optional(),
});

const presenceStateSchema = z.strictObject({
  user: awarenessUserSchema.optional(),
  openFileNodeId: z.uuid().nullable().optional(),
  cursorLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

/** The awareness state of a client in a content room: its identity and its selection in the editor. */
export type DocumentAwarenessState = z.infer<typeof documentStateSchema>;

/** The awareness state of a client in a project's presence room: its identity and where it is working. */
export type PresenceAwarenessState = z.infer<typeof presenceStateSchema>;

/**
 * Reads an awareness state published in a room, refusing one with an unknown field or a field of the
 * wrong shape. A state that carries anything at all must carry `user`, so every state the server
 * relays names the user who published it; the empty state a client starts from, or clears to, is kept.
 *
 * @param roomName - The room the state was published in; picks the presence or the content-room schema.
 * @param state - The state as decoded from the awareness update.
 * @returns The state, typed, or null when it does not match.
 */
export function parseAwarenessState(
  roomName: string,
  state: unknown,
): DocumentAwarenessState | PresenceAwarenessState | null {
  const parsed = isPresenceRoom(roomName) ? presenceStateSchema.safeParse(state) : documentStateSchema.safeParse(state);
  if (!parsed.success) return null;
  if (parsed.data.user === undefined && Object.keys(parsed.data).length > 0) return null;
  return parsed.data;
}
