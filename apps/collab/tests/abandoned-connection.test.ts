import pino from 'pino';
import type { Extension, Server } from '@hocuspocus/server';
import type { SystemSettingRepository } from '@asciidocollab/domain';
import { COLLAB_DOCUMENT_FORMAT, COLLAB_DOCUMENT_FORMAT_PARAMETER } from '@asciidocollab/shared';
import { createCollabServer, type DocumentByYjsStateLookup } from '../src/server.js';

const ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE = 'presence/550e8400-e29b-41d4-a716-446655440001';
const DOCUMENT = { id: { value: '550e8400-e29b-41d4-a716-446655440010' } };

/** The frame a provider opens a room with: the room name, then an auth message carrying an empty token. */
function authFrame(room: string): Uint8Array<ArrayBuffer> {
  const name = new TextEncoder().encode(room);
  return Uint8Array.from([name.length, ...name, 2, 0, 0]);
}

/** A step of the connect that the test holds open until it has seen what it wants. */
function gate() {
  const opened = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  return {
    open: () => opened.resolve(),
    reached: reached.promise,
    pass: async () => { reached.resolve(); await opened.promise; },
  };
}

/** Loads that wait for `finish`; the first `failures` of them then fail, the later ones succeed. */
function loads(failures: number) {
  const loading = gate();
  let seen = 0;
  const extension: Extension = {
    onLoadDocument: async () => {
      seen += 1;
      const fails = seen <= failures;
      await loading.pass();
      if (fails) throw new Error('The stored document cannot be read');
    },
  };
  return { extension, reached: loading.reached, finish: loading.open };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('The awaited state was never reached');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

describe('a connection that ends before it is set up', () => {
  let server: Server;
  let sessions: Set<string>;
  let released: string[];
  const sockets: WebSocket[] = [];

  /** Starts a server over an in-memory session ledger; `onOpen` runs while a session row is being written. */
  async function start(extension: Extension, onOpen: () => Promise<void> = async () => {}, onClose: () => Promise<void> = async () => {}) {
    sessions = new Set();
    released = [];
    const settings: SystemSettingRepository = { get: async () => '30', set: async () => {} };
    const documents: DocumentByYjsStateLookup = { findByYjsStateId: jest.fn().mockResolvedValue(DOCUMENT) };
    server = await createCollabServer(
      { port: 0, logger: pino({ level: 'silent' }) },
      [extension],
      settings,
      {
        onRoomOpen: async (_projectId, documentId) => {
          await onOpen();
          sessions.add(documentId.value);
          return { success: true, value: undefined };
        },
        onRoomClose: async (_projectId, documentId) => {
          await onClose();
          sessions.delete(documentId.value);
          return { success: true, value: undefined };
        },
        onConnectionRejected: (socketId) => { released.push(socketId); },
      },
      documents,
    );
    server.configuration.quiet = true;
    server.configuration.stopOnSignals = false;
    await server.listen();
  }

  async function connect(room = ROOM): Promise<WebSocket> {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address.port}?${COLLAB_DOCUMENT_FORMAT_PARAMETER}=${COLLAB_DOCUMENT_FORMAT}`);
    sockets.push(socket);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    socket.send(authFrame(room));
    return socket;
  }

  /** Closes the socket and waits until both ends have seen it. */
  async function leave(socket: WebSocket): Promise<void> {
    const closed = new Promise((resolve) => { socket.addEventListener('close', resolve); });
    socket.close();
    await closed;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }

  const connections = () => server.hocuspocus.documents.get(ROOM)?.getConnectionsCount() ?? 0;

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await server.destroy();
  });

  it('opens no session when the client left while it was being authorized', async () => {
    const authorizing = gate();
    await start({ onConnect: authorizing.pass });
    const socket = await connect();
    await authorizing.reached;
    await leave(socket);
    authorizing.open();

    await until(() => released.length === 1);
    expect([...sessions]).toEqual([]);
  });

  it('closes the session again when the client left while it was being opened', async () => {
    const opening = gate();
    await start({}, opening.pass);
    const socket = await connect();
    await opening.reached;
    await leave(socket);
    opening.open();

    await until(() => released.length === 1);
    expect([...sessions]).toEqual([]);
  });

  it('frees what a presence connection reserved when the client left early', async () => {
    const authorizing = gate();
    await start({ onConnect: authorizing.pass });
    const socket = await connect(PRESENCE);
    await authorizing.reached;
    await leave(socket);
    authorizing.open();

    await until(() => released.length === 1);
  });

  it('keeps the session of a colleague who is in the same file', async () => {
    const opening = gate();
    let first = true;
    await start({}, async () => {
      if (first) { first = false; return; }
      await opening.pass();
    });
    await connect();
    await until(() => connections() === 1);
    const socket = await connect();
    await opening.reached;
    await leave(socket);
    opening.open();

    await until(() => released.length === 1);
    expect([...sessions]).toEqual([DOCUMENT.id.value]);
  });

  it('keeps the session of a colleague who arrives while it is being closed', async () => {
    const closing = gate();
    await start({}, undefined, closing.pass);
    const socket = await connect();
    await until(() => connections() === 1);
    await leave(socket);
    await closing.reached;
    await connect();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    closing.open();

    await until(() => connections() === 1);
    expect([...sessions]).toEqual([DOCUMENT.id.value]);
  });

  it('closes the session when the last client leaves, as before', async () => {
    await start({});
    const socket = await connect();
    await until(() => connections() === 1);
    expect([...sessions]).toEqual([DOCUMENT.id.value]);
    await leave(socket);
    await until(() => sessions.size === 0);
    expect(released).toEqual([]);
  });

  describe('when the document fails to load', () => {
    const row = DOCUMENT.id.value;

    it('gives back the session and the slot', async () => {
      const load = loads(1);
      await start(load.extension);
      await connect();
      await load.reached;
      expect([...sessions]).toEqual([row]);
      load.finish();

      await until(() => released.length === 1 && sessions.size === 0);
    });

    it('destroys the document, whose timer would keep it in memory', async () => {
      const destroyed = jest.fn();
      await start({
        onLoadDocument: async ({ document }) => {
          document.on('destroy', destroyed);
          throw new Error('The stored document cannot be read');
        },
      });
      await connect();

      await until(() => released.length === 1);
      expect(destroyed).toHaveBeenCalledTimes(1);
    });

    it('gives back the slot of every client that waited on the same load', async () => {
      const load = loads(1);
      let opened = 0;
      await start(load.extension, async () => { opened += 1; });
      await connect();
      await load.reached;
      await connect();
      await until(() => opened === 2);
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      load.finish();

      await until(() => released.length === 2 && sessions.size === 0);
      expect(new Set(released).size).toBe(2);
    });

    it('gives back the session and the slot of a client that left during the load', async () => {
      const load = loads(1);
      await start(load.extension);
      const socket = await connect();
      await load.reached;
      await leave(socket);
      load.finish();

      await until(() => released.length === 1 && sessions.size === 0);
    });

    it('frees what a presence connection reserved', async () => {
      const load = loads(1);
      await start(load.extension);
      await connect(PRESENCE);
      await load.reached;
      load.finish();

      await until(() => released.length === 1);
    });

    it('opens and closes normally the next time', async () => {
      const load = loads(1);
      await start(load.extension);
      await connect();
      load.finish();
      await until(() => released.length === 1 && sessions.size === 0);

      const socket = await connect();
      await until(() => connections() === 1);
      expect([...sessions]).toEqual([row]);
      await leave(socket);
      await until(() => sessions.size === 0);
      expect(released).toHaveLength(1);
    });

    it('keeps the session of a colleague who got in before it could be given back', async () => {
      const load = loads(1);
      const opening = gate();
      let first = true;
      await start(load.extension, async () => {
        if (first) { first = false; return; }
        await opening.pass();
      });
      await connect();
      await load.reached;
      const colleague = await connect();
      await opening.reached;
      load.finish();
      await until(() => released.length === 1);
      opening.open();

      await until(() => connections() === 1);
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect([...sessions]).toEqual([row]);
      await leave(colleague);
      await until(() => sessions.size === 0);
      expect(released).toHaveLength(1);
    });
  });
});
