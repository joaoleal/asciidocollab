import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

/**
 * Replaces a file's whole content in one step: a reader sees the old bytes or the new ones, never a
 * part of either, and a crash midway leaves the old file intact.
 *
 * @param absolutePath - The file to replace or create; its directory must exist.
 * @param content - The bytes it holds afterwards.
 * @returns Once the new content is in place.
 * @throws {Error} The filesystem's own error, when the content could not be written or put in place.
 */
export async function writeFileAtomically(absolutePath: string, content: Buffer): Promise<void> {
  // A UNIQUE temp name per write: a fixed `${absolutePath}.tmp` lets two overlapping writes to the same
  // path clobber each other's temp file — one write lands the other's bytes, and the loser's rename
  // throws ENOENT because its temp was already consumed. The random suffix isolates each write.
  const temporaryPath = `${absolutePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, content);
    await rename(temporaryPath, absolutePath);
  } catch (error) {
    // Cleanup covers the whole window from temp-file creation through the rename — not just the
    // rename. If writeFile itself throws partway (disk full, quota, I/O error) the partial temp
    // must be removed too, otherwise a fresh-uuid temp orphan accumulates on every failing write.
    // rm(..., { force: true }) tolerates a temp that was never created, so cleanup after an early
    // failure is a no-op rather than a throw. The original error is always rethrown.
    await rm(temporaryPath, { force: true });
    throw error;
  }
}
