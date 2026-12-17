'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SnapshotFile } from '@/lib/pdf/build-project-snapshot';
import { useProjectFileChanges } from '@/hooks/use-project-file-changes';
import { fetchProjectAsset } from '@/lib/pdf/fetch-project-asset';
import type { ImageRevisionOf } from '@/lib/preview/image-revisions';

/**
 * A per-project cache of fetched binary asset bytes for the PDF pipeline, plus the two ways the layout
 * feeds them into a render snapshot:
 *  - the LIVE PREVIEW schedules fetches with {@link ProjectAssetCache.ensureAssets} (fire-and-forget)
 *    and reads whatever is cached so far with {@link ProjectAssetCache.getAssets}; each newly-arrived
 *    asset bumps {@link ProjectAssetCache.assetVersion} so the caller rebuilds the snapshot and the
 *    image appears on the next render — the editor thread is never blocked;
 *  - the ONE-CLICK EXPORT awaits {@link ProjectAssetCache.loadAssets} so every referenced asset is
 *    fetched before the (final, downloaded) PDF is rendered.
 *
 * Fetches are deduplicated by path: an in-flight or already-cached asset is never re-fetched, so a
 * given image is fetched once regardless of how many renders reference it, until the project's files
 * change. Then every asset that may be affected is unsettled again, and {@link ProjectAssetCache.assetVersion}
 * bumps so that each render asks for what it references. Until the new answer arrives the old bytes stay
 * readable, so a preview does not lose a font or a picture that turns out not to have changed.
 */
export interface ProjectAssetCache {
  /**
   * The binary asset records fetched so far, as snapshot files. A fresh array each call; the underlying
   * bytes are shared. Read synchronously while building a render snapshot.
   *
   * @returns The cached binary snapshot files.
   */
  getAssets: () => SnapshotFile[];
  /**
   * The bytes held for one path, or undefined when it has not arrived (or came back empty).
   *
   * The snapshot builder wants every asset at once; the Print preview's font loader wants one named
   * face and would otherwise have to scan the whole list to find it. Same cache, same fetch, same
   * validated path — only a narrower way to read it.
   *
   * @param path - The project-relative asset path.
   * @returns The asset's bytes, if held.
   */
  getAssetBytes: (path: string) => Uint8Array | undefined;
  /**
   * Schedule background fetches for any of `paths` not already cached or in flight. Fire-and-forget:
   * each asset that arrives bumps {@link assetVersion}. Safe to call on every render — it dedupes.
   *
   * @param paths - Project-relative asset paths the current render references.
   */
  ensureAssets: (paths: readonly string[]) => void;
  /**
   * Fetch every path in `paths` (reusing the cache and any in-flight request) and resolve with the
   * snapshot files for those that were fetched successfully; unavailable assets are simply omitted.
   *
   * @param paths - Project-relative asset paths to fetch before rendering.
   * @returns The successfully fetched binary snapshot files.
   */
  loadAssets: (paths: readonly string[]) => Promise<SnapshotFile[]>;
  /**
   * Whether every one of `paths` has been ANSWERED — its bytes are held, or its fetch has already come
   * back empty. False while any of them is still on its way.
   *
   * What this is for is deciding whether a render is worth starting yet. A page-formatted render costs
   * seconds, and one started before a picture arrives does not merely look unfinished: the engine
   * reports every absent image as "image to embed not found or not readable", so the author is shown a
   * warning about a file that is present and on its way. Then the bytes land and the whole render is
   * done again. Waiting costs a fetch; not waiting costs a wasted render and a false alarm.
   *
   * A fetch that came back empty counts as answered, deliberately. The image really is unavailable, the
   * warning about it is a true one, and holding the preview for a retry that has already failed would
   * stop it rendering at all.
   *
   * @param paths - The project-relative asset paths this render references.
   * @returns Whether all of them have been resolved one way or the other.
   */
  assetsSettled: (paths: readonly string[]) => boolean;
  /**
   * Increments whenever a fetch settles — bytes landing, or a fetch coming back empty — so a snapshot
   * memo rebuilds and the render that was waiting on it is scheduled. It also increments when a change
   * to the project's files unsettles an asset, so a holder of one asks for it again.
   *
   * A failure has to count. It is the moment an asset stops being "on its way", and a caller holding a
   * render until {@link assetsSettled} would otherwise wait on it for the rest of the session.
   */
  assetVersion: number;
  /** Which revision of an image the HTML preview, which loads its images itself, has to show. */
  imageRevisionOf: ImageRevisionOf;
  /** Increments whenever {@link imageRevisionOf} may answer differently. */
  imageRevision: number;
}

/** Wrap cached bytes as a binary snapshot file keyed by its project-relative path. */
function toBinaryFile(path: string, bytes: Uint8Array): SnapshotFile {
  return { path, kind: 'binary', bytes };
}

/** Everything known about one project's assets. A project switch replaces it whole. */
interface AssetStore {
  /** Bytes by project-relative path. */
  readonly bytes: Map<string, Uint8Array>;
  /** Paths whose bytes are still readable but may be out of date, so the next request fetches them. */
  readonly stale: Set<string>;
  /**
   * Paths whose fetch came back with nothing — deleted, never uploaded, or refused.
   *
   * Remembered rather than retried on sight, because a render is held until every asset it
   * references has been answered. Left unrecorded, an unavailable image is re-requested by each
   * capture, is in flight again the moment anyone asks whether it has settled, and the preview waits
   * on a fetch that has already failed as often as it is asked to.
   */
  readonly missing: Set<string>;
  /** The fetch under way for each path, so concurrent renders referencing one image share a request. */
  readonly inFlight: Map<string, Promise<Uint8Array | null>>;
}

function createAssetStore(): AssetStore {
  return { bytes: new Map(), stale: new Set(), missing: new Set(), inFlight: new Map() };
}

/** Whether two files have the same content. */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Records a fetch's answer. Unchanged bytes keep their array, which is what their users compare. */
function settle(store: AssetStore, path: string, bytes: Uint8Array | null): void {
  store.inFlight.delete(path);
  store.stale.delete(path);
  if (bytes === null) {
    store.bytes.delete(path);
    store.missing.add(path);
    return;
  }
  const held = store.bytes.get(path);
  if (held === undefined || !sameBytes(held, bytes)) store.bytes.set(path, bytes);
}

/**
 * Forgets that a path was answered. A fetch under way is abandoned too: it may have read the file
 * before the change.
 *
 * @returns Whether there was anything to forget.
 */
function unsettle(store: AssetStore, path: string): boolean {
  const abandoned = store.inFlight.delete(path);
  const retried = store.missing.delete(path);
  if (!store.bytes.has(path)) return abandoned || retried;
  store.stale.add(path);
  return true;
}

/**
 * Fetches one asset into the store, deduped: current bytes and a known absence are answered at once,
 * and a request under way is shared.
 *
 * @param onSettled - Told when a fetch has been answered.
 */
function fetchInto(
  store: AssetStore,
  projectId: string,
  path: string,
  onSettled: () => void,
): Promise<Uint8Array | null> {
  const held = store.bytes.get(path);
  if (held !== undefined && !store.stale.has(path)) return Promise.resolve(held);
  // Already asked for, and there was nothing there. Asking again on every render would keep the
  // asset perpetually in flight and the preview perpetually waiting on it.
  if (store.missing.has(path)) return Promise.resolve(null);
  const pending = store.inFlight.get(path);
  if (pending !== undefined) return pending;
  const request: Promise<Uint8Array | null> = fetchProjectAsset(projectId, path).then((bytes) => {
    // The file changed while it was being fetched, so this answer may be the old file's.
    if (store.inFlight.get(path) !== request) return fetchInto(store, projectId, path, onSettled);
    settle(store, path, bytes);
    onSettled();
    return store.bytes.get(path) ?? null;
  });
  store.inFlight.set(path, request);
  return request;
}

/**
 * Maintain the fetched-asset cache for a project's renders.
 *
 * @param projectId - The project whose assets are cached; the cache resets when it changes.
 * @returns The {@link ProjectAssetCache} accessors.
 */
export function useProjectAssetCache(projectId: string): ProjectAssetCache {
  // Held in a ref so reading it while building a snapshot never depends on a re-render.
  const store = useRef<AssetStore>(createAssetStore());
  const [assetVersion, setAssetVersion] = useState(0);

  // When each image last changed, for the HTML preview. `all` covers every path.
  const revisions = useRef<{ all?: number; byPath: Map<string, number> }>({ byPath: new Map() });
  const [imageRevision, setImageRevision] = useState(0);

  // A project switch invalidates every cached asset (paths are project-relative). A fetch that is
  // still under way lands in the store it was started for, which nothing reads any more.
  useEffect(() => {
    store.current = createAssetStore();
    revisions.current = { byPath: new Map() };
    setAssetVersion((version) => version + 1);
  }, [projectId]);

  useProjectFileChanges(projectId, {
    onFileChanged: (path) => {
      revisions.current.byPath.set(path, Date.now());
      setImageRevision((revision) => revision + 1);
      if (unsettle(store.current, path)) setAssetVersion((version) => version + 1);
    },
    onAllFilesChanged: () => {
      revisions.current = { all: Date.now(), byPath: new Map() };
      setImageRevision((revision) => revision + 1);
      const { bytes, missing, inFlight } = store.current;
      const known = new Set([...bytes.keys(), ...missing, ...inFlight.keys()]);
      for (const path of known) unsettle(store.current, path);
      if (known.size > 0) setAssetVersion((version) => version + 1);
    },
  });

  const imageRevisionOf = useCallback(
    (path: string): number | undefined => revisions.current.byPath.get(path) ?? revisions.current.all,
    [],
  );

  const fetchOne = useCallback(
    (path: string): Promise<Uint8Array | null> => {
      const target = store.current;
      return fetchInto(target, projectId, path, () => {
        // Only signal a rebuild when this fetch's store is still the active one.
        //
        // An empty answer signals too. It is the moment this asset stops being one the render is
        // waiting for, and a render held until everything has settled would otherwise never be
        // scheduled at all.
        if (store.current === target) setAssetVersion((version) => version + 1);
      });
    },
    [projectId],
  );

  const getAssets = useCallback(
    (): SnapshotFile[] => [...store.current.bytes.entries()].map(([path, bytes]) => toBinaryFile(path, bytes)),
    [],
  );

  const getAssetBytes = useCallback((path: string): Uint8Array | undefined => store.current.bytes.get(path), []);

  const ensureAssets = useCallback(
    (paths: readonly string[]): void => {
      for (const path of paths) void fetchOne(path);
    },
    [fetchOne],
  );

  const loadAssets = useCallback(
    async (paths: readonly string[]): Promise<SnapshotFile[]> => {
      const loaded = await Promise.all(paths.map(async (path) => ({ path, bytes: await fetchOne(path) })));
      return loaded.flatMap(({ path, bytes }) => (bytes === null ? [] : [toBinaryFile(path, bytes)]));
    },
    [fetchOne],
  );

  const assetsSettled = useCallback((paths: readonly string[]): boolean => {
    const { bytes, stale, missing } = store.current;
    return paths.every((path) => missing.has(path) || (bytes.has(path) && !stale.has(path)));
  }, []);

  return {
    getAssets,
    getAssetBytes,
    ensureAssets,
    loadAssets,
    assetsSettled,
    assetVersion,
    imageRevisionOf,
    imageRevision,
  };
}
