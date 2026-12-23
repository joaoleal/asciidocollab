import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { AWARENESS_ID_TAKEN } from '@asciidocollab/shared';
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

  beforeEach(() => {
    document = new Y.Doc();
    awareness = new Awareness(document);
    provider = fakeProvider();
    stop = keepOwnAwarenessId(document, awareness, provider);
    awareness.setLocalState(ada);
  });

  afterEach(() => {
    stop();
    awareness.destroy();
    document.destroy();
  });

  /** What a peer holding a copy of this client's awareness sees. */
  function seenByPeer(): Map<number, unknown> {
    const peer = new Awareness(new Y.Doc());
    applyAwarenessUpdate(peer, encodeAwarenessUpdate(awareness, [...awareness.getStates().keys()]), 'remote');
    const states = new Map(peer.getStates());
    states.delete(peer.clientID);
    peer.destroy();
    return states;
  }

  test('moves to a fresh id, with its state, when the server says its id belongs to another user', () => {
    const before = awareness.clientID;

    provider.emit('stateless', { payload: AWARENESS_ID_TAKEN });

    expect(awareness.clientID).not.toBe(before);
    expect(document.clientID).toBe(awareness.clientID);
    expect(awareness.getLocalState()).toEqual(ada);
    // Under the new id, at a clock peers take, and nothing of its own left under the old one.
    expect(seenByPeer()).toEqual(new Map([[awareness.clientID, ada]]));
  });

  test('ignores any other message from the server', () => {
    const before = awareness.clientID;
    provider.emit('stateless', { payload: 'something else' });
    provider.emit('stateless', 'not an event');
    expect(awareness.clientID).toBe(before);
  });

  test("moves to a fresh id, keeping its own state, when a peer's state arrives under its id", () => {
    const before = awareness.clientID;
    const squatter = new Awareness(new Y.Doc());
    squatter.clientID = before;
    for (let tick = 0; tick < 5; tick += 1) squatter.setLocalState({ user: { userId: 'u-eve', name: `Eve ${tick}` } });

    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(squatter, [before]), 'remote');

    expect(awareness.clientID).not.toBe(before);
    expect(awareness.getLocalState()).toEqual(ada);
    squatter.destroy();
  });

  test('follows the document when Yjs gives it a new id after seeing its own used by another client', () => {
    document.getText('codemirror').insert(0, 'mine');
    // Another document writing under this document's id, further than this one has: Yjs sees a clash.
    const other = new Y.Doc();
    other.clientID = document.clientID;
    other.getText('codemirror').insert(0, 'somebody else');
    const before = document.clientID;

    Y.applyUpdate(document, Y.encodeStateAsUpdate(other));

    expect(document.clientID).not.toBe(before);
    expect(awareness.clientID).toBe(document.clientID);
    expect(seenByPeer()).toEqual(new Map([[awareness.clientID, ada]]));
    other.destroy();
  });

  test('republishes its state at a new clock each time the document is in step again', () => {
    const peer = new Awareness(new Y.Doc());
    applyAwarenessUpdate(peer, encodeAwarenessUpdate(awareness, [awareness.clientID]), 'remote');
    const changes: number[][] = [];
    peer.on('update', ({ updated }: { updated: number[] }) => { changes.push(updated); });

    provider.emit('synced', { state: true });
    applyAwarenessUpdate(peer, encodeAwarenessUpdate(awareness, [awareness.clientID]), 'remote');

    expect(changes).toEqual([[awareness.clientID]]);
    peer.destroy();
  });

  test('publishes nothing on a sync while it has no state', () => {
    awareness.setLocalState(null);
    provider.emit('synced', { state: true });
    expect(awareness.getLocalState()).toBeNull();
  });

  test('does nothing once stopped', () => {
    stop();
    const before = awareness.clientID;
    provider.emit('stateless', { payload: AWARENESS_ID_TAKEN });
    expect(awareness.clientID).toBe(before);
  });
});
