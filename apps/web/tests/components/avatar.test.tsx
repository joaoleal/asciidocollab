import { act, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { Avatar } from '@/components/avatar';
import { renderAvatarInto } from '@/lib/avatar-svg';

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
    if (style.definition === 'badStyle') throw new Error('definition rejected');
    avatarConstructor(style.definition, options);
    return { toString: () => '<svg data-testid="dicebear-svg"><g id="head-x"></g><use href="#head-x"></use></svg>' };
  }),
}));

let releaseSlowStyle: (definition: string) => void = () => {};
const slowStyle = new Promise<string>((resolve) => {
  releaseSlowStyle = resolve;
});
const brokenLoad = jest.fn(() => Promise.reject(new Error('chunk failed')));
const goneLoad = jest.fn<Promise<string>, []>(() => Promise.reject(new Error('chunk 404')));
const laggingLoad = jest.fn<Promise<string>, []>(() => Promise.reject(new Error('offline')));
const outageLoad = jest.fn<Promise<string>, []>(() => Promise.reject(new Error('502')));
const bouncingLoad = jest.fn<Promise<string>, []>(() => Promise.reject(new Error('chunk 404')));
const flakyLoad = jest
  .fn<Promise<string>, []>()
  .mockRejectedValueOnce(new Error('chunk failed'))
  .mockResolvedValue('flakyStyle');

jest.mock('@/lib/avatars', () => ({
  DICEBEAR_STYLES: {
    'initials': { bundled: 'initialsStyle', load: () => Promise.resolve('initialsStyle') },
    'slow': { load: () => slowStyle },
    'broken': { load: () => brokenLoad() },
    'flaky': { load: () => flakyLoad() },
    'gone': { load: () => goneLoad() },
    'outage': { load: () => outageLoad() },
    'bouncing': { load: () => bouncingLoad() },
    'lagging': { load: () => laggingLoad() },
    'bad': { load: () => Promise.resolve('badStyle') },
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

/**
 * Sends the pointer events a finger tap starts with. jsdom has no `PointerEvent`, so `pointerType` is set
 * on the native events React reads (it builds `onPointerEnter` from `pointerover`).
 */
function tapEnter(element: Element): void {
  for (const type of ['pointerover', 'pointerenter']) {
    const event = new MouseEvent(type, { bubbles: type === 'pointerover' });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    fireEvent(element, event);
  }
}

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

    fireEvent.pointerEnter(screen.getByTestId('dicebear-svg').parentElement!);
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
    fireEvent.pointerEnter(avatar);
    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));

    fireEvent.pointerLeave(avatar);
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

  test('keeps the placeholder when the style cannot load, and another avatar leaves the refetch to the retry', async () => {
    const { container } = render(<Avatar avatarKey="broken" displayName="Alice" />);
    await flushStyleLoads();

    expect(container.firstElementChild).toHaveAttribute('data-state', 'loading');
    expect(brokenLoad).toHaveBeenCalledTimes(1);

    // A retry is already queued, so mounting more avatars of the style sends no extra request.
    render(<Avatar avatarKey="broken" displayName="Bob" />);
    await flushStyleLoads();
    expect(brokenLoad).toHaveBeenCalledTimes(1);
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

  test('a touch does not start the hover animation', async () => {
    render(<Avatar avatarKey="bottts:2" displayName="Alice" />);
    await flushStyleLoads();
    avatarConstructor.mockClear();

    // A tap emulates pointerenter but never sends the matching leave, so the avatar would keep moving.
    tapEnter(screen.getByTestId('dicebear-svg').parentElement!);

    expect(avatarConstructor).not.toHaveBeenCalled();
  });

  test('a style with nothing to animate is not redrawn on hover', async () => {
    render(<Avatar avatarKey="initials" displayName="Alice" />);
    await flushStyleLoads();
    avatarConstructor.mockClear();

    const avatar = screen.getByTestId('dicebear-svg').parentElement!;
    fireEvent.pointerEnter(avatar);
    fireEvent.pointerLeave(avatar);

    expect(avatarConstructor).not.toHaveBeenCalled();
  });

  test('a definition DiceBear rejects keeps the placeholder, marked failed, instead of breaking the page', async () => {
    const { container } = render(<Avatar avatarKey="bad:1" displayName="Alice" />);
    await flushStyleLoads();

    expect(container.firstElementChild).toHaveAttribute('data-state', 'error');
    expect(container.firstElementChild).toHaveClass('bg-muted');
  });

  test('a style that failed to load retries by itself, and the waiting avatar then draws', async () => {
    jest.useFakeTimers();
    try {
      const { container } = render(<Avatar avatarKey="flaky:1" displayName="Alice" />);
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(container.firstElementChild).toHaveAttribute('data-state', 'loading');

      await act(() => jest.advanceTimersByTimeAsync(5000));

      expect(flakyLoad).toHaveBeenCalledTimes(2);
      expect(container.firstElementChild).not.toHaveAttribute('data-state');
      expect(avatarConstructor).toHaveBeenLastCalledWith('flakyStyle', expect.objectContaining({ seed: 'Alice' }));
    } finally {
      jest.useRealTimers();
    }
  });

  test('a style given up on is tried again when the browser comes back online', async () => {
    jest.useFakeTimers();
    const holder = document.createElement('span');
    let release: (() => void) | null = null;
    try {
      const { container } = render(<Avatar avatarKey="gone:1" displayName="Alice" />);
      release = renderAvatarInto(holder, 'gone:1', 'Alice', 'holder');
      await act(() => jest.advanceTimersByTimeAsync(5000 + 10_000 + 20_000 + 40_000 + 60_000));
      expect(goneLoad).toHaveBeenCalledTimes(6);
      expect(container.firstElementChild).toHaveAttribute('data-state', 'error');
      expect(holder.dataset.state).toBe('error');

      goneLoad.mockResolvedValue('goneStyle');
      await act(async () => {
        globalThis.dispatchEvent(new Event('online'));
        await jest.advanceTimersByTimeAsync(0);
      });

      expect(goneLoad).toHaveBeenCalledTimes(7);
      expect(container.firstElementChild).not.toHaveAttribute('data-state');
      expect(holder.dataset.state).toBeUndefined();
      expect(holder.innerHTML).toContain('dicebear-svg');
    } finally {
      release?.();
      jest.useRealTimers();
    }
  });

  test('a style given up on during a server outage is tried again after ten minutes, still online', async () => {
    jest.useFakeTimers();
    try {
      const { container } = render(<Avatar avatarKey="outage:1" displayName="Alice" />);
      await act(() => jest.advanceTimersByTimeAsync(5000 + 10_000 + 20_000 + 40_000 + 60_000));
      expect(outageLoad).toHaveBeenCalledTimes(6);
      expect(container.firstElementChild).toHaveAttribute('data-state', 'error');

      outageLoad.mockResolvedValue('outageStyle');
      await act(() => jest.advanceTimersByTimeAsync(10 * 60_000 - 1));
      expect(outageLoad).toHaveBeenCalledTimes(6);
      await act(() => jest.advanceTimersByTimeAsync(1));

      expect(outageLoad).toHaveBeenCalledTimes(7);
      expect(container.firstElementChild).not.toHaveAttribute('data-state');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a style given up on again after coming online stays given up for the full ten minutes', async () => {
    jest.useFakeTimers();
    const giveUpRun = 5000 + 10_000 + 20_000 + 40_000 + 60_000;
    try {
      render(<Avatar avatarKey="bouncing:1" displayName="Alice" />);
      await act(() => jest.advanceTimersByTimeAsync(giveUpRun));
      expect(bouncingLoad).toHaveBeenCalledTimes(6);

      // Online again three minutes later: a second run, given up on too.
      await act(() => jest.advanceTimersByTimeAsync(45_000));
      await act(async () => {
        globalThis.dispatchEvent(new Event('online'));
        await jest.advanceTimersByTimeAsync(giveUpRun);
      });
      expect(bouncingLoad).toHaveBeenCalledTimes(12);

      // Past the first give-up's ten minutes, the second's end only here.
      await act(() => jest.advanceTimersByTimeAsync(10 * 60_000 - 1));
      expect(bouncingLoad).toHaveBeenCalledTimes(12);
      await act(() => jest.advanceTimersByTimeAsync(1));
      expect(bouncingLoad).toHaveBeenCalledTimes(13);
    } finally {
      jest.useRealTimers();
    }
  });

  test('coming back online fetches a style at once, without waiting out its backoff', async () => {
    jest.useFakeTimers();
    try {
      const { container } = render(<Avatar avatarKey="lagging:1" displayName="Alice" />);
      // Four failures: the next retry is forty seconds away.
      await act(() => jest.advanceTimersByTimeAsync(5000 + 10_000 + 20_000));
      expect(laggingLoad).toHaveBeenCalledTimes(4);

      laggingLoad.mockResolvedValue('laggingStyle');
      await act(async () => {
        globalThis.dispatchEvent(new Event('online'));
        await jest.advanceTimersByTimeAsync(0);
      });

      expect(laggingLoad).toHaveBeenCalledTimes(5);
      expect(container.firstElementChild).not.toHaveAttribute('data-state');
    } finally {
      jest.useRealTimers();
    }
  });

  test('an avatar switched to hover while already pointed at animates at once', async () => {
    const { rerender } = render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    await flushStyleLoads();
    fireEvent.pointerEnter(screen.getByTestId('dicebear-svg').parentElement!);

    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);

    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: true }));
  });

  test('a hover avatar whose motion changes while pointed at does not stay animated after the pointer leaves', async () => {
    const { rerender } = render(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);
    await flushStyleLoads();
    const avatar = screen.getByTestId('dicebear-svg').parentElement!;

    fireEvent.pointerEnter(avatar);
    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="still" />);
    fireEvent.pointerLeave(avatar);
    rerender(<Avatar avatarKey="bottts:2" displayName="Alice" motion="hover" />);

    expect(avatarConstructor).toHaveBeenLastCalledWith('bottsStyle', expect.objectContaining({ animation: false }));
  });
});
