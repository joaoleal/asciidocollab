import pino from 'pino';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Extension, Server } from '@hocuspocus/server';
import type { SystemSettingRepository } from '@asciidocollab/domain';
import { COLLAB_TEXT_NAME, presenceRoomName } from '@asciidocollab/shared';
import { createCollabServer } from '../../src/server.js';

const ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE = presenceRoomName('550e8400-e29b-41d4-a716-446655440001');
const NODE = '550e8400-e29b-41d4-a716-446655440006';
const ADA = '550e8400-e29b-41d4-a716-446655440003';
const BOB = '550e8400-e29b-41d4-a716-446655440004';
const EVE = '550e8400-e29b-41d4-a716-446655440005';

const userOf = (userId: string, name: string) => ({ userId, name, color: '#30bced', colorLight: '#30bced33', avatarKey: null });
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

  beforeEach(async () => {
    handled = new Map();
    const count: Extension = {
      async beforeHandleAwareness({ context }) {
        handled.set(context?.userId, (handled.get(context?.userId) ?? 0) + 1);
      },
    };
    const settings: SystemSettingRepository = { get: async () => '30', set: async () => {} };
    server = await createCollabServer({ port: 0, logger: pino({ level: 'silent' }) }, [signIn, count], settings);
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
    for (let index = 0; index < 6; index += 1) {
      const document = new Y.Doc();
      document.clientID = 1000 + index;
      const awareness = new Awareness(document);
      forged.push(awareness);
      awareness.setLocalState({ user: userOf(EVE, `Eve ${index}`) });
      if (eve.awareness) applyAwarenessUpdate(eve.awareness, encodeAwarenessUpdate(awareness, [awareness.clientID]), 'forged');
    }
    const again = { user: userOf(EVE, 'Eve again') };
    eve.awareness?.setLocalState(again);

    await holds(bob, eve.document.clientID, again);
    const eves = [...(bob.awareness?.getStates().values() ?? [])].filter((state) => JSON.stringify(state).includes(EVE));
    expect(eves).toHaveLength(4);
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
