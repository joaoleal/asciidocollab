import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * What the platform itself keeps in a project's working tree and git must never track: the
 * collaboration state (`.collab/`) and the temporary files the project file store writes (`*.tmp`):
 * bytes staged before an atomic rename, and the old bytes a replacement keeps until it commits. `.git/` needs no entry: git never tracks its own directory.
 *
 * These rules live in the repository's `.git/info/exclude`, which no project file can reach and
 * which {@link ensurePlatformExclusions} rewrites before every `git` process. The project's
 * `.gitignore` is the users' own file: they edit it like any other, and the platform never writes
 * or reads it. Since a `.gitignore` outranks `info/exclude`, a user could still re-include these
 * paths with a `!` rule; the pathspecs in `working-tree.ts` (`PROJECT_CONTENT_PATHSPECS`), which
 * every status read and every stage of the whole project use, keep them out whatever it says.
 */
export const PLATFORM_EXCLUDED_PATTERNS: readonly string[] = ['.collab/', '*.tmp'];

const EXCLUDE_CONTENT =
  '# Written by the AsciiDoCollab git worker before every git command; edits are replaced.\n' +
  `${PLATFORM_EXCLUDED_PATTERNS.join('\n')}\n`;

/**
 * Makes the repository's `.git/info/exclude` hold exactly the platform's rules. Does nothing where
 * there is no repository yet (before `git init` or a clone, or a scratch directory). The file is
 * replaced through a rename, so a `git` process running at the same time reads either the old file
 * or the new one, never half of it.
 *
 * @param cwd - The working tree a `git` process is about to run in.
 * @throws {Error} If the file cannot be written: running git without the rules could let a status
 *   or an add take the platform's files for the project's.
 */
export async function ensurePlatformExclusions(cwd: string): Promise<void> {
  const gitDirectory = path.join(cwd, '.git');
  const found = await lstat(gitDirectory).catch(() => null);
  if (found === null || !found.isDirectory()) return;
  const excludeFile = path.join(gitDirectory, 'info', 'exclude');
  const current = await readFile(excludeFile, 'utf8').catch(() => null);
  if (current === EXCLUDE_CONTENT) return;
  await mkdir(path.dirname(excludeFile), { recursive: true });
  const staged = `${excludeFile}.${randomUUID()}`;
  try {
    await writeFile(staged, EXCLUDE_CONTENT, { mode: 0o644 });
    await rename(staged, excludeFile);
  } finally {
    await rm(staged, { force: true });
  }
}
