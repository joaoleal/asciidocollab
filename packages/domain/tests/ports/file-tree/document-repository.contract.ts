/**
 * @file Behaviour every `DocumentRepository` adapter must show when a writer stores a document's new content id
 * and its file's bytes only from the content id it read, run against the in-memory fake here and against the
 * Prisma adapter in `packages/infrastructure`, through a driver that speaks only strings (each side builds its
 * own domain objects).
 */

import type { StagedFile } from '../../../src/ports/storage/project-file-store';
import { pause, staging } from './staged-bytes';
import type { Disk } from './staged-bytes';

/** Drives one adapter on behalf of the contract. */
export interface DocumentRepositoryContractDriver {
  // Makes a document whose content id is the one given, and returns its id.
  document(contentId: string): Promise<string>;
  // Calls `findById` and answers the content id stored, or null when the document is gone.
  contentIdOf(documentId: string): Promise<string | null>;
  // Calls `delete`.
  remove(documentId: string): Promise<void>;
  // Calls `replaceIfContentId` with the document under the new content id, the one the writer read, and its staging.
  swap(documentId: string, expectedContentId: string, contentId: string, stage: () => Promise<StagedFile>): Promise<boolean>;
}

const READ = '550e8400-e29b-41d4-a716-446655440a01';
const FIRST = '550e8400-e29b-41d4-a716-446655440a02';
const SECOND = '550e8400-e29b-41d4-a716-446655440a03';

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty store; called before every test.
 */
export function describeDocumentRepositoryContract(makeDriver: () => Promise<DocumentRepositoryContractDriver>): void {
  describe('DocumentRepository contract: saving a document only from the content id its writer read', () => {
    let driver: DocumentRepositoryContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    it('stores the new content id and places the staged bytes while the content id is the one the writer read', async () => {
      const id = await driver.document(READ);
      const disk: Disk = { bytes: 'old', events: [] };

      expect(await driver.swap(id, READ, FIRST, staging(disk, 'new'))).toBe(true);

      expect(disk).toEqual({ bytes: 'new', events: ['staged new', 'placed new', 'kept new'] });
      expect(await driver.contentIdOf(id)).toBe(FIRST);
    });

    it('stores nothing and stages nothing once the content id is another', async () => {
      const id = await driver.document(FIRST);
      const disk: Disk = { bytes: 'old', events: [] };

      expect(await driver.swap(id, READ, SECOND, staging(disk, 'new'))).toBe(false);

      expect(disk).toEqual({ bytes: 'old', events: [] });
      expect(await driver.contentIdOf(id)).toBe(FIRST);
    });

    it('stores nothing and stages nothing for a document that is gone', async () => {
      const id = await driver.document(READ);
      await driver.remove(id);
      const disk: Disk = { bytes: 'old', events: [] };

      expect(await driver.swap(id, READ, FIRST, staging(disk, 'new'))).toBe(false);

      expect(disk).toEqual({ bytes: 'old', events: [] });
    });

    it('stores nothing when staging fails, and passes the failure on', async () => {
      const id = await driver.document(READ);
      const disk: Disk = { bytes: 'old', events: [] };

      await expect(
        driver.swap(id, READ, FIRST, staging(disk, 'new', async () => {
          throw new Error('disk full');
        })),
      ).rejects.toThrow('disk full');

      expect(disk.bytes).toBe('old');
      expect(await driver.contentIdOf(id)).toBe(READ);
    });

    it('lets exactly one of two writers who read the same content id save, and keeps that writer’s bytes', async () => {
      for (let round = 0; round < 20; round += 1) {
        const id = await driver.document(READ);
        const disk: Disk = { bytes: 'old', events: [] };

        const outcomes = await Promise.all([
          driver.swap(id, READ, FIRST, staging(disk, 'first', () => pause(round % 3))),
          driver.swap(id, READ, SECOND, staging(disk, 'second', () => pause((round + 1) % 3))),
        ]);

        expect(outcomes.filter(Boolean)).toHaveLength(1);
        const [firstWon] = outcomes;
        expect(await driver.contentIdOf(id)).toBe(firstWon ? FIRST : SECOND);
        expect(disk.bytes).toBe(firstWon ? 'first' : 'second');
      }
    });
  });
}
