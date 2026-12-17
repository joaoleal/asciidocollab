import { renderHook, act } from '@testing-library/react';
import { useProjectAssetCache } from '@/hooks/use-project-asset-cache';

// Mock the network primitive so the hook's cache/dedup logic is exercised in isolation.
jest.mock('@/lib/pdf/fetch-project-asset', () => ({
  fetchProjectAsset: jest.fn(),
}));
jest.mock('@/hooks/use-file-tree-events', () => ({ useFileTreeEvents: jest.fn() }));
import { fetchProjectAsset } from '@/lib/pdf/fetch-project-asset';
import { useFileTreeEvents, type ProjectEventHandlers } from '@/hooks/use-file-tree-events';
const mockFetch = fetchProjectAsset as jest.Mock;

/** Resolve all pending microtasks so a scheduled fetch settles and its state update flushes. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** The handlers the hook listens to the project's events with. */
function events(): ProjectEventHandlers {
  return jest.mocked(useFileTreeEvents).mock.lastCall?.[1] ?? {};
}

function fileEvent(type: 'created' | 'renamed', path: string): void {
  events().onFileTreeEvent?.({ type, nodeType: 'file', path, name: 'x', fileNodeId: 'n1', parentId: null });
}

describe('useProjectAssetCache', () => {
  beforeEach(() => mockFetch.mockReset());

  it('fetches referenced assets, caches them, and bumps assetVersion when bytes arrive', async () => {
    const bytes = new Uint8Array([1, 2]);
    mockFetch.mockResolvedValue(bytes);
    const { result } = renderHook(() => useProjectAssetCache('p1'));

    expect(result.current.getAssets()).toEqual([]);
    const versionBefore = result.current.assetVersion;

    act(() => result.current.ensureAssets(['images/logo.png']));
    await flush();

    expect(mockFetch).toHaveBeenCalledWith('p1', 'images/logo.png');
    expect(result.current.getAssets()).toEqual([{ path: 'images/logo.png', kind: 'binary', bytes }]);
    expect(result.current.assetVersion).toBeGreaterThan(versionBefore);
  });

  it('fetches a given path only once across repeated and concurrent requests', async () => {
    mockFetch.mockResolvedValue(new Uint8Array([9]));
    const { result } = renderHook(() => useProjectAssetCache('p1'));

    act(() => {
      result.current.ensureAssets(['a.png', 'a.png']);
      result.current.ensureAssets(['a.png']);
    });
    await flush();
    act(() => result.current.ensureAssets(['a.png'])); // already cached
    await flush();

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('loadAssets awaits every path and omits the ones that could not be fetched', async () => {
    const ok = new Uint8Array([5]);
    mockFetch.mockImplementation(async (_projectId: string, path: string) => (path === 'ok.png' ? ok : null));
    const { result } = renderHook(() => useProjectAssetCache('p1'));

    let records: unknown;
    await act(async () => {
      records = await result.current.loadAssets(['ok.png', 'missing.png']);
    });

    expect(records).toEqual([{ path: 'ok.png', kind: 'binary', bytes: ok }]);
  });

  it('reports an asset as unsettled until its bytes arrive', async () => {
    let resolveFetch!: (bytes: Uint8Array) => void;
    mockFetch.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const { result } = renderHook(() => useProjectAssetCache('p1'));

    act(() => result.current.ensureAssets(['images/workflow.svg']));
    // A render started here would report the picture as one it could not find — a warning about a file
    // that is present and on its way — and every second of it would be spent again once it lands.
    expect(result.current.assetsSettled(['images/workflow.svg'])).toBe(false);

    await act(async () => {
      resolveFetch(new Uint8Array([1]));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.assetsSettled(['images/workflow.svg'])).toBe(true);
  });

  it('settles an asset that came back empty, and stops asking for it', async () => {
    mockFetch.mockResolvedValue(null);
    const { result } = renderHook(() => useProjectAssetCache('p1'));
    const versionBefore = result.current.assetVersion;

    act(() => result.current.ensureAssets(['gone.png']));
    await flush();

    // The image really is unavailable, so the warning about it is a true one and the render must go
    // ahead. Held for a retry that has already failed, the preview would never render at all.
    expect(result.current.assetsSettled(['gone.png'])).toBe(true);
    // And the settlement has to be announced, or nothing would bring the waiting render back.
    expect(result.current.assetVersion).toBeGreaterThan(versionBefore);

    // Asked for again, it is not re-fetched: it would be in flight once more the instant anyone asked
    // whether it had settled, and the preview would wait on it afresh at every render.
    act(() => result.current.ensureAssets(['gone.png']));
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.current.assetsSettled(['gone.png'])).toBe(true);
  });

  it('treats a document that references nothing as settled', () => {
    const { result } = renderHook(() => useProjectAssetCache('p1'));

    expect(result.current.assetsSettled([])).toBe(true);
  });

  it('asks again for an asset that was missing under a different project', async () => {
    mockFetch.mockResolvedValue(null);
    const { result, rerender } = renderHook(({ id }: { id: string }) => useProjectAssetCache(id), {
      initialProps: { id: 'p1' },
    });

    act(() => result.current.ensureAssets(['shared.png']));
    await flush();

    rerender({ id: 'p2' });
    await flush();

    // Paths are project-relative: this one names a different file now, and whether p1 had it says
    // nothing about whether p2 does.
    expect(result.current.assetsSettled(['shared.png'])).toBe(false);
  });

  it('drops the cache when the project changes', async () => {
    mockFetch.mockResolvedValue(new Uint8Array([1]));
    const { result, rerender } = renderHook(({ id }: { id: string }) => useProjectAssetCache(id), {
      initialProps: { id: 'p1' },
    });

    act(() => result.current.ensureAssets(['x.png']));
    await flush();
    expect(result.current.getAssets()).toHaveLength(1);

    rerender({ id: 'p2' });
    await flush();
    expect(result.current.getAssets()).toEqual([]);
  });

  it('a fetch in flight across a project switch never pollutes the new project cache', async () => {
    let resolveFetch!: (bytes: Uint8Array) => void;
    mockFetch.mockReturnValue(
      new Promise<Uint8Array>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const { result, rerender } = renderHook(({ id }: { id: string }) => useProjectAssetCache(id), {
      initialProps: { id: 'p1' },
    });

    // Start a fetch for p1's asset, then switch to p2 BEFORE it resolves.
    act(() => result.current.ensureAssets(['shared.png']));
    rerender({ id: 'p2' });
    const versionAfterSwitch = result.current.assetVersion;

    // p1's fetch resolves late: its bytes must land in p1's now-discarded cache, not p2's, and must not
    // trigger a rebuild for p2.
    await act(async () => {
      resolveFetch(new Uint8Array([7]));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.getAssets()).toEqual([]);
    expect(result.current.assetVersion).toBe(versionAfterSwitch);
  });

  describe('when the project’s files change', () => {
    const OLD = new Uint8Array([1]);
    const NEW = new Uint8Array([2]);

    /** A hook that has fetched `arch.png` and found `later.png` missing. */
    async function withAnsweredAssets() {
      mockFetch.mockImplementation(async (_projectId: string, path: string) => (path === 'arch.png' ? OLD : null));
      const { result } = renderHook(() => useProjectAssetCache('p1'));
      act(() => result.current.ensureAssets(['arch.png', 'later.png']));
      await flush();
      expect(result.current.assetsSettled(['arch.png', 'later.png'])).toBe(true);
      mockFetch.mockClear();
      return result;
    }

    it('exports the new image, and one that was missing before, after a branch switch', async () => {
      const result = await withAnsweredAssets();
      mockFetch.mockResolvedValue(NEW);

      act(() => events().onTreeChanged?.({ type: 'tree-changed' }));

      let exported: unknown;
      await act(async () => {
        exported = await result.current.loadAssets(['arch.png', 'later.png']);
      });
      expect(exported).toEqual([
        { path: 'arch.png', kind: 'binary', bytes: NEW },
        { path: 'later.png', kind: 'binary', bytes: NEW },
      ]);
    });

    it('holds a preview until the images are answered again, and reports a removed one as missing', async () => {
      const result = await withAnsweredAssets();
      const versionBefore = result.current.assetVersion;
      mockFetch.mockResolvedValue(null);

      act(() => events().onTreeChanged?.({ type: 'tree-changed' }));

      expect(result.current.assetVersion).toBeGreaterThan(versionBefore);
      expect(result.current.assetsSettled(['arch.png'])).toBe(false);
      act(() => result.current.ensureAssets(['arch.png']));
      await flush();
      expect(result.current.assetsSettled(['arch.png'])).toBe(true);
      expect(result.current.getAssetBytes('arch.png')).toBeUndefined();
    });

    it('keeps the bytes of an unchanged file as the same array, readable throughout', async () => {
      const result = await withAnsweredAssets();
      mockFetch.mockResolvedValue(new Uint8Array(OLD));

      act(() => events().onTreeChanged?.({ type: 'tree-changed' }));
      expect(result.current.getAssetBytes('arch.png')).toBe(OLD);
      act(() => result.current.ensureAssets(['arch.png']));
      await flush();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.current.getAssetBytes('arch.png')).toBe(OLD);
    });

    it('asks again only for the one file that was uploaded', async () => {
      const result = await withAnsweredAssets();

      act(() => fileEvent('created', '/later.png'));
      act(() => result.current.ensureAssets(['arch.png', 'later.png']));
      await flush();

      expect(mockFetch.mock.calls).toEqual([['p1', 'later.png']]);
    });

    it('disturbs nothing when a file nobody asked for is uploaded', async () => {
      const result = await withAnsweredAssets();
      const versionBefore = result.current.assetVersion;

      act(() => fileEvent('created', '/notes.adoc'));

      expect(result.current.assetVersion).toBe(versionBefore);
    });

    it('fetches again what was already on its way when the file changed', async () => {
      const { promise: oldAnswer, resolve: answerOld } = Promise.withResolvers<Uint8Array>();
      mockFetch.mockReturnValueOnce(oldAnswer);
      mockFetch.mockResolvedValue(NEW);
      const { result } = renderHook(() => useProjectAssetCache('p1'));
      let exported: unknown;
      const exporting = act(async () => {
        exported = await result.current.loadAssets(['arch.png']);
      });

      act(() => fileEvent('renamed', '/arch.png'));
      answerOld(OLD);
      await exporting;

      expect(exported).toEqual([{ path: 'arch.png', kind: 'binary', bytes: NEW }]);
      expect(result.current.getAssetBytes('arch.png')).toBe(NEW);
    });

    it('tells the HTML preview which images to load again', async () => {
      const result = await withAnsweredAssets();
      expect(result.current.imageRevisionOf('arch.png')).toBeUndefined();

      act(() => fileEvent('created', '/later.png'));
      expect(result.current.imageRevisionOf('later.png')).toEqual(expect.any(Number));
      expect(result.current.imageRevisionOf('arch.png')).toBeUndefined();

      const before = result.current.imageRevision;
      act(() => events().onTreeChanged?.({ type: 'tree-changed' }));
      expect(result.current.imageRevisionOf('arch.png')).toEqual(expect.any(Number));
      expect(result.current.imageRevision).toBeGreaterThan(before);
    });
  });
});
