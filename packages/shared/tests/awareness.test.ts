import { COLLAB_TEXT_NAME, awarenessIdTakenMessage, parseAwarenessState, takenAwarenessId } from '../src/awareness';
import { colorForUser, PRESENCE_COLOR_PALETTE } from '../src/presence-color';
import { presenceRoomName } from '../src/room-names';

const DOCUMENT_ROOM = '550e8400-e29b-41d4-a716-446655440001/550e8400-e29b-41d4-a716-446655440002';
const PRESENCE_ROOM = presenceRoomName('550e8400-e29b-41d4-a716-446655440001');

const ADA = '550e8400-e29b-41d4-a716-446655440003';
const user = { userId: ADA, name: 'Ada', ...colorForUser(ADA), avatarKey: 'cats:2' };
const othersColour = PRESENCE_COLOR_PALETTE.find((entry) => entry.color !== user.color) ?? user;

// Serialised exactly as y-codemirror's `Y.RelativePosition` goes over the wire.
const position = (item: { client: number; clock: number } | null) => ({ type: null, tname: COLLAB_TEXT_NAME, item, assoc: 0 });
const cursor = { anchor: position({ client: 1_234_567, clock: 4 }), head: position(null) };

describe('parseAwarenessState in a content room', () => {
  it('keeps the identity and the selection a client publishes', () => {
    const state = { user, cursor };
    expect(parseAwarenessState(DOCUMENT_ROOM, state)).toEqual(state);
  });

  it('keeps a cleared selection, a missing one, and the default avatar', () => {
    expect(parseAwarenessState(DOCUMENT_ROOM, { user, cursor: null })).toEqual({ user, cursor: null });
    const plain = { user: { ...user, avatarKey: null } };
    expect(parseAwarenessState(DOCUMENT_ROOM, plain)).toEqual(plain);
  });

  it('keeps the empty state a client starts from', () => {
    expect(parseAwarenessState(DOCUMENT_ROOM, {})).toEqual({});
  });

  it('refuses a selection without the identity of its publisher', () => {
    expect(parseAwarenessState(DOCUMENT_ROOM, { cursor })).toBeNull();
    expect(parseAwarenessState(DOCUMENT_ROOM, { cursor: null })).toBeNull();
  });

  it.each([
    ['CSS in a caret colour', { ...user, color: 'red; position: fixed; inset: 0' }],
    ['CSS in a selection tint', { ...user, colorLight: '#fff; background: url(x)' }],
    ["another user's colour", { ...user, color: othersColour.color, colorLight: othersColour.colorLight }],
    ['a tint that is not its own colour', { ...user, colorLight: `${othersColour.color}33` }],
    ['a name past 100 characters', { ...user, name: 'a'.repeat(101) }],
    ['an empty name', { ...user, name: '' }],
    ['a name that reorders text', { ...user, name: '\u202EadA' }],
    ['an empty user id', { ...user, userId: '' }],
    ['a user id past 64 characters', { ...user, userId: 'u'.repeat(65), ...colorForUser('u'.repeat(65)) }],
    ['a name of 101 characters that fits in 200 UTF-16 units', { ...user, name: '😺'.repeat(100) + 'a' }],
    ['an avatar key past 50 characters', { ...user, avatarKey: 'x'.repeat(51) }],
    ['a missing avatar key', { userId: user.userId, name: user.name, color: user.color, colorLight: user.colorLight }],
    ['an unknown field', { ...user, admin: true }],
    ['a numeric name', { ...user, name: 7 }],
  ])('refuses a user with %s', (_case, bad) => {
    expect(parseAwarenessState(DOCUMENT_ROOM, { user: bad })).toBeNull();
  });

  it('counts the name in characters, not UTF-16 units', () => {
    const name = '😺'.repeat(100);
    expect(parseAwarenessState(DOCUMENT_ROOM, { user: { ...user, name } })).toEqual({ user: { ...user, name } });
  });

  it.each([
    ['another root type', { ...position(null), tname: 'review' }],
    ['a nested type', { ...position(null), type: { client: 1, clock: 1 } }],
    ['no type at all', { ...position(null), tname: null }],
    ['a fractional clock', position({ client: 1, clock: 0.5 })],
    ['a negative client', position({ client: -1, clock: 0 })],
    ['an item with extra fields', { ...position(null), item: { client: 1, clock: 1, x: 1 } }],
    ['a missing assoc', { type: null, tname: COLLAB_TEXT_NAME, item: null }],
  ])('refuses a cursor naming %s', (_case, bad) => {
    expect(parseAwarenessState(DOCUMENT_ROOM, { user, cursor: { anchor: bad, head: position(null) } })).toBeNull();
  });

  it('refuses presence fields and unknown fields in a content room', () => {
    expect(parseAwarenessState(DOCUMENT_ROOM, { user, openFileNodeId: '550e8400-e29b-41d4-a716-446655440004' })).toBeNull();
    expect(parseAwarenessState(DOCUMENT_ROOM, { user, extra: 1 })).toBeNull();
  });

  it.each([null, 'state', 7, []])('refuses a state that is not an object: %p', (bad) => {
    expect(parseAwarenessState(DOCUMENT_ROOM, bad)).toBeNull();
  });
});

describe('parseAwarenessState in a presence room', () => {
  it('keeps the identity, the open file and the cursor line', () => {
    const state = { user, openFileNodeId: '550e8400-e29b-41d4-a716-446655440004', cursorLine: 12 };
    expect(parseAwarenessState(PRESENCE_ROOM, state)).toEqual(state);
  });

  it('keeps a state with no file open', () => {
    expect(parseAwarenessState(PRESENCE_ROOM, { user, openFileNodeId: null })).toEqual({ user, openFileNodeId: null });
  });

  it.each([
    ['a zero cursor line', { cursorLine: 0 }],
    ['a fractional cursor line', { cursorLine: 1.5 }],
    ['a cursor line as text', { cursorLine: '3' }],
    ['an empty open file', { openFileNodeId: '' }],
    ['an open file that is not a node id', { openFileNodeId: 'x'.repeat(1000) }],
    ['an editor selection', { cursor }],
  ])('refuses %s', (_case, fields) => {
    expect(parseAwarenessState(PRESENCE_ROOM, { user, ...fields })).toBeNull();
  });
});

describe('the message that an awareness id is taken', () => {
  it.each([0, 1, 4_294_967_295, Number.MAX_SAFE_INTEGER])('names the id %d, read back as it was sent', (clientId) => {
    expect(takenAwarenessId(awarenessIdTakenMessage(clientId))).toBe(clientId);
  });

  it.each([
    ['another message', 'something else'],
    ['no id', awarenessIdTakenMessage(1).replace(/\d+$/, '')],
    ['a negative id', awarenessIdTakenMessage(1).replace(/\d+$/, '-1')],
    ['a fraction', awarenessIdTakenMessage(1).replace(/\d+$/, '1.5')],
    ['an id past the safe integers', awarenessIdTakenMessage(1).replace(/\d+$/, '9007199254740993')],
    ['a value that is not text', 7],
  ])('reads %s as no id', (_case, message) => {
    expect(takenAwarenessId(message)).toBeNull();
  });
});
