import { createCollabServer } from '../../src/server';

const ROOM = '770e8400-e29b-41d4-a716-446655440003/11111111-e29b-41d4-a716-446655440111';

describe('opening a room again right after it was closed', () => {
  it('keeps everybody in one document when the closed one is unloaded late', async () => {
    const server = await createCollabServer({ port: 0 }, [], { get: async () => null, set: async () => undefined });
    const { hocuspocus } = server;
    try {
      const first = await hocuspocus.openDirectConnection(ROOM);
      const closed = hocuspocus.documents.get(ROOM);
      await first.disconnect();
      const editor = await hocuspocus.openDirectConnection(ROOM);
      const opened = hocuspocus.documents.get(ROOM);
      if (!closed || !opened) throw new Error('the room was not loaded');
      expect(opened).not.toBe(closed);

      await hocuspocus.unloadDocument(closed);

      expect(hocuspocus.documents.get(ROOM)).toBe(opened);
      await editor.disconnect();
      expect(hocuspocus.documents.has(ROOM)).toBe(false);
    } finally {
      await server.destroy();
    }
  });
});
