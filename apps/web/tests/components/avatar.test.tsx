import { fireEvent, render, screen } from '@testing-library/react';
import { Avatar } from '@/components/avatar';

const avatarConstructor = jest.fn();

jest.mock('@dicebear/core', () => ({
  Style: class {
    constructor(readonly definition: unknown) {}

    // Initials has nothing to animate, as in the real catalogue; every other stub style blinks.
    hasAnimations(): boolean {
      return this.definition !== 'initialsStyle';
    }
  },
  Avatar: jest.fn().mockImplementation((style: { definition: unknown }, options: unknown) => {
    avatarConstructor(style.definition, options);
    return { toString: () => '<svg data-testid="dicebear-svg"><g id="head-x"></g><use href="#head-x"></use></svg>' };
  }),
}));

jest.mock('@/lib/avatars', () => ({
  DICEBEAR_STYLES: {
    'initials': { style: 'initialsStyle' },
    'initial-face': {
      style: 'initialFaceStyle',
      variants: [
        { id: '1', options: { eyesVariant: 'variant01', backgroundColor: ['#111111'] } },
        { id: '2', options: { eyesVariant: 'variant02', backgroundColor: ['#222222'] } },
      ],
    },
    'bottts': {
      style: 'bottsStyle',
      variants: [
        { id: '1', options: { seed: '1' } },
        { id: '2', options: { seed: '2' } },
      ],
    },
  },
  DEFAULT_AVATAR_STYLE: 'initials',
}));

describe('Avatar', () => {
  beforeEach(() => {
    avatarConstructor.mockClear();
  });

  test('renders SVG for a known style key', () => {
    render(<Avatar avatarKey="bottts" displayName="Alice" />);
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: 'Alice' }));
    expect(screen.getByTestId('dicebear-svg')).toBeInTheDocument();
  });

  test('falls back to DEFAULT_AVATAR_STYLE for null key', () => {
    render(<Avatar avatarKey={null} displayName="Bob" />);
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Bob' }));
  });

  test('falls back to DEFAULT_AVATAR_STYLE for unknown key', () => {
    render(<Avatar avatarKey="nonexistent-style" displayName="Carol" />);
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Carol' }));
  });

  test('different display names produce different seed', () => {
    render(<Avatar avatarKey="initial-face" displayName="Alice" />);
    render(<Avatar avatarKey="initial-face" displayName="David" />);
    const calls = avatarConstructor.mock.calls;
    expect(calls[0][1].seed).toBe('Alice');
    expect(calls[1][1].seed).toBe('David');
  });

  test('a seed-varied style uses the variant as the seed', () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: '2' }));
  });

  test('an initial-face variant keeps the name seed (initials persist) but swaps eyes and background', () => {
    render(<Avatar avatarKey="initial-face:2" displayName="Jane Doe" />);
    expect(avatarConstructor).toHaveBeenCalledWith(
      'initialFaceStyle',
      expect.objectContaining({ seed: 'Jane Doe', eyesVariant: 'variant02', backgroundColor: ['#222222'] }),
    );
  });

  test('ignores a variant when the style has no variants list', () => {
    render(<Avatar avatarKey="initials:1" displayName="Eve" />);
    // 'initials' has no variants → no variant options merged, seed stays the name.
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Eve' }));
  });

  test('ignores a variant id that does not exist in the style', () => {
    render(<Avatar avatarKey="bottts:99" displayName="Frank" />);
    // Variant 99 is not found → falls back to the base options (seed = name).
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: 'Frank' }));
  });

  test('namespaces svg ids so same-seed avatars on a page do not collide', () => {
    const { container: a } = render(<Avatar avatarKey="initial-face:1" displayName="Jane" />);
    const { container: b } = render(<Avatar avatarKey="initial-face:2" displayName="Jane" />);
    const idA = a.querySelector('g[id]')!.getAttribute('id');
    const idB = b.querySelector('g[id]')!.getAttribute('id');
    // Different avatarKeys must yield different ids, even though the seed (name) is identical.
    expect(idA).not.toBe(idB);
    // Each svg's internal reference still points at its own (namespaced) id.
    expect(a.querySelector('use')!.getAttribute('href')).toBe(`#${idA}`);
    expect(b.querySelector('use')!.getAttribute('href')).toBe(`#${idB}`);
  });

  test('the identical avatar rendered twice in one tree still gets distinct ids', () => {
    // The same user appears in the file tree, outline, and presence bar at once. Without a per-instance
    // id these share element ids, so the browser resolves every url(#id)/href to the first match and the
    // later copies render with the wrong mask/fill (e.g. hollow sunglasses lenses).
    const { container } = render(
      <div>
        <Avatar avatarKey="bottts:2" displayName="Jane" />
        <Avatar avatarKey="bottts:2" displayName="Jane" />
      </div>,
    );
    const ids = [...container.querySelectorAll('g[id]')].map((node) => node.getAttribute('id'));
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    // Each copy's internal reference resolves to its own namespaced id, not its sibling's.
    const uses = [...container.querySelectorAll('use')].map((node) => node.getAttribute('href'));
    expect(uses[0]).toBe(`#${ids[0]}`);
    expect(uses[1]).toBe(`#${ids[1]}`);
  });

  test('by default stays still until the pointer is over it', () => {
    // Most avatars stay on screen beside the document (presence bar, file tree, review rail), so none
    // of them moves unless asked to.
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));

    fireEvent.pointerEnter(screen.getByTestId('dicebear-svg').parentElement!);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('an always avatar animates without a pointer', () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="always" />);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('a still avatar never animates', () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });

  test('a hover avatar animates only while the pointer is over it', () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));

    const avatar = screen.getByTestId('dicebear-svg').parentElement!;
    fireEvent.pointerEnter(avatar);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));

    fireEvent.pointerLeave(avatar);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });

  test('a touch does not start the hover animation', () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    const avatar = screen.getByTestId('dicebear-svg').parentElement!;

    // jsdom has no `PointerEvent`; React builds `onPointerEnter` from the native `pointerover`.
    for (const type of ['pointerover', 'pointerenter']) {
      const event = new MouseEvent(type, { bubbles: type === 'pointerover' });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      fireEvent(avatar, event);
    }

    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });

  test('a style with nothing to animate is not redrawn on hover', () => {
    render(<Avatar avatarKey="initials" displayName="Alice" />);
    const draws = avatarConstructor.mock.calls.length;

    fireEvent.pointerEnter(screen.getByTestId('dicebear-svg').parentElement!);

    expect(avatarConstructor).toHaveBeenCalledTimes(draws);
  });

  test('an avatar switched to hover while already pointed at animates at once', () => {
    const { rerender } = render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    fireEvent.pointerEnter(screen.getByTestId('dicebear-svg').parentElement!);

    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);

    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('a hover avatar whose motion changes while pointed at does not stay animated after the pointer leaves', () => {
    const { rerender } = render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);
    const avatar = screen.getByTestId('dicebear-svg').parentElement!;

    fireEvent.pointerEnter(avatar);
    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    fireEvent.pointerLeave(avatar);
    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);

    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });
});
