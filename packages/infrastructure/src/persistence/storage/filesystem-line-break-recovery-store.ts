import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { YjsStateId } from '@asciidocollab/domain';
import type { LineBreakRecovery, LineBreakRecoveryStore, ProjectId } from '@asciidocollab/domain';

const SUFFIX = '.json';

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && Reflect.get(error, 'code') === 'ENOENT';
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function dateOrNull(value: unknown): Date | null {
  return typeof value === 'string' ? new Date(value) : null;
}

/** Reads a kept copy back from its file; anything else than one written by this store is refused. */
function parseRecovery(raw: string, file: string): LineBreakRecovery {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`Not a kept copy: ${file}`);
  const verdict = Reflect.get(parsed, 'verdict');
  const recordedAt = Reflect.get(parsed, 'recordedAt');
  const asSaved = Reflect.get(parsed, 'asSaved');
  if ((verdict !== 'repaired' && verdict !== 'may-be-affected') || typeof recordedAt !== 'string' || typeof asSaved !== 'string') {
    throw new Error(`Not a kept copy: ${file}`);
  }
  return {
    verdict,
    recordedAt: new Date(recordedAt),
    asSaved,
    firstOpened: textOrNull(Reflect.get(parsed, 'firstOpened')),
    repaired: textOrNull(Reflect.get(parsed, 'repaired')),
    replaced: textOrNull(Reflect.get(parsed, 'replaced')),
    reviewedAt: dateOrNull(Reflect.get(parsed, 'reviewedAt')),
  };
}

/**
 * Keeps each document's {@link LineBreakRecovery} as a JSON file beside its shared state, under
 * `storageRoot/<projectId>/.collab/line-breaks/<yjsStateId>.json`. The `.collab` directory is never part
 * of the project's files or its git repository, and goes with the project when it is deleted.
 */
export class FilesystemLineBreakRecoveryStore implements LineBreakRecoveryStore {
  /** @param storageRoot - The directory every project's storage lives under. */
  constructor(private readonly storageRoot: string) {}

  private directory(projectId: ProjectId): string {
    return path.join(this.storageRoot, projectId.value, '.collab', 'line-breaks');
  }

  /**
   * Reads the copy kept of one document.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's shared state.
   * @returns The copy, or null when there is none.
   * @throws {Error} When the file cannot be read or holds something else than a copy.
   */
  async load(projectId: ProjectId, yjsStateId: YjsStateId): Promise<LineBreakRecovery | null> {
    const file = path.join(this.directory(projectId), `${yjsStateId.value}${SUFFIX}`);
    try {
      return parseRecovery(await readFile(file, 'utf8'), file);
    } catch (error: unknown) {
      if (isEnoent(error)) return null;
      throw error;
    }
  }

  /**
   * Keeps a copy. It is written beside its final name and renamed into place, so a crash leaves the
   * earlier copy or the new one, never half of one.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's shared state.
   * @param recovery - The copy.
   * @returns Nothing.
   * @throws {Error} When the copy cannot be written.
   */
  async save(projectId: ProjectId, yjsStateId: YjsStateId, recovery: LineBreakRecovery): Promise<void> {
    const directory = this.directory(projectId);
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, `${yjsStateId.value}${SUFFIX}`);
    const partial = path.join(directory, `.${yjsStateId.value}.${randomUUID()}.partial`);
    await writeFile(partial, JSON.stringify(recovery), { flush: true });
    await rename(partial, file);
  }

  /**
   * Lists the copies kept for one project.
   *
   * @param projectId - The project whose copies are wanted.
   * @returns Each document's state id with its copy.
   * @throws {Error} When a copy cannot be read.
   */
  async list(projectId: ProjectId): Promise<Array<{ yjsStateId: YjsStateId; recovery: LineBreakRecovery }>> {
    let names: string[];
    try {
      names = await readdir(this.directory(projectId));
    } catch (error: unknown) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const copies: Array<{ yjsStateId: YjsStateId; recovery: LineBreakRecovery }> = [];
    for (const name of names) {
      if (!name.endsWith(SUFFIX) || name.startsWith('.')) continue;
      const yjsStateId = YjsStateId.create(name.slice(0, -SUFFIX.length));
      const recovery = await this.load(projectId, yjsStateId);
      if (recovery) copies.push({ yjsStateId, recovery });
    }
    return copies;
  }
}
