import { Server, type Extension } from '@hocuspocus/server';
import type * as Y from 'yjs';
import { flushProjectWritebacks } from '../src/flush-writebacks';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
const OTHER_PROJECT_ID = '880e8400-e29b-41d4-a716-446655440004';
const YJS_STATE_ID = '11111111-e29b-41d4-a716-446655440111';
const ROOM = `${PROJECT_ID}/${YJS_STATE_ID}`;
const OTHER_ROOM = `${OTHER_PROJECT_ID}/${YJS_STATE_ID}`;

/** A write-back recorded by the fake persistence extension: which room, and the text it persisted. */
interface StoredWriteback {
  documentName: string;
  text: string;
}

/**
 * A real Hocuspocus server whose write-back debounce is far longer than any test, so an edit leaves a
 * store PENDING — exactly the window in which git status used to read the working tree before the
 * edit reached it.
 */
function serverWithSlowWriteback(): { server: Server; stored: StoredWriteback[] } {
  const stored: StoredWriteback[] = [];
  const extension: Extension = {
    async onStoreDocument({ documentName, document }: { documentName: string; document: Y.Doc }) {
      stored.push({ documentName, text: document.getText('codemirror').toString() });
    },
  };
  return { server: new Server({ port: 0, debounce: 60_000, maxDebounce: 120_000, extensions: [extension] }), stored };
}

describe('flushProjectWritebacks', () => {
  it('runs a pending debounced write-back now, persisting the latest live text', async () => {
    const { server, stored } = serverWithSlowWriteback();
    const editor = await server.hocuspocus.openDirectConnection(ROOM);
    try {
      await editor.transact((document) => document.getText('codemirror').insert(0, 'typed just now'));
      expect(stored).toEqual([]); // still debounced: the working tree does not have the edit yet

      const flushed = await flushProjectWritebacks(server.hocuspocus, { projectId: PROJECT_ID });

      expect(flushed).toBe(1);
      expect(stored).toEqual([{ documentName: ROOM, text: 'typed just now' }]);
    } finally {
      await editor.disconnect();
      await server.destroy();
    }
  });

  it('leaves another project’s pending write-back alone', async () => {
    const { server, stored } = serverWithSlowWriteback();
    const other = await server.hocuspocus.openDirectConnection(OTHER_ROOM);
    try {
      await other.transact((document) => document.getText('codemirror').insert(0, 'not this project'));

      const flushed = await flushProjectWritebacks(server.hocuspocus, { projectId: PROJECT_ID });

      expect(flushed).toBe(0);
      expect(stored).toEqual([]);
    } finally {
      await other.disconnect();
      await server.destroy();
    }
  });

  it('stores nothing for a loaded document whose write-back already happened', async () => {
    const { server, stored } = serverWithSlowWriteback();
    const editor = await server.hocuspocus.openDirectConnection(ROOM);
    try {
      await editor.transact((document) => document.getText('codemirror').insert(0, 'saved'));
      await flushProjectWritebacks(server.hocuspocus, { projectId: PROJECT_ID });
      stored.length = 0;

      const flushed = await flushProjectWritebacks(server.hocuspocus, { projectId: PROJECT_ID });

      expect(flushed).toBe(0);
      expect(stored).toEqual([]); // no redundant re-store on every status poll
    } finally {
      await editor.disconnect();
      await server.destroy();
    }
  });

  it('flushes nothing when the project has no loaded document', async () => {
    const { server, stored } = serverWithSlowWriteback();
    try {
      expect(await flushProjectWritebacks(server.hocuspocus, { projectId: PROJECT_ID })).toBe(0);
      expect(stored).toEqual([]);
    } finally {
      await server.destroy();
    }
  });
});
