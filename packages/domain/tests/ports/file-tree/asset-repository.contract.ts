/**
 * @file Behaviour every `AssetRepository` adapter must show when a reader records the digest it computed, and
 * when a writer replaces an asset only from the digest it read, run against the in-memory fake here and against the Prisma adapter in `packages/infrastructure`, through
 * a driver that speaks only strings, sizes and dates (each side builds its own domain objects).
 */

import type { StagedFile } from '../../../src/ports/storage/project-file-store';

/** An asset as the contract sees it. */
export interface AssetSnapshot {
  /** Its size in bytes. */
  readonly sizeBytes: bigint;
  /** The digest recorded for its bytes, or null. */
  readonly sha256: string | null;
}

/**
 * Drives one adapter on behalf of the contract.
 *
 * @template Read - What the adapter returned for a read, handed back unchanged to record a digest.
 */
export interface AssetRepositoryContractDriver<Read> {
  // Makes a file in the store an asset may belong to, and returns its id.
  file(): Promise<string>;
  // Calls `replace` with an asset of that size, written at that time, with no digest, as a writer that computed none.
  write(fileId: string, sizeBytes: bigint, writtenAt: Date): Promise<void>;
  // Calls `findById`.
  read(fileId: string): Promise<{ readonly read: Read; readonly snapshot: AssetSnapshot } | null>;
  // Calls `recordSha256` with what `read` returned.
  record(read: Read, sha256: string): Promise<boolean>;
  // Calls `delete`.
  remove(fileId: string): Promise<void>;
  // Calls `replaceIfSha256` with an asset of that size and digest, the digest the writer read, and its staging of the bytes.
  swap(fileId: string, sizeBytes: bigint, expectedSha256: string, sha256: string, stage: () => Promise<StagedFile>): Promise<boolean>;
}

/** The bytes a contract test's file holds, as a name, and what happened to them. */
interface Disk {
  bytes: string;
  readonly events: string[];
}

/**
 * Stages bytes for a contract test's file: placing them records it and keeps the bytes that were there
 * for an undo.
 *
 * @param disk - The file.
 * @param bytes - The new bytes, as a name.
 * @param before - Runs first, while staging: a wait, or a failure.
 * @returns The staging to hand to `swap`.
 */
function staging(disk: Disk, bytes: string, before: () => Promise<void> = async () => undefined): () => Promise<StagedFile> {
  return async () => {
    await before();
    disk.events.push(`staged ${bytes}`);
    return {
      place: async () => {
        const previous = disk.bytes;
        disk.bytes = bytes;
        disk.events.push(`placed ${bytes}`);
        return {
          keep: async () => {
            disk.events.push(`kept ${bytes}`);
          },
          undo: async () => {
            disk.bytes = previous;
            disk.events.push(`undid ${bytes}`);
          },
        };
      },
      discard: async () => {
        disk.events.push(`discarded ${bytes}`);
      },
    };
  };
}

const OLD_DIGEST = 'a'.repeat(64);
const NEW_DIGEST = 'b'.repeat(64);
const THIRD_DIGEST = 'c'.repeat(64);

/**
 * Waits a while, so that a write is still running when another starts.
 *
 * @param ms - How long.
 * @returns Resolves after it.
 */
async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeAssetRepositoryContract<Read>(makeDriver: () => Promise<AssetRepositoryContractDriver<Read>>): void {
  describe('AssetRepository contract: recording a reader’s digest', () => {
    let driver: AssetRepositoryContractDriver<Read>;

    /** Reads an asset that must be there. */
    async function found(fileId: string): Promise<{ readonly read: Read; readonly snapshot: AssetSnapshot }> {
      const asset = await driver.read(fileId);
      if (asset === null) throw new Error('expected an asset');
      return asset;
    }

    /** Reads what an asset that must be there holds now. */
    async function snapshotOf(fileId: string): Promise<AssetSnapshot> {
      const { snapshot } = await found(fileId);
      return snapshot;
    }

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('records the digest while the asset is still as the reader read it', async () => {
      const id = await driver.file();
      await driver.write(id, 9n, new Date('2026-12-01T10:00:00.000Z'));
      const { read } = await found(id);

      expect(await driver.record(read, OLD_DIGEST)).toBe(true);
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: OLD_DIGEST });
    });

    it('records nothing once a writer stored the asset again after the read', async () => {
      const id = await driver.file();
      await driver.write(id, 9n, new Date('2026-12-01T10:00:00.000Z'));
      const { read } = await found(id);
      await driver.write(id, 9n, new Date('2026-12-01T10:00:01.000Z'));

      expect(await driver.record(read, OLD_DIGEST)).toBe(false);
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: null });
    });

    it('records nothing once the asset has a digest', async () => {
      const id = await driver.file();
      await driver.write(id, 9n, new Date('2026-12-01T10:00:00.000Z'));
      const { read } = await found(id);
      expect(await driver.record(read, NEW_DIGEST)).toBe(true);

      expect(await driver.record(read, OLD_DIGEST)).toBe(false);
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: NEW_DIGEST });
    });

    it('records nothing for an asset that is gone', async () => {
      const id = await driver.file();
      await driver.write(id, 9n, new Date('2026-12-01T10:00:00.000Z'));
      const { read } = await found(id);
      await driver.remove(id);

      expect(await driver.record(read, OLD_DIGEST)).toBe(false);
      expect(await driver.read(id)).toBeNull();
    });

    it('never leaves a reader’s digest on bytes a writer stored at the same time', async () => {
      const id = await driver.file();
      for (let round = 0; round < 20; round += 1) {
        await driver.write(id, 9n, new Date(Date.UTC(2026, 11, 1, 10, 0, round)));
        const { read } = await found(id);
        // Started in either order, so each adapter meets the writer landing first as well as last.
        const rewrittenAt = new Date(Date.UTC(2026, 11, 1, 11, 0, round));
        if (round % 2 === 0) {
          const recorded = driver.record(read, OLD_DIGEST);
          await Promise.all([recorded, driver.write(id, 10n, rewrittenAt)]);
        } else {
          const rewritten = driver.write(id, 10n, rewrittenAt);
          await Promise.all([rewritten, driver.record(read, OLD_DIGEST)]);
        }

        expect(await snapshotOf(id)).toEqual({ sizeBytes: 10n, sha256: null });
      }
    });

    it('lets exactly one of two readers of the same state record its digest', async () => {
      const id = await driver.file();
      for (let round = 0; round < 20; round += 1) {
        await driver.write(id, 9n, new Date(Date.UTC(2026, 11, 1, 10, 0, round)));
        const { read } = await found(id);

        const outcomes = await Promise.all([driver.record(read, OLD_DIGEST), driver.record(read, NEW_DIGEST)]);

        expect(outcomes.filter(Boolean)).toHaveLength(1);
        expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: outcomes[0] ? OLD_DIGEST : NEW_DIGEST });
      }
    });
  });

  describe('AssetRepository contract: replacing an asset only from the digest its writer read', () => {
    let driver: AssetRepositoryContractDriver<Read>;

    /** Makes an asset whose recorded digest is the one given. */
    async function assetWithDigest(sha256: string): Promise<string> {
      const id = await driver.file();
      await driver.write(id, 9n, new Date('2026-12-01T10:00:00.000Z'));
      const asset = await driver.read(id);
      if (asset === null || !(await driver.record(asset.read, sha256))) throw new Error('expected a recorded digest');
      return id;
    }

    /** Reads what an asset that must be there holds now. */
    async function snapshotOf(fileId: string): Promise<AssetSnapshot> {
      const asset = await driver.read(fileId);
      if (asset === null) throw new Error('expected an asset');
      return asset.snapshot;
    }

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('stores the new record and places the staged bytes while the digest is the one the writer read', async () => {
      const id = await assetWithDigest(OLD_DIGEST);
      const disk: Disk = { bytes: 'old', events: [] };

      const swapped = await driver.swap(id, 10n, OLD_DIGEST, NEW_DIGEST, staging(disk, 'new'));

      expect(swapped).toBe(true);
      expect(disk).toEqual({ bytes: 'new', events: ['staged new', 'placed new', 'kept new'] });
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 10n, sha256: NEW_DIGEST });
    });

    it('stores nothing and stages nothing once the digest is another', async () => {
      const id = await assetWithDigest(OLD_DIGEST);
      const disk: Disk = { bytes: 'old', events: [] };

      const swapped = await driver.swap(id, 10n, NEW_DIGEST, THIRD_DIGEST, staging(disk, 'new'));

      expect(swapped).toBe(false);
      expect(disk).toEqual({ bytes: 'old', events: [] });
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: OLD_DIGEST });
    });

    it('stores nothing when staging fails, and passes the failure on', async () => {
      const id = await assetWithDigest(OLD_DIGEST);
      const disk: Disk = { bytes: 'old', events: [] };

      await expect(
        driver.swap(
          id,
          10n,
          OLD_DIGEST,
          NEW_DIGEST,
          staging(disk, 'new', async () => {
            throw new Error('disk full');
          }),
        ),
      ).rejects.toThrow('disk full');

      expect(disk.bytes).toBe('old');
      expect(await snapshotOf(id)).toEqual({ sizeBytes: 9n, sha256: OLD_DIGEST });
    });

    it('lets exactly one of two writers who read the same digest replace it, and keeps that writer’s bytes', async () => {
      for (let round = 0; round < 20; round += 1) {
        const id = await assetWithDigest(OLD_DIGEST);
        const disk: Disk = { bytes: 'old', events: [] };

        const outcomes = await Promise.all([
          driver.swap(id, 10n, OLD_DIGEST, NEW_DIGEST, staging(disk, 'first', () => pause(round % 3))),
          driver.swap(id, 11n, OLD_DIGEST, THIRD_DIGEST, staging(disk, 'second', () => pause((round + 1) % 3))),
        ]);

        expect(outcomes.filter(Boolean)).toHaveLength(1);
        const [firstWon] = outcomes;
        expect(await snapshotOf(id)).toEqual(firstWon ? { sizeBytes: 10n, sha256: NEW_DIGEST } : { sizeBytes: 11n, sha256: THIRD_DIGEST });
        expect(disk.bytes).toBe(firstWon ? 'first' : 'second');
      }
    });

    it('never leaves an earlier writer’s bytes under the record of a writer who read its digest', async () => {
      for (let round = 0; round < 10; round += 1) {
        const id = await assetWithDigest(OLD_DIGEST);
        const disk: Disk = { bytes: 'old', events: [] };

        const first = driver.swap(id, 10n, OLD_DIGEST, NEW_DIGEST, staging(disk, 'first', () => pause(20)));
        await pause(round);
        const second = driver.swap(id, 11n, NEW_DIGEST, THIRD_DIGEST, staging(disk, 'second'));
        const [firstSwapped, secondSwapped] = await Promise.all([first, second]);

        expect(firstSwapped).toBe(true);
        expect({ snapshot: await snapshotOf(id), bytes: disk.bytes }).toEqual(
          secondSwapped
            ? { snapshot: { sizeBytes: 11n, sha256: THIRD_DIGEST }, bytes: 'second' }
            : { snapshot: { sizeBytes: 10n, sha256: NEW_DIGEST }, bytes: 'first' },
        );
      }
    });
  });
}
