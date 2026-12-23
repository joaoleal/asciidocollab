import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { awarenessIdTakenMessage } from '@asciidocollab/shared';
import { keepOwnAwarenessId, type AwarenessIdEvents } from '@/lib/collab/own-awareness-id';

/** A provider that emits what the test tells it to. */
function fakeProvider(): AwarenessIdEvents & { emit(event: 'stateless' | 'synced', payload?: unknown): void } {
  const handlers = new Map<string, Set<(payload?: unknown) => void>>();
  return {
    on(event, handler) {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
    },
    off(event, handler) {
      handlers.get(event)?.delete(handler);
    },
    emit(event, payload) {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
  };
}

const ada = { user: { userId: 'u-ada', name: 'Ada' } };

describe('keepOwnAwarenessId', () => {
  let document: Y.Doc;
  let awareness: Awareness;
  let provider: ReturnType<typeof fakeProvider>;
  let stop: () => void;
  /** A peer that receives, through the server, every update this client sends. */
  let peer: Awareness;
  /** The states this client sent under each id. */
  let sent: Map<number, unknown[]>;
  /** What a test creates besides, destroyed after it whether it passes or not. */
  let created: Array<{ destroy(): void }>;

  /** Keeps `thing` for destruction after the test. */
  function made<T extends { destroy(): void }>(thing: T): T {
    created.push(thing);
    return thing;
  }

  beforeEach(() => {
    document = new Y.Doc();
    awareness = new Awareness(document);
    peer = new Awareness(new Y.Doc());
    sent = new Map();
    created = [];
    // As the collab server relays: a removal (a null state) never reaches peers while the connection is open.
    awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
      const relayed = [...added, ...updated, ...removed].filter((clientId) => awareness.getStates().has(clientId));
      for (const clientId of relayed) sent.set(clientId, [...(sent.get(clientId) ?? []), awareness.getStates().get(clientId)]);
      if (relayed.length > 0) applyAwarenessUpdate(peer, encodeAwarenessUpdate(awareness, relayed), 'relay');
    });
    provider = fakeProvider();
    stop = keepOwnAwarenessId(document, awareness, provider);
    awareness.setLocalState(ada);
  });

  afterEach(() => {
    for (const thing of created.splice(0)) thing.destroy();
    stop();
    awareness.destroy();
    peer.destroy();
    document.destroy();
  });

  /** The states the peer draws: those that carry a user. */
  function drawnByPeer(): Map<number, unknown> {
    return new Map([...peer.getStates()].filter(([, state]) => 'user' in state));
  }

  test('moves to a fresh id, with its state, when the server says its id belongs to another user', () => {
    const before = awareness.clientID;

    provider.emit('stateless', { payload: awarenessIdTakenMessage(before) });

    expect(awareness.clientID).not.toBe(before);
    expect(document.clientID).toBe(awareness.clientID);
    expect(awareness.getLocalState()).toEqual(ada);
    expect(drawnByPeer().get(awareness.clientID)).toEqual(ada);
    expect(awareness.getStates().has(before)).toBe(false);
    // The server refuses the old id, so emptying it there would only earn another refusal.
    expect(sent.get(before)).toEqual([ada]);
  });

  test('moves once for several refusals of the same id', () => {
    const before = awareness.clientID;
    provider.emit('stateless', { payload: awarenessIdTakenMessage(before) });
    const moved = awareness.clientID;

    provider.emit('stateless', { payload: awarenessIdTakenMessage(before) });

    expect(awareness.clientID).toBe(moved);
  });

  test('ignores a refusal of another id, and any other message from the server', () => {
    const before = awareness.clientID;
    provider.emit('stateless', { payload: awarenessIdTakenMessage(before + 1) });
    provider.emit('stateless', { payload: 'something else' });
    provider.emit('stateless', 'not an event');
    expect(awareness.clientID).toBe(before);
  });

  test("moves to a fresh id, keeping its own state, when a peer's state arrives under its id", () => {
    const before = awareness.clientID;
    const squatter = made(new Awareness(made(new Y.Doc())));
    squatter.clientID = before;
    for (let tick = 0; tick < 5; tick += 1) squatter.setLocalState({ user: { userId: 'u-eve', name: `Eve ${tick}` } });

    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(squatter, [before]), 'remote');

    expect(awareness.clientID).not.toBe(before);
    expect(awareness.getLocalState()).toEqual(ada);
    // The state under the old id is the peer's now, and still drawn.
    expect(awareness.getStates().get(before)).toEqual({ user: { userId: 'u-eve', name: 'Eve 4' } });
  });

  test('follows the document when Yjs gives it a new id after seeing its own used by another client', () => {
    document.getText('codemirror').insert(0, 'mine');
    // Another document writing under this document's id, further than this one has: Yjs sees a clash.
    const other = made(new Y.Doc());
    other.clientID = document.clientID;
    other.getText('codemirror').insert(0, 'somebody else');
    const before = document.clientID;

    Y.applyUpdate(document, Y.encodeStateAsUpdate(other));

    expect(document.clientID).not.toBe(before);
    expect(awareness.clientID).toBe(document.clientID);
    // Peers draw it once, under the new id: the old one was emptied, as a removal would not reach them.
    expect(drawnByPeer()).toEqual(new Map([[awareness.clientID, ada]]));
    expect(peer.getStates().get(before)).toEqual({});
    expect(awareness.getStates().has(before)).toBe(false);
  });

  test('is drawn once by peers however many times Yjs changes its id', () => {
    for (let clash = 0; clash < 4; clash += 1) {
      document.getText('codemirror').insert(0, 'mine');
      const other = made(new Y.Doc());
      other.clientID = document.clientID;
      other.getText('codemirror').insert(0, 'somebody else, further along');
      Y.applyUpdate(document, Y.encodeStateAsUpdate(other));
    }

    expect(drawnByPeer()).toEqual(new Map([[awareness.clientID, ada]]));
  });

  test('republishes its state at a new clock each time the document is in step again', () => {
    const changes: number[][] = [];
    peer.on('update', ({ updated }: { updated: number[] }) => { changes.push(updated); });

    provider.emit('synced', { state: true });

    expect(changes).toEqual([[awareness.clientID]]);
  });

  test('publishes nothing on a sync while it has no state', () => {
    awareness.setLocalState(null);
    provider.emit('synced', { state: true });
    expect(awareness.getLocalState()).toBeNull();
  });

  test('does nothing once stopped', () => {
    stop();
    const before = awareness.clientID;
    provider.emit('stateless', { payload: awarenessIdTakenMessage(before) });
    expect(awareness.clientID).toBe(before);
  });
});
