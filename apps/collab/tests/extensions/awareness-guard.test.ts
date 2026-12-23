import pino from 'pino';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Extension, Server } from '@hocuspocus/server';
import type { SystemSettingRepository } from '@asciidocollab/domain';
import { COLLAB_TEXT_NAME, presenceRoomName } from '@asciidocollab/shared';
import { createCollabServer } from '../../src/server.js';
import { AwarenessGuardExtension } from '../../src/extensions/awareness-guard.js';

const ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE = presenceRoomName('550e8400-e29b-41d4-a716-446655440001');
const ADA = '550e8400-e29b-41d4-a716-446655440003';
const BOB = '550e8400-e29b-41d4-a716-446655440004';
const EVE = '550e8400-e29b-41d4-a716-446655440005';

const userOf = (userId: string, name: string) => ({ userId, name, color: '#30bced', colorLight: '#30bced33', avatarKey: null });
const position = { type: null, tname: COLLAB_TEXT_NAME, item: null, assoc: 0 };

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

describe('the awareness guard on a running collab server', () => {
  let server: Server;
  const providers: HocuspocusProvider[] = [];
  /** The states the server kept from each update, in arrival order, by the user the sender signed in as. */
  let relayed: { sender: unknown; states: Map<number, unknown> }[];

  beforeEach(async () => {
    relayed = [];
    const record: Extension = {
      async beforeHandleAwareness({ states, context }) {
        relayed.push({ sender: context?.userId, states: new Map(states) });
      },
    };
    const settings: SystemSettingRepository = { get: async () => '30', set: async () => {} };
    server = await createCollabServer(
      { port: 0, logger: pino({ level: 'silent' }) },
      [signIn, new AwarenessGuardExtension({ logger: pino({ level: 'silent' }) }), record],
      settings,
    );
    server.configuration.quiet = true;
    server.configuration.stopOnSignals = false;
    await server.listen();
  });

  afterEach(async () => {
    for (const provider of providers.splice(0)) provider.destroy();
    await server.destroy();
  });

  async function join(userId: string, room = ROOM, clientId?: number): Promise<HocuspocusProvider> {
    const document = new Y.Doc();
    if (clientId !== undefined) document.clientID = clientId;
    const provider = new HocuspocusProvider({ url: `ws://127.0.0.1:${server.address.port}`, name: room, document, token: userId });
    providers.push(provider);
    await until(() => provider.isSynced);
    return provider;
  }

  it('relays a well-formed state to the other clients in the room', async () => {
    const ada = await join(ADA);
    const bob = await join(BOB);
    const state = { user: userOf(ADA, 'Ada'), cursor: { anchor: position, head: position } };

    ada.awareness?.setLocalState(state);

    await until(() => bob.awareness?.getStates().get(ada.document.clientID)?.user !== undefined);
    expect(bob.awareness?.getStates().get(ada.document.clientID)).toEqual(state);
  });

  it.each([
    ['names another user', { user: userOf(BOB, 'Bob') }],
    ['carries CSS in a colour', { user: { ...userOf(EVE, 'Eve'), color: 'red; position: fixed; inset: 0' } }],
    ['carries a name past 100 characters', { user: userOf(EVE, 'e'.repeat(101)) }],
    ['carries a cursor y-codemirror cannot resolve', { user: userOf(EVE, 'Eve'), cursor: { anchor: { ...position, tname: 'nope' }, head: position } }],
  ])('never relays a state that %s', async (_case, state) => {
    const bob = await join(BOB);
    const eve = await join(EVE);
    const before = relayed.filter(({ sender }) => sender === EVE).length;

    eve.awareness?.setLocalState(state);
    // Her own well-formed state, sent next, still reaches Bob.
    const marker = { user: userOf(EVE, 'Eve after') };
    await until(() => relayed.filter(({ sender }) => sender === EVE).length > before);
    const kept = relayed.findLast(({ sender }) => sender === EVE)?.states;
    expect(kept?.has(eve.document.clientID)).toBe(false);
    expect(bob.awareness?.getStates().get(eve.document.clientID)).not.toEqual(state);

    eve.awareness?.setLocalState(marker);
    await until(() => bob.awareness?.getStates().get(eve.document.clientID)?.user !== undefined);
    expect(bob.awareness?.getStates().get(eve.document.clientID)).toEqual(marker);
  });

  it('never lets one connection publish under the client id of another', async () => {
    const ada = await join(ADA);
    const bob = await join(BOB);
    const adaState = { user: userOf(ADA, 'Ada') };
    ada.awareness?.setLocalState(adaState);
    await until(() => bob.awareness?.getStates().get(ada.document.clientID)?.user !== undefined);

    const eve = await join(EVE, ROOM, ada.document.clientID);
    const before = relayed.filter(({ sender }) => sender === EVE).length;
    eve.awareness?.setLocalState({ user: userOf(EVE, 'Eve as Ada') });
    await until(() => relayed.filter(({ sender }) => sender === EVE).length > before);

    expect(relayed.findLast(({ sender }) => sender === EVE)?.states.has(ada.document.clientID)).toBe(false);
    expect(bob.awareness?.getStates().get(ada.document.clientID)).toEqual(adaState);
  });

  it('checks a read-only presence connection the same way', async () => {
    const bob = await join(BOB, PRESENCE);
    const eve = await join(EVE, PRESENCE);
    const before = relayed.filter(({ sender }) => sender === EVE).length;

    eve.awareness?.setLocalState({ user: userOf(ADA, 'Ada'), openFileNodeId: 'n1' });
    await until(() => relayed.filter(({ sender }) => sender === EVE).length > before);
    expect(relayed.findLast(({ sender }) => sender === EVE)?.states.has(eve.document.clientID)).toBe(false);

    const own = { user: userOf(EVE, 'Eve'), openFileNodeId: 'n1', cursorLine: 3 };
    eve.awareness?.setLocalState(own);
    await until(() => bob.awareness?.getStates().get(eve.document.clientID)?.user !== undefined);
    expect(bob.awareness?.getStates().get(eve.document.clientID)).toEqual(own);
  });
});
