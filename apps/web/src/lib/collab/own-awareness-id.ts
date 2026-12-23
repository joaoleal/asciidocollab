import type * as Y from 'yjs';
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness';
import { takenAwarenessId } from '@asciidocollab/shared';

/** The ids an awareness update added, changed and removed. */
export interface AwarenessChanges {
  /** Client ids that had no state before this update. */
  added: number[];
  /** Client ids whose state this update replaced. */
  updated: number[];
  /** Client ids whose state this update dropped. */
  removed: number[];
}

/** The part of a y-protocols `Awareness` this module moves to another client id. */
export interface MovableAwareness {
  /** The id this client publishes its state under; reassigned when it moves. */
  clientID: number;
  /**
   * Reads the state this client publishes.
   *
   * @returns The state, or null when it publishes none.
   */
  getLocalState(): Record<string, unknown> | null;
  /**
   * Publishes a state under the current id.
   *
   * @param state - The state, or null to publish none.
   */
  setLocalState(state: Record<string, unknown> | null): void;
  /**
   * Subscribes to the awareness `update` event.
   *
   * @param event - Always `update`.
   * @param handler - Called with the changed ids and the origin of the change.
   */
  on(event: 'update', handler: (changes: AwarenessChanges, origin: unknown) => void): void;
  /**
   * Unsubscribes a handler.
   *
   * @param event - Always `update`.
   * @param handler - The handler to remove.
   */
  off(event: 'update', handler: (changes: AwarenessChanges, origin: unknown) => void): void;
}

/** The provider events this module listens to. */
export interface AwarenessIdEvents {
  /**
   * Subscribes to a provider event.
   *
   * @param event - `stateless` (a message from the server) or `synced` (the document is in step again).
   * @param handler - Called with the event payload.
   * @returns Anything; ignored.
   */
  on(event: 'stateless' | 'synced', handler: (payload?: unknown) => void): unknown;
  /**
   * Unsubscribes a handler.
   *
   * @param event - The event it was subscribed to.
   * @param handler - The handler to remove.
   * @returns Anything; ignored.
   */
  off(event: 'stateless' | 'synced', handler: (payload?: unknown) => void): unknown;
}

/** The origin of the local removal of the state left under an id this client moved away from. */
const MOVED_AWAY = 'own-awareness-id-moved';

/** A random client id, as Yjs draws them: a 32-bit unsigned integer. */
function freshClientId(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * Keeps this client's awareness under an id that is its own, for as long as the connection lives. A
 * client id is not secret, so another member can publish under it, and the collab server binds an id to
 * the first user who publishes under it; Yjs, for its part, gives the document a new id when it sees
 * its own used by someone else. So the awareness moves to a fresh id, taking the state it published with
 * it, when:
 *
 * - the server says its id belongs to another user;
 * - a peer's state arrives under its id, which would otherwise replace its own;
 * - Yjs changes the document's id, which the provider and the editor take as this client's id.
 *
 * When the id it leaves is still its own on the server, as after Yjs changed it, it empties the state
 * there first: the server never relays a removal while the connection stays open, so peers would go on
 * drawing it, and the id would go on counting against the connection's limit.
 *
 * It also republishes the state each time the document is in step with the server again: the server
 * keeps the last clock it saw from this client, so a state resent unchanged after a reconnect would be
 * ignored, and peers would not see this client until its next change.
 *
 * @param document - The Yjs document whose client id the awareness follows.
 * @param awareness - The provider's awareness.
 * @param provider - The provider, for the server's messages and its sync events.
 * @returns A function that stops it.
 */
export function keepOwnAwarenessId(document: Y.Doc, awareness: MovableAwareness, provider: AwarenessIdEvents): () => void {
  let own = awareness.getLocalState();

  /**
   * Publishes the state under `clientId` instead. `leave` says the old id is still this client's on the
   * server, so emptying it there reaches peers; under an id the server refuses, it would only be refused.
   */
  const moveTo = (clientId: number, leave: boolean): void => {
    const previous = awareness.clientID;
    if (clientId === previous) return;
    const state = own;
    // Unless a peer's state has replaced it, what is under the old id is this client's own.
    const ownStateThere = state !== null && awareness.getLocalState() === state;
    if (leave && ownStateThere) awareness.setLocalState({});
    awareness.clientID = clientId;
    if (state !== null) {
      // A new id's first state carries clock 0, which every peer ignores; the second one counts.
      awareness.setLocalState({});
      awareness.setLocalState(state);
    }
    // Left behind, this client's own state would be drawn as a peer's; a peer's state stays.
    if (ownStateThere && awareness instanceof Awareness) removeAwarenessStates(awareness, [previous], MOVED_AWAY);
  };

  const renew = (leave: boolean): void => {
    document.clientID = freshClientId();
    moveTo(document.clientID, leave);
  };

  const onUpdate = ({ added, updated }: AwarenessChanges, origin: unknown): void => {
    if (origin === 'local') {
      own = awareness.getLocalState();
      return;
    }
    if (origin !== MOVED_AWAY && [...added, ...updated].includes(awareness.clientID)) renew(false);
  };
  const onStateless = (event?: unknown): void => {
    if (typeof event !== 'object' || event === null || !('payload' in event)) return;
    // A refusal of an id this client has already left is old news.
    if (takenAwarenessId(event.payload) === awareness.clientID) renew(false);
  };
  const onSynced = (): void => {
    if (own !== null) awareness.setLocalState({ ...own });
  };
  const onTransactionCleanup = (): void => {
    if (document.clientID !== awareness.clientID) moveTo(document.clientID, true);
  };

  awareness.on('update', onUpdate);
  provider.on('stateless', onStateless);
  provider.on('synced', onSynced);
  document.on('afterTransactionCleanup', onTransactionCleanup);
  return () => {
    awareness.off('update', onUpdate);
    provider.off('stateless', onStateless);
    provider.off('synced', onSynced);
    document.off('afterTransactionCleanup', onTransactionCleanup);
  };
}
