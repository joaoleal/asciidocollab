import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StagedAssetStore } from '@asciidocollab/domain';

/** The keys this store hands out: v4 UUIDs, so a key can never name a path. */
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Keeps the bytes of files agents staged, one file per key, in a directory of its own. The root is given
 * by the composition root and must lie outside every project directory, so staged bytes never appear in a
 * file tree, a git working tree or a project download.
 */
export class FilesystemStagedAssetStore implements StagedAssetStore {
  /**
   * @param root - The directory the files go in; created on first use.
   */
  constructor(private readonly root: string) {}

  /**
   * Writes the bytes under a new key, refusing to replace a file already there.
   *
   * @param key - A fresh v4 UUID.
   * @param bytes - The whole file.
   * @returns Resolves once written.
   * @throws {Error} On a malformed key, a key in use, or a storage failure.
   */
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const file = this.fileOf(key);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  }

  /**
   * Reads the bytes under a key.
   *
   * @param key - The key they were put under.
   * @returns The bytes, or null when there are none.
   * @throws {Error} On a malformed key or a storage failure other than a missing file.
   */
  async read(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.fileOf(key));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /**
   * Removes the bytes under a key; a missing file is no error.
   *
   * @param key - The key they were put under.
   * @returns Resolves once removed.
   * @throws {Error} On a malformed key or a storage failure.
   */
  async remove(key: string): Promise<void> {
    await rm(this.fileOf(key), { force: true });
  }

  /**
   * Removes the files last written at or before a time; anything in the directory that is no staged file stays.
   *
   * @param at - The latest time of storing that is removed.
   * @returns Resolves once they are removed.
   * @throws {Error} On a storage failure other than a file that went meanwhile.
   */
  async removeStoredBefore(at: Date): Promise<void> {
    for (const key of await this.keys()) {
      try {
        const { mtimeMs } = await stat(this.fileOf(key));
        if (mtimeMs <= at.getTime()) await this.remove(key);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
  }

  /** The keys with a file, none before the first one is stored. */
  private async keys(): Promise<string[]> {
    try {
      const names = await readdir(this.root);
      return names.filter((name) => KEY.test(name));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  /** The file of a key, after checking that the key is one this store hands out. */
  private fileOf(key: string): string {
    if (!KEY.test(key)) throw new Error('Not a staged file key');
    return path.join(this.root, key);
  }
}

/** Tells a missing file from every other failure. */
function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && Reflect.get(error, 'code') === 'ENOENT';
}
