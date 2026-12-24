import { rm } from 'node:fs/promises';

/**
 * Removes a directory with everything in it; no-op if it does not exist. A file written into it meanwhile, by a save
 * that was already under way, makes the platform refuse the emptied directory, so the removal is tried again.
 *
 * @param directory - Absolute path of the directory.
 * @returns Resolves once it is gone.
 * @throws {Error} When it still cannot be removed after about a second and a half.
 */
export async function removeTree(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
