// Tests for apps/web/src/lib/collab/awareness-user.ts
import { buildAwarenessUser } from '@/lib/collab/awareness-user';
import * as Y from 'yjs';
import { COLLAB_YTEXT_KEY, PRESENCE_COLOR_PALETTE } from '@/lib/editor-config';
import { parseAwarenessState, presenceRoomName } from '@asciidocollab/shared';

const DOCUMENT_ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE_ROOM = presenceRoomName('550e8400-e29b-41d4-a716-446655440001');

describe('buildAwarenessUser', () => {
  test('returns a complete awareness user with deterministic colours and the avatar key', () => {
    const result = buildAwarenessUser({ userId: 'u-1', name: 'Alice', avatarKey: 'bottts:3' });
    expect(result.userId).toBe('u-1');
    expect(result.name).toBe('Alice');
    expect(result.avatarKey).toBe('bottts:3');
    expect(PRESENCE_COLOR_PALETTE).toContainEqual({ color: result.color, colorLight: result.colorLight });
  });

  test('publishes a null avatar key when the identity has no configured avatar', () => {
    const result = buildAwarenessUser({ userId: 'u-2', name: 'Bob' });
    expect(result.userId).toBe('u-2');
    expect(result.name).toBe('Bob');
    expect(result.avatarKey).toBeNull();
    expect(PRESENCE_COLOR_PALETTE).toContainEqual({ color: result.color, colorLight: result.colorLight });
  });
});

// The collab server relays only states that match the shared schema, so what this client publishes must.
describe('the awareness state this client publishes', () => {
  // User ids whose derived colour covers every palette entry.
  const userIds = Array.from({ length: 500 }, (_unused, index) => `550e8400-e29b-41d4-a716-${String(index).padStart(12, '0')}`);
  const users = userIds.map((userId) => buildAwarenessUser({ userId, name: 'Ada', avatarKey: null }));

  test('covers every palette colour in the users below', () => {
    expect(new Set(users.map((user) => user.color))).toEqual(new Set(PRESENCE_COLOR_PALETTE.map((entry) => entry.color)));
  });

  test('is relayed in a content room, in every palette colour, with or without a cursor and an avatar', () => {
    for (const user of users) {
      expect(parseAwarenessState(DOCUMENT_ROOM, { user })).not.toBeNull();
      expect(parseAwarenessState(DOCUMENT_ROOM, { user: { ...user, avatarKey: 'cats:2' }, cursor: null })).not.toBeNull();
    }
    // A selection as y-codemirror publishes it, inside the text and at its end, as it goes over the wire.
    const text = new Y.Doc().getText(COLLAB_YTEXT_KEY);
    text.insert(0, 'hello world');
    const cursor = { anchor: Y.createRelativePositionFromTypeIndex(text, 3), head: Y.createRelativePositionFromTypeIndex(text, 11) };
    expect(parseAwarenessState(DOCUMENT_ROOM, structuredClone({ user: users[0], cursor }))).not.toBeNull();
  });

  test('is relayed for a name stored before the display-name rules, brought within them', () => {
    for (const name of ['\u202EadA', 'A\u200Bda', 'x'.repeat(150), '\u200B', '  ']) {
      const user = buildAwarenessUser({ userId: userIds[0], name });
      expect(parseAwarenessState(DOCUMENT_ROOM, { user })).not.toBeNull();
    }
    expect(buildAwarenessUser({ userId: userIds[0], name: '\u202EadA' }).name).toBe('adA');
  });

  test('is relayed in a presence room, with or without an open file and a cursor line', () => {
    const user = buildAwarenessUser({ userId: userIds[0], name: 'Ada' });
    expect(parseAwarenessState(PRESENCE_ROOM, { user, openFileNodeId: null })).not.toBeNull();
    expect(parseAwarenessState(PRESENCE_ROOM, { user, openFileNodeId: userIds[1], cursorLine: 1 })).not.toBeNull();
  });
});
