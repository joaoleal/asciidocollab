import pino from 'pino';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Extension, Server } from '@hocuspocus/server';
import type { SystemSettingRepository } from '@asciidocollab/domain';
import { COLLAB_TEXT_NAME, awarenessIdTakenMessage, colorForUser, presenceRoomName } from '@asciidocollab/shared';
import { createCollabServer } from '../../src/server.js';
import { CLIENT_ID_BINDING_MS } from '../../src/extensions/awareness-guard.js';

const ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE = presenceRoomName('550e8400-e29b-41d4-a716-446655440001');
const NODE = '550e8400-e29b-41d4-a716-446655440006';
const ADA = '550e8400-e29b-41d4-a716-446655440003';
const BOB = '550e8400-e29b-41d4-a716-446655440004';
const EVE = '550e8400-e29b-41d4-a716-446655440005';

const userOf = (userId: string, name: string) => ({ userId, name, ...colorForUser(userId), avatarKey: null });
const endOfText = { type: null, tname: COLLAB_TEXT_NAME, item: null, assoc: 0 };

/** Signs a connection in as the user its token names, read-only in a presence room, as the real auth hook does. */
const signIn: Extension = {
  async onAuthenticate({ token, context, documentName, connectionConfig }) {
    context.userId = token;
    if (documentName === PRESENCE) connectionConfig.readOnly = true;
  },
};

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('The awaited state was never reached');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

/** A state as a peer receives it: plain data, without the class of a `Y.RelativePosition`. */
const onTheWire = (state: object): unknown => structuredClone(state);

// The guard is not passed in: createCollabServer adds it to every server, and these tests prove it.
describe('the awareness guard on a running collab server', () => {
  let server: Server;
  const providers: HocuspocusProvider[] = [];
  const forged: Awareness[] = [];
  /** The number of awareness updates the server has handled from each user. */
  let handled: Map<unknown, number>;
  /** The guard's clock, moved by hand. */
  let clock: number;

  beforeEach(async () => {
    handled = new Map();
    clock = 0;
    const count: Extension = {
      async beforeHandleAwareness({ context }) {
        handled.set(context?.userId, (handled.get(context?.userId) ?? 0) + 1);
      },
    };
    const settings: SystemSettingRepository = { get: async () => '30', set: async () => {} };
    server = await createCollabServer({ port: 0, logger: pino({ level: 'silent' }), now: () => clock }, [signIn, count], settings);
    server.configuration.quiet = true;
    server.configuration.stopOnSignals = false;
    await server.listen();
  });

  afterEach(async () => {
    for (const provider of providers.splice(0)) provider.destroy();
    for (const awareness of forged.splice(0)) awareness.destroy();
    await server.destroy();
  });

  /** Opens a room as `userId`, once its first awareness update has been handled, with an optional client id. */
  async function join(userId: string, room = ROOM, clientId?: number): Promise<HocuspocusProvider> {
    const document = new Y.Doc();
    if (clientId !== undefined) document.clientID = clientId;
    const before = handled.get(userId) ?? 0;
    const provider = new HocuspocusProvider({ url: `ws://127.0.0.1:${server.address.port}`, name: room, document, token: userId });
    providers.push(provider);
    await until(() => provider.isSynced && (handled.get(userId) ?? 0) > before);
    return provider;
  }

  /** Every state `peer` receives for `clientId` from now on. */
  function received(peer: HocuspocusProvider, clientId: number): unknown[] {
    const states: unknown[] = [];
    peer.awareness?.on('change', () => {
      const state = peer.awareness?.getStates().get(clientId);
      if (state) states.push(onTheWire(state));
    });
    return states;
  }

  /** Waits until `peer` holds `state` for `clientId`. */
  async function holds(peer: HocuspocusProvider, clientId: number, state: object): Promise<void> {
    const expected = JSON.stringify(onTheWire(state));
    await until(() => JSON.stringify(peer.awareness?.getStates().get(clientId)) === expected);
  }

  it('relays the state a client publishes, a cursor inside the text included', async () => {
    const ada = await join(ADA);
    const bob = await join(BOB);
    const text = ada.document.getText(COLLAB_TEXT_NAME);
    text.insert(0, 'hello world');
    // Exactly what y-codemirror publishes: the RelativePosition objects themselves.
    const state = {
      user: userOf(ADA, 'Ada'),
      cursor: { anchor: Y.createRelativePositionFromTypeIndex(text, 2), head: Y.createRelativePositionFromTypeIndex(text, 7, -1) },
    };

    ada.awareness?.setLocalState(state);

    await holds(bob, ada.document.clientID, state);
  });

  it.each([
    ['names another user', { user: userOf(BOB, 'Bob') }],
    ['carries CSS in a colour', { user: { ...userOf(EVE, 'Eve'), color: 'red; position: fixed; inset: 0' } }],
    ["carries another user's colour", { user: { ...userOf(EVE, 'Eve'), color: colorForUser(ADA).color, colorLight: colorForUser(ADA).colorLight } }],
    ['carries a name past 100 characters', { user: userOf(EVE, 'e'.repeat(101)) }],
    ['carries a cursor y-codemirror cannot resolve', { user: userOf(EVE, 'Eve'), cursor: { anchor: { ...endOfText, tname: 'nope' }, head: endOfText } }],
    ['carries a cursor but no identity', { cursor: { anchor: endOfText, head: endOfText } }],
  ])('never relays a state that %s', async (_case, state) => {
    const bob = await join(BOB);
    const eve = await join(EVE);
    const seen = received(bob, eve.document.clientID);

    eve.awareness?.setLocalState(state);
    // Sent after the bad state on the same socket, so once Bob has it the bad one has been handled.
    const own = { user: userOf(EVE, 'Eve') };
    eve.awareness?.setLocalState(own);

    await holds(bob, eve.document.clientID, own);
    expect(seen).not.toContainEqual(onTheWire(state));
  });

  it('never lets another user publish under the client id of one who is still there', async () => {
    const ada = await join(ADA);
    const bob = await join(BOB);
    const adaState = { user: userOf(ADA, 'Ada') };
    ada.awareness?.setLocalState(adaState);
    await holds(bob, ada.document.clientID, adaState);
    const seen = received(bob, ada.document.clientID);

    const eve = await join(EVE, ROOM, ada.document.clientID);
    const before = handled.get(EVE) ?? 0;
    eve.awareness?.setLocalState({ user: userOf(EVE, 'Eve as Ada') });
    await until(() => (handled.get(EVE) ?? 0) > before);
    // An empty state under the id would take Ada off everyone's screen.
    eve.awareness?.setLocalState({});
    await until(() => (handled.get(EVE) ?? 0) > before + 1);

    expect(seen).toEqual([]);
    expect(bob.awareness?.getStates().get(ada.document.clientID)).toEqual(adaState);
  });

  it("keeps a client's id for its user while it is away, so it is still itself when it reconnects", async () => {
    const bob = await join(BOB);
    const ada = await join(ADA);
    const adaId = ada.document.clientID;
    const adaState = { user: userOf(ADA, 'Ada') };
    ada.awareness?.setLocalState(adaState);
    await holds(bob, adaId, adaState);
    await ada.disconnect();
    await until(() => !bob.awareness?.getStates().has(adaId));
    const seen = received(bob, adaId);

    // While Ada is away, Eve publishes under her id with a clock ahead of hers: relayed, it would also
    // overwrite Ada's own state when she reconnects.
    const eve = await join(EVE, ROOM, adaId);
    const before = handled.get(EVE) ?? 0;
    for (let tick = 0; tick < 20; tick += 1) eve.awareness?.setLocalState({ user: userOf(EVE, `Eve ${tick}`) });
    await until(() => (handled.get(EVE) ?? 0) >= before + 20);

    const handledFromAda = handled.get(ADA) ?? 0;
    await ada.connect();
    await until(() => ada.isSynced && (handled.get(ADA) ?? 0) > handledFromAda);
    expect(ada.awareness?.getLocalState()).toEqual(adaState);

    // Peers take her back at her next change (Yjs ignores a resent clock); it still names her.
    const moved = { user: userOf(ADA, 'Ada'), cursor: { anchor: endOfText, head: endOfText } };
    ada.awareness?.setLocalState(moved);
    await holds(bob, adaId, moved);
    expect(seen.filter((state) => JSON.stringify(state).includes(EVE))).toEqual([]);
  });

  it('relays identities from one connection under no more than four client ids', async () => {
    const bob = await join(BOB);
    const eve = await join(EVE);
    eve.awareness?.setLocalState({ user: userOf(EVE, 'Eve') });
    await holds(bob, eve.document.clientID, { user: userOf(EVE, 'Eve') });
    // Extra client ids forwarded through Eve's one connection, as a modified client could send them.
    for (let index = 0; index < 6; index += 1) forge(eve, 1000 + index, { user: userOf(EVE, `Eve ${index}`) });
    const again = { user: userOf(EVE, 'Eve again') };
    eve.awareness?.setLocalState(again);

    await holds(bob, eve.document.clientID, again);
    const eves = [...(bob.awareness?.getStates().values() ?? [])].filter((state) => JSON.stringify(state).includes(EVE));
    expect(eves).toHaveLength(4);
  });

  /** Forwards, through `via`'s connection, a state under a client id of its own choosing. */
  function forge(via: HocuspocusProvider, clientId: number, state: Record<string, unknown>): void {
    const awareness = forgedAwareness(clientId);
    awareness.setLocalState(state);
    send(via, awareness);
  }

  /** An awareness under a client id of the test's choosing, destroyed after the test. */
  function forgedAwareness(clientId: number): Awareness {
    const document = new Y.Doc();
    document.clientID = clientId;
    const awareness = new Awareness(document);
    forged.push(awareness);
    return awareness;
  }

  /** Forwards the current state of `awareness` through `via`'s connection. */
  function send(via: HocuspocusProvider, awareness: Awareness): void {
    if (via.awareness) applyAwarenessUpdate(via.awareness, encodeAwarenessUpdate(awareness, [awareness.clientID]), 'forged');
  }

  it('relays an empty state only under a client id its sender has published an identity under', async () => {
    const bob = await join(BOB);
    const eve = await join(EVE);
    for (let index = 0; index < 20; index += 1) forge(eve, 2000 + index, {});
    const own = { user: userOf(EVE, 'Eve') };
    eve.awareness?.setLocalState(own);

    await holds(bob, eve.document.clientID, own);
    expect([...(bob.awareness?.getStates().keys() ?? [])].filter((clientId) => clientId >= 2000 && clientId < 2020)).toEqual([]);
  });

  it("keeps a client's id bound to its user when the room is unloaded and loaded again", async () => {
    const ada = await join(ADA);
    const adaId = ada.document.clientID;
    ada.awareness?.setLocalState({ user: userOf(ADA, 'Ada') });
    await until(() => (handled.get(ADA) ?? 0) >= 2);
    ada.destroy();
    await until(() => !server.hocuspocus.documents.has(ROOM));

    const bob = await join(BOB);
    const seen = received(bob, adaId);
    const eve = await join(EVE, ROOM, adaId);
    const own = { user: userOf(EVE, 'Eve as Ada') };
    const before = handled.get(EVE) ?? 0;
    eve.awareness?.setLocalState(own);
    await until(() => (handled.get(EVE) ?? 0) > before);

    expect(seen).toEqual([]);
    expect(bob.awareness?.getStates().has(adaId)).toBe(false);
  });

  it('keeps the id of a client that goes on publishing, an emptied state included, past every sweep', async () => {
    const bob = await join(BOB);
    const ada = await join(ADA);
    const adaId = ada.document.clientID;
    ada.awareness?.setLocalState({ user: userOf(ADA, 'Ada') });
    await holds(bob, adaId, { user: userOf(ADA, 'Ada') });
    const seen = received(bob, adaId);

    // Her editor closed, her session goes on renewing an empty state while the clock passes the binding.
    for (let minute = 1; minute <= 12; minute += 1) {
      clock += 61_000;
      const before = handled.get(ADA) ?? 0;
      ada.awareness?.setLocalState({});
      await until(() => (handled.get(ADA) ?? 0) > before);
    }
    const eve = await join(EVE, ROOM, adaId);
    const before = handled.get(EVE) ?? 0;
    for (let tick = 0; tick < 20; tick += 1) eve.awareness?.setLocalState({ user: userOf(EVE, `Eve ${tick}`) });
    await until(() => (handled.get(EVE) ?? 0) >= before + 20);

    expect(seen.filter((state) => JSON.stringify(state).includes(EVE))).toEqual([]);
  });

  it('lets a client id go once its user has been away for longer than the binding lasts', async () => {
    const bob = await join(BOB);
    const ada = await join(ADA);
    const adaId = ada.document.clientID;
    ada.awareness?.setLocalState({ user: userOf(ADA, 'Ada') });
    await holds(bob, adaId, { user: userOf(ADA, 'Ada') });
    ada.destroy();
    await until(() => !bob.awareness?.getStates().has(adaId));

    clock += CLIENT_ID_BINDING_MS + 60_001;
    const eve = await join(EVE, ROOM, adaId);
    // Yjs takes a state only from a clock ahead of the last one it holds for the id, Ada's.
    for (let tick = 0; tick < 20; tick += 1) eve.awareness?.setLocalState({ user: userOf(EVE, `Eve ${tick}`) });
    const own = { user: userOf(EVE, 'Eve') };
    eve.awareness?.setLocalState(own);

    await holds(bob, adaId, own);
  });

  it('tells a connection whose state was refused because its client id belongs to another user', async () => {
    const ada = await join(ADA);
    ada.awareness?.setLocalState({ user: userOf(ADA, 'Ada') });
    await until(() => (handled.get(ADA) ?? 0) >= 2);
    const eve = await join(EVE, ROOM, ada.document.clientID);
    const told: unknown[] = [];
    eve.on('stateless', ({ payload }: { payload: string }) => { told.push(payload); });

    // A burst sent before the first refusal arrives: the client must move once, not once per update.
    for (let tick = 0; tick < 3; tick += 1) eve.awareness?.setLocalState({ user: userOf(EVE, `Eve ${tick}`) });
    const before = handled.get(EVE) ?? 0;
    eve.awareness?.setLocalState({ user: userOf(EVE, 'Eve') });
    await until(() => (handled.get(EVE) ?? 0) > before && told.length > 0);

    expect(told).toEqual([awarenessIdTakenMessage(ada.document.clientID)]);
  });

  it('shows a client that moves to new ids, emptying each one it leaves, once and for good', async () => {
    const bob = await join(BOB);
    const ada = await join(ADA);
    const awareness = ada.awareness;
    if (!awareness) throw new Error('The provider has no awareness');
    const shown = { user: userOf(ADA, 'Ada') };
    awareness.setLocalState(shown);
    await holds(bob, awareness.clientID, shown);

    // What the client does when Yjs gives its document a new id: empty the old id, then publish under
    // the new one, twice, as the first state of a new id carries a clock peers ignore.
    for (let move = 1; move <= 6; move += 1) {
      awareness.setLocalState({});
      awareness.clientID = 3000 + move;
      awareness.setLocalState({});
      awareness.setLocalState(shown);
      await holds(bob, awareness.clientID, shown);
    }

    const showing = [...(bob.awareness?.getStates().values() ?? [])].filter((state) => JSON.stringify(state).includes(ADA));
    expect(showing).toHaveLength(1);
  });

  it('binds no more than 32 client ids for one connection, emptied ones included', async () => {
    const bob = await join(BOB);
    const eve = await join(EVE);
    eve.awareness?.setLocalState({ user: userOf(EVE, 'Eve') });
    await holds(bob, eve.document.clientID, { user: userOf(EVE, 'Eve') });

    // Each id shown and emptied again, so the limit on ids shown at once never applies.
    for (let index = 0; index < 40; index += 1) {
      const awareness = forgedAwareness(4000 + index);
      awareness.setLocalState({ user: userOf(EVE, `Eve ${index}`) });
      send(eve, awareness);
      awareness.setLocalState({});
      send(eve, awareness);
    }
    const last = { user: userOf(EVE, 'Eve at last') };
    eve.awareness?.setLocalState(last);
    await holds(bob, eve.document.clientID, last);

    // Eve's own id is the first of the 32; an id refused is never relayed, not even emptied.
    const forgedIds = [...(bob.awareness?.getStates().keys() ?? [])].filter((clientId) => clientId >= 4000 && clientId < 4040);
    expect(forgedIds.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 31 }, (_, index) => 4000 + index));
  });

  it("takes a client's state away when the connection now publishing it closes, not an older one", async () => {
    const bob = await join(BOB);
    const old = await join(ADA);
    const adaId = old.document.clientID;
    old.awareness?.setLocalState({ user: userOf(ADA, 'Ada') });
    await holds(bob, adaId, { user: userOf(ADA, 'Ada') });

    // The same client over a new connection while the old one has not closed yet, as after a network
    // change: its states, with a clock ahead of the old connection's, now come from the new one.
    const now = await join(ADA, ROOM, adaId);
    for (let tick = 0; tick < 10; tick += 1) now.awareness?.setLocalState({ user: userOf(ADA, 'Ada'), cursor: null });
    const moved = { user: userOf(ADA, 'Ada'), cursor: { anchor: endOfText, head: endOfText } };
    now.awareness?.setLocalState(moved);
    await holds(bob, adaId, moved);

    const closed = server.hocuspocus.documents.get(ROOM)?.getConnectionsCount() ?? 0;
    old.destroy();
    await until(() => (server.hocuspocus.documents.get(ROOM)?.getConnectionsCount() ?? 0) < closed);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(bob.awareness?.getStates().get(adaId)).toEqual(moved);

    now.destroy();
    await until(() => !bob.awareness?.getStates().has(adaId));
  });

  it('relays an emptied state, which takes a user off the screen while the connection stays open', async () => {
    const ada = await join(ADA);
    const bob = await join(BOB);
    const shown = { user: userOf(ADA, 'Ada'), cursor: { anchor: endOfText, head: endOfText } };
    ada.awareness?.setLocalState(shown);
    await holds(bob, ada.document.clientID, shown);

    // What a client sends when its editor closes but its session goes on: a removal (null) is never
    // relayed while the connection stays open, so the state is emptied instead.
    ada.awareness?.setLocalState({});

    await holds(bob, ada.document.clientID, {});
  });

  it('checks a read-only presence connection the same way', async () => {
    const bob = await join(BOB, PRESENCE);
    const eve = await join(EVE, PRESENCE);
    const spoof = { user: userOf(ADA, 'Ada'), openFileNodeId: NODE };
    const seen = received(bob, eve.document.clientID);

    eve.awareness?.setLocalState(spoof);
    const own = { user: userOf(EVE, 'Eve'), openFileNodeId: NODE, cursorLine: 3 };
    eve.awareness?.setLocalState(own);

    await holds(bob, eve.document.clientID, own);
    expect(seen).not.toContainEqual(spoof);
  });
});
