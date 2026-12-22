import { act, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { Avatar } from '@/components/avatar';

const avatarConstructor = jest.fn();

jest.mock('@dicebear/core', () => ({
  Style: class {
    constructor(readonly definition: unknown) {}
  },
  Avatar: jest.fn().mockImplementation((style: { definition: unknown }, options: unknown) => {
    avatarConstructor(style.definition, options);
    return { toString: () => '<svg data-testid="dicebear-svg"><g id="head-x"></g><use href="#head-x"></use></svg>' };
  }),
}));

let releaseSlowStyle: (definition: string) => void = () => {};
const slowStyle = new Promise<string>((resolve) => {
  releaseSlowStyle = resolve;
});
const brokenLoad = jest.fn(() => Promise.reject(new Error('chunk failed')));

jest.mock('@/lib/avatars', () => ({
  DICEBEAR_STYLES: {
    'initials': { bundled: 'initialsStyle', load: () => Promise.resolve('initialsStyle') },
    'slow': { load: () => slowStyle },
    'broken': { load: () => brokenLoad() },
    'initial-face': {
      load: () => Promise.resolve('initialFaceStyle'),
      variants: [
        { id: '1', options: { eyesVariant: 'variant01', backgroundColor: ['#111111'] } },
        { id: '2', options: { eyesVariant: 'variant02', backgroundColor: ['#222222'] } },
      ],
    },
    'bottts': {
      load: () => Promise.resolve('bottsStyle'),
      variants: [
        { id: '1', options: { seed: '1' } },
        { id: '2', options: { seed: '2' } },
      ],
    },
  },
  DEFAULT_AVATAR_STYLE: 'initials',
}));

/** Lets every pending style load settle and the avatars waiting on it re-render. */
async function flushStyleLoads(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('Avatar', () => {
  beforeEach(() => {
    avatarConstructor.mockClear();
  });

  test('renders SVG for a known style key', async () => {
    render(<Avatar avatarKey="bottts" displayName="Alice" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: 'Alice' }));
    expect(screen.getByTestId('dicebear-svg')).toBeInTheDocument();
  });

  test('falls back to DEFAULT_AVATAR_STYLE for null key', async () => {
    render(<Avatar avatarKey={null} displayName="Bob" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Bob' }));
  });

  test('falls back to DEFAULT_AVATAR_STYLE for unknown key', async () => {
    render(<Avatar avatarKey="nonexistent-style" displayName="Carol" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Carol' }));
  });

  test('different display names produce different seed', async () => {
    render(<Avatar avatarKey="initial-face" displayName="Alice" />);
    await flushStyleLoads();
    render(<Avatar avatarKey="initial-face" displayName="David" />);
    await flushStyleLoads();
    const calls = avatarConstructor.mock.calls;
    expect(calls[0][1].seed).toBe('Alice');
    expect(calls[1][1].seed).toBe('David');
  });

  test('a seed-varied style uses the variant as the seed', async () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: '2' }));
  });

  test('an initial-face variant keeps the name seed (initials persist) but swaps eyes and background', async () => {
    render(<Avatar avatarKey="initial-face:2" displayName="Jane Doe" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenCalledWith(
      'initialFaceStyle',
      expect.objectContaining({ seed: 'Jane Doe', eyesVariant: 'variant02', backgroundColor: ['#222222'] }),
    );
  });

  test('ignores a variant when the style has no variants list', async () => {
    render(<Avatar avatarKey="initials:1" displayName="Eve" />);
    await flushStyleLoads();
    // 'initials' has no variants → no variant options merged, seed stays the name.
    expect(avatarConstructor).toHaveBeenCalledWith('initialsStyle', expect.objectContaining({ seed: 'Eve' }));
  });

  test('ignores a variant id that does not exist in the style', async () => {
    render(<Avatar avatarKey="bottts:99" displayName="Frank" />);
    await flushStyleLoads();
    // Variant 99 is not found → falls back to the base options (seed = name).
    expect(avatarConstructor).toHaveBeenCalledWith('bottsStyle', expect.objectContaining({ seed: 'Frank' }));
  });

  test('namespaces svg ids so same-seed avatars on a page do not collide', async () => {
    const { container: a } = render(<Avatar avatarKey="initial-face:1" displayName="Jane" />);
    await flushStyleLoads();
    const { container: b } = render(<Avatar avatarKey="initial-face:2" displayName="Jane" />);
    await flushStyleLoads();
    const idA = a.querySelector('g[id]')!.getAttribute('id');
    const idB = b.querySelector('g[id]')!.getAttribute('id');
    // Different avatarKeys must yield different ids, even though the seed (name) is identical.
    expect(idA).not.toBe(idB);
    // Each svg's internal reference still points at its own (namespaced) id.
    expect(a.querySelector('use')!.getAttribute('href')).toBe(`#${idA}`);
    expect(b.querySelector('use')!.getAttribute('href')).toBe(`#${idB}`);
  });

  test('the identical avatar rendered twice in one tree still gets distinct ids', async () => {
    // The same user appears in the file tree, outline, and presence bar at once. Without a per-instance
    // id these share element ids, so the browser resolves every url(#id)/href to the first match and the
    // later copies render with the wrong mask/fill (e.g. hollow sunglasses lenses).
    const { container } = render(
      <div>
        <Avatar avatarKey="bottts:2" displayName="Jane" />
        <Avatar avatarKey="bottts:2" displayName="Jane" />
      </div>,
    );
    await flushStyleLoads();
    const ids = [...container.querySelectorAll('g[id]')].map((node) => node.getAttribute('id'));
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    // Each copy's internal reference resolves to its own namespaced id, not its sibling's.
    const uses = [...container.querySelectorAll('use')].map((node) => node.getAttribute('href'));
    expect(uses[0]).toBe(`#${ids[0]}`);
    expect(uses[1]).toBe(`#${ids[1]}`);
  });

  test('by default stays still until the pointer is over it', async () => {
    // Most avatars stay on screen beside the document (presence bar, file tree, review rail), so none
    // of them moves unless asked to.
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));

    fireEvent.mouseEnter(screen.getByTestId('dicebear-svg').parentElement!);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('an always avatar animates without a pointer', async () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="always" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('a still avatar never animates', async () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });

  test('a hover avatar animates only while the pointer is over it', async () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);
    await flushStyleLoads();
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));

    const avatar = screen.getByTestId('dicebear-svg').parentElement!;
    fireEvent.mouseEnter(avatar);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));

    fireEvent.mouseLeave(avatar);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });

  test('shows a muted placeholder until the style arrives, then the avatar', async () => {
    const { container } = render(<Avatar avatarKey="slow:1" displayName="Alice" size={24} />);
    const placeholder = container.firstElementChild!;

    expect(placeholder).toHaveAttribute('data-state', 'loading');
    expect(placeholder).toHaveStyle({ width: '24px', height: '24px' });
    expect(screen.queryByTestId('dicebear-svg')).toBeNull();

    releaseSlowStyle('slowStyle');
    await flushStyleLoads();

    expect(screen.getByTestId('dicebear-svg')).toBeInTheDocument();
    expect(container.firstElementChild).not.toHaveAttribute('data-state');
    expect(avatarConstructor).toHaveBeenLastCalledWith('slowStyle', expect.objectContaining({ seed: 'Alice' }));
  });

  test('keeps the placeholder when the style cannot load, and the next avatar tries again', async () => {
    const { container } = render(<Avatar avatarKey="broken" displayName="Alice" />);
    await flushStyleLoads();

    expect(container.firstElementChild).toHaveAttribute('data-state', 'loading');
    expect(brokenLoad).toHaveBeenCalledTimes(1);

    render(<Avatar avatarKey="broken" displayName="Bob" />);
    await flushStyleLoads();
    expect(brokenLoad).toHaveBeenCalledTimes(2);
  });

  test('the server draws the bundled default style, and hydration keeps it', async () => {
    const host = document.createElement('div');
    host.innerHTML = renderToString(<Avatar avatarKey={null} displayName="Alice" />);
    document.body.append(host);
    const onRecoverableError = jest.fn();

    expect(host.querySelector('[data-testid="dicebear-svg"]')).not.toBeNull();
    expect(host.firstElementChild).not.toHaveAttribute('data-state');

    await act(async () => {
      hydrateRoot(host, <Avatar avatarKey={null} displayName="Alice" />, { onRecoverableError });
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    host.remove();
  });

  test('the server sends the placeholder even for a loaded style, so hydration matches', async () => {
    render(<Avatar avatarKey="bottts:1" displayName="Alice" />);
    await flushStyleLoads();
    const host = document.createElement('div');
    host.innerHTML = renderToString(<Avatar avatarKey="bottts:1" displayName="Alice" />);
    document.body.append(host);
    const onRecoverableError = jest.fn();

    expect(host.firstElementChild).toHaveAttribute('data-state', 'loading');

    await act(async () => {
      hydrateRoot(host, <Avatar avatarKey="bottts:1" displayName="Alice" />, { onRecoverableError });
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="dicebear-svg"]')).not.toBeNull();
    host.remove();
  });
});
