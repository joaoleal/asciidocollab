// Tests for apps/web/src/lib/collab/awareness-user.ts
import { buildAwarenessUser, cleanPeerColors, peerAvatarKey, readPeerUser } from '@/lib/collab/awareness-user';
import { colorForUser } from '@/lib/collab/color-for-user';
import { PRESENCE_COLOR_PALETTE } from '@/lib/editor-config';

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

describe('peerAvatarKey', () => {
  test('keeps a string key, including one for an unknown style', () => {
    expect(peerAvatarKey('bottts:3')).toBe('bottts:3');
    expect(peerAvatarKey('no-such-style')).toBe('no-such-style');
  });

  test('reads anything a peer published that is not a string as the default style', () => {
    for (const value of [undefined, null, 1, true, {}, ['cats'], { indexOf: 'x' }]) {
      expect(peerAvatarKey(value)).toBeNull();
    }
  });
});

describe('readPeerUser', () => {
  test('keeps a well-formed peer identity as published', () => {
    const user = { userId: 'u-1', name: 'Alice', color: '#111111', colorLight: '#11111133', avatarKey: 'cats:2' };
    expect(readPeerUser(user)).toEqual(user);
  });

  test('ignores a peer whose user field or id is not usable', () => {
    for (const value of [undefined, null, 'u-1', 7, { name: 'Alice' }, { userId: 1, name: 'Alice' }, { userId: '', name: 'Alice' }]) {
      expect(readPeerUser(value)).toBeNull();
    }
  });

  test('names a peer that published no string name Anonymous, as its caret is labelled', () => {
    expect(readPeerUser({ userId: 'u-1', name: { first: 'A' } })?.name).toBe('Anonymous');
    expect(readPeerUser({ userId: 'u-1' })?.name).toBe('Anonymous');
    expect(readPeerUser({ userId: 'u-1', name: '  ' })?.name).toBe('Anonymous');
  });

  test('keeps a translucent tint but not a translucent caret colour, whose flag text could not be read', () => {
    const user = readPeerUser({ userId: 'u-1', name: 'Alice', color: '#ffff', colorLight: '#11223344' });
    expect(user?.color).toBe(colorForUser('u-1').color);
    expect(user?.colorLight).toBe('#11223344');
  });

  test("tints a peer from its own caret colour when it publishes no usable tint", () => {
    expect(readPeerUser({ userId: 'u-1', name: 'Alice', color: '#ff0000' })?.colorLight).toBe('#ff000033');
  });

  test('derives the colours and the default avatar when a peer publishes unusable ones', () => {
    const user = readPeerUser({ userId: 'u-1', name: 'Alice', color: 5, colorLight: ['red'], avatarKey: 1 });
    expect(user).toEqual({ userId: 'u-1', name: 'Alice', ...colorForUser('u-1'), avatarKey: null });
    for (const color of ['', 'red;background:url(x)', '#12', 'var(--x)']) {
      expect(readPeerUser({ userId: 'u-1', name: 'Alice', color, colorLight: color })).toMatchObject(colorForUser('u-1'));
    }
  });
});

describe('cleanPeerColors', () => {
  test('leaves a well-formed peer as it is, a missing tint included, so its heartbeats stay unchanged', () => {
    const user = { userId: 'u-x', color: '#ff0000' };
    const states = new Map<number, Record<string, unknown>>([[2, { user }]]);
    cleanPeerColors(states, 1);
    expect(states.get(2)?.user).toBe(user);
  });

  test('gives a short caret colour without a tint a full one, since the stock plugin would append 33 to it', () => {
    const states = new Map<number, Record<string, unknown>>([[2, { user: { userId: 'u-x', color: '#abc' } }]]);
    cleanPeerColors(states, 1);
    expect(states.get(2)?.user).toMatchObject({ color: '#abc', colorLight: '#aabbcc33' });
  });

  test('replaces a tint that is not a hex colour with one from the caret colour', () => {
    const states = new Map<number, Record<string, unknown>>([[2, { user: { userId: 'u-x', color: '#ff0000', colorLight: 'red;inset:0' } }]]);
    cleanPeerColors(states, 1);
    expect(states.get(2)?.user).toMatchObject({ color: '#ff0000', colorLight: '#ff000033' });
  });

  test('gives a peer without an id the stock caret colour, as its caret would have', () => {
    const states = new Map<number, Record<string, unknown>>([[2, { user: { name: 'x', color: 'red; inset: 0' } }]]);
    cleanPeerColors(states, 1);
    // The tint stays absent: the stock plugin derives it from the colour, `#30bced33`.
    expect(states.get(2)?.user).toEqual({ name: 'x', color: '#30bced', colorLight: undefined });
  });
});
