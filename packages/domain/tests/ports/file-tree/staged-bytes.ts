/**
 * @file Bytes a repository contract test stages for its file, recording what happens to them, shared by the
 * contracts of the repositories that replace a file's bytes together with their record.
 */

import type { StagedFile } from '../../../src/ports/storage/project-file-store';

/** The bytes a contract test's file holds, as a name, and what happened to them. */
export interface Disk {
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
export function staging(disk: Disk, bytes: string, before: () => Promise<void> = async () => undefined): () => Promise<StagedFile> {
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

/**
 * Waits a while, so that a write is still running when another starts.
 *
 * @param ms - How long.
 * @returns Resolves after it.
 */
export async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

