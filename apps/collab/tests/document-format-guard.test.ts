import pino from 'pino';
import * as Y from 'yjs';
import type { Extension, Server } from '@hocuspocus/server';
import type { SystemSettingRepository } from '@asciidocollab/domain';
import {
  COLLAB_DOCUMENT_FORMAT,
  COLLAB_DOCUMENT_FORMAT_PARAMETER,
  COLLAB_REFUSED_OUTDATED_CLIENT,
} from '@asciidocollab/shared';
import { createCollabServer, type DocumentByYjsStateLookup } from '../src/server.js';

const ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE = 'presence/550e8400-e29b-41d4-a716-446655440001';
const DOCUMENT = { id: { value: '550e8400-e29b-41d4-a716-446655440010' } };

const SYNC = 0;
const SYNC_UPDATE = 2;
const AUTH = 2;
const AUTH_TOKEN = 0;
const AUTH_PERMISSION_DENIED = 1;
const AUTH_AUTHENTICATED = 2;

function lengthPrefix(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7F) {
    bytes.push((rest & 0x7F) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}

function withLength(bytes: Uint8Array): number[] {
  return [...lengthPrefix(bytes.length), ...bytes];
}

function encodedString(text: string): number[] {
  return withLength(new TextEncoder().encode(text));
}

/** The frame a provider opens a room with: an auth message carrying an empty token, as every page sends. */
function authFrame(room: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([...encodedString(room), AUTH, AUTH_TOKEN, ...encodedString('')]);
}

/** A sync message carrying a Yjs update that types `text` at the start of the shared text. */
function typingFrame(room: string, text: string): Uint8Array<ArrayBuffer> {
  const typing = new Y.Doc();
  typing.getText('codemirror').insert(0, text);
  return Uint8Array.from([...encodedString(room), SYNC, SYNC_UPDATE, ...withLength(Y.encodeStateAsUpdate(typing))]);
}

/** Reads the answer to an auth message: the kind, and the reason or scope that follows it. */
function readAuthAnswer(data: Uint8Array): { kind: number; detail: string } | undefined {
  let offset = 0;
  const readUint = (): number => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = data[offset];
      offset += 1;
      value += (byte & 0x7F) * 2 ** shift;
      if (byte < 0x80) return value;
      shift += 7;
    }
  };
  const readString = (): string => {
    const length = readUint();
    const text = new TextDecoder().decode(data.subarray(offset, offset + length));
    offset += length;
    return text;
  };
  readString();
  if (readUint() !== AUTH) return undefined;
  const kind = readUint();
  return { kind, detail: readString() };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('The awaited state was never reached');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

describe('a page that edits in another document format', () => {
  let server: Server;
  let sessions: string[];
  let looked: string[];
  const sockets: WebSocket[] = [];

  async function start() {
    sessions = [];
    looked = [];
    const settings: SystemSettingRepository = { get: async () => '30', set: async () => {} };
    const documents: DocumentByYjsStateLookup = { findByYjsStateId: jest.fn().mockResolvedValue(DOCUMENT) };
    const watcher: Extension = { onConnect: async ({ documentName }) => { looked.push(documentName); } };
    server = await createCollabServer(
      { port: 0, logger: pino({ level: 'silent' }) },
      [watcher],
      settings,
      {
        onRoomOpen: async (_projectId, documentId) => {
          sessions.push(documentId.value);
          return { success: true, value: undefined };
        },
        onRoomClose: async () => ({ success: true, value: undefined }),
      },
      documents,
    );
    server.configuration.quiet = true;
    server.configuration.stopOnSignals = false;
    await server.listen();
  }

  /** Opens a socket the way a page does, with `query` on its URL, and collects the answers to auth messages. */
  async function open(query: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address.port}${query}`);
    socket.binaryType = 'arraybuffer';
    sockets.push(socket);
    const answers: { kind: number; detail: string }[] = [];
    socket.addEventListener('message', (event: MessageEvent<ArrayBuffer>) => {
      const answer = readAuthAnswer(new Uint8Array(event.data));
      if (answer) answers.push(answer);
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    return { socket, answers };
  }

  const sharedText = () => server.hocuspocus.documents.get(ROOM)?.getText('codemirror').toString();

  beforeEach(start);

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await server.destroy();
  });

  it('refuses a page that names no format, as every page loaded before the update does', async () => {
    const { socket, answers } = await open('');
    socket.send(authFrame(ROOM));

    await until(() => answers.length > 0);
    expect(answers).toEqual([{ kind: AUTH_PERMISSION_DENIED, detail: COLLAB_REFUSED_OUTDATED_CLIENT }]);
  });

  it('refuses a page that names an earlier format', async () => {
    const { socket, answers } = await open(`?${COLLAB_DOCUMENT_FORMAT_PARAMETER}=crlf-as-is`);
    socket.send(authFrame(ROOM));

    await until(() => answers.length > 0);
    expect(answers).toEqual([{ kind: AUTH_PERMISSION_DENIED, detail: COLLAB_REFUSED_OUTDATED_CLIENT }]);
  });

  it('lets none of the typing a refused page sent reach the document', async () => {
    const { socket, answers } = await open('');
    // A page sends what was typed while it was away right behind its auth message, before any answer.
    socket.send(typingFrame(ROOM, 'typed before the answer'));
    socket.send(authFrame(ROOM));
    await until(() => answers.length > 0);
    socket.send(typingFrame(ROOM, 'typed after the answer'));
    await new Promise((resolve) => { setTimeout(resolve, 100); });

    expect(sharedText()).toBeUndefined();
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
  });

  it('turns the page away before anything else looks at it, so it opens no session', async () => {
    const { socket, answers } = await open('');
    socket.send(authFrame(ROOM));
    await until(() => answers.length > 0);

    expect(looked).toEqual([]);
    expect(sessions).toEqual([]);
  });

  it('accepts a page in the current format and applies what it types', async () => {
    const { socket, answers } = await open(`?${COLLAB_DOCUMENT_FORMAT_PARAMETER}=${COLLAB_DOCUMENT_FORMAT}`);
    socket.send(authFrame(ROOM));
    await until(() => answers.length > 0);
    socket.send(typingFrame(ROOM, 'typed'));

    await until(() => sharedText() === 'typed');
    expect(answers).toEqual([{ kind: AUTH_AUTHENTICATED, detail: 'read-write' }]);
    expect(sessions).toEqual([DOCUMENT.id.value]);
  });

  it('still lets an earlier page into a presence room, which carries no text', async () => {
    const { socket, answers } = await open('');
    socket.send(authFrame(PRESENCE));

    await until(() => answers.length > 0);
    expect(answers).toEqual([{ kind: AUTH_AUTHENTICATED, detail: 'read-write' }]);
  });
});
