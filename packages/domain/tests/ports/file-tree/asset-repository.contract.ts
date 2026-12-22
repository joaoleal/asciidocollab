/**
 * @file Behaviour every `AssetRepository` adapter must show when a reader records the digest it computed,
 * run against the in-memory fake here and against the Prisma adapter in `packages/infrastructure`, through
 * a driver that speaks only strings, sizes and dates (each side builds its own domain objects).
 */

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
}

const OLD_DIGEST = 'a'.repeat(64);
const NEW_DIGEST = 'b'.repeat(64);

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
}
