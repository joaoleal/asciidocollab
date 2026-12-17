import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { confirmClaim } from '../claim.js';

/**
 * Internal path patterns the working tree must never track, regardless of any project-level
 * configuration: the Yjs collaborative-editing blob store (`.collab/`) and the suffix the
 * filesystem project file store uses for its atomic-write temp files (`*.tmp`). `.git/` itself
 * needs no entry — a `.gitignore` cannot (and does not need to) ignore the repository's own
 * metadata directory; every git operation already excludes it.
 */
export const MANAGED_GITIGNORE_ENTRIES: readonly string[] = ['.collab/', '*.tmp'];

const MANAGED_BEGIN = '# --- asciidocollab: managed rules (regenerated on every job, do not edit) ---';
const MANAGED_END = '# --- asciidocollab: end managed rules ---';
const USER_BEGIN = '# --- asciidocollab: project ignore patterns (maintainer-editable, owner-gated) ---';
const USER_END = '# --- asciidocollab: end project ignore patterns ---';

/**
 * Removes one delimited section (both marker lines and everything between them) from `content`,
 * if present. Used to strip a previous generation's managed/user block before rebuilding it, so
 * regeneration never duplicates or nests the markers.
 */
function stripSection(content: string, beginMarker: string, endMarker: string): string {
  const bounds = findSection(content, beginMarker, endMarker);
  if (bounds === null) return content;
  return content.slice(0, bounds.begin) + content.slice(bounds.end + endMarker.length);
}

/**
 * Locates one delimited section: the first end marker that follows a begin marker, and the begin
 * marker closest before it. An orphaned begin marker (its end marker deleted by hand) is kept as
 * ordinary text by the regeneration, so it can stand before a complete section; starting from the
 * nearest begin marker keeps the lines after the orphan from being taken for part of the section.
 */
function findSection(
  content: string,
  beginMarker: string,
  endMarker: string,
): { readonly begin: number; readonly end: number } | null {
  const firstBegin = content.indexOf(beginMarker);
  if (firstBegin === -1) return null;
  const end = content.indexOf(endMarker, firstBegin);
  if (end === -1) return null;
  return { begin: content.lastIndexOf(beginMarker, end), end };
}

/**
 * Reads back the contents BETWEEN one delimited section's markers, or null when the section (or its
 * closing marker) is absent. The counterpart to {@link stripSection}: it is what lets a caller that
 * does NOT know the project's current patterns carry the user block already in the file forward
 * verbatim instead of regenerating it as empty.
 */
function readSection(content: string, beginMarker: string, endMarker: string): string | null {
  const bounds = findSection(content, beginMarker, endMarker);
  if (bounds === null) return null;
  return content.slice(bounds.begin + beginMarker.length, bounds.end);
}

/**
 * Resolves the lines the user section is rebuilt from, one trimmed non-empty pattern per entry.
 * `userPatterns` carries the caller's knowledge of the project's patterns, and the three states are
 * deliberately distinct (see {@link buildManagedGitignore}): a string or an explicit null replaces
 * the section, while `undefined` — "the caller does not know them" — re-derives it from the block
 * already in `existingContent`, so an unknowing caller can never empty it.
 */
function resolveUserLines(existingContent: string, userPatterns: string | null | undefined): string[] {
  const source = userPatterns === undefined ? readSection(existingContent, USER_BEGIN, USER_END) : userPatterns;
  return (source ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Builds the full contents of the working tree's managed `.gitignore`, merging three things:
 *
 * 1. The **managed section** — always exactly {@link MANAGED_GITIGNORE_ENTRIES}, rebuilt fresh
 *    every call. Never editable by a project member; any hand-edit inside its markers is
 *    discarded on the next regeneration. It is written LAST: in a `.gitignore` the last matching
 *    line wins, so a negation such as `!.collab/` anywhere above it can not re-include the
 *    platform's files, while the line itself is kept as its author wrote it.
 * 2. The **user section** — the project owner's current maintainer-editable patterns (as
 *    persisted on the project), rebuilt fresh from `userPatterns` every call. `userPatterns` is
 *    THREE-STATE, and the distinction is a never-lose-work one: a string replaces the section with
 *    those patterns; an explicit `null` means the project genuinely has none recorded, so the
 *    section is rebuilt empty (the owner's own recorded state — clearing patterns through the API
 *    really does clear them here); `undefined` means the CALLER DOES NOT KNOW the project's
 *    patterns, and the section already in `existingContent` is carried forward verbatim rather than
 *    regenerated as empty. Passing `null` for "unknown" is exactly the defect that silently emptied
 *    a populated user block, so an unknowing caller must pass `undefined`.
 * 3. **Everything else** — any content in `existingContent` outside both marker blocks (for
 *    example a plain `.gitignore` that predates this mechanism, or lines a maintainer added
 *    outside the markers directly). Preserved byte-for-byte across regenerations.
 *
 * Calling this repeatedly — including with a prior call's own output as `existingContent` — is
 * idempotent for unchanged inputs and updates only the section whose input changed, which is what
 * makes regeneration safe to run before every job without clobbering unrelated content.
 *
 * @param existingContent - The working tree's current `.gitignore` contents, or null/empty if
 *   none exists yet.
 * @param userPatterns - The project's current maintainer-editable patterns (one per line), null
 *   when the project has none recorded, or undefined when the caller cannot read them (which
 *   preserves whatever user block the file already holds).
 * @returns The full `.gitignore` contents to write.
 */
export function buildManagedGitignore(
  existingContent: string | null,
  userPatterns: string | null | undefined,
): string {
  const withoutManaged = stripSection(existingContent ?? '', MANAGED_BEGIN, MANAGED_END);
  const preserved = stripSection(withoutManaged, USER_BEGIN, USER_END).trim();

  const managedBlock = [MANAGED_BEGIN, ...MANAGED_GITIGNORE_ENTRIES, MANAGED_END].join('\n');

  const userLines = resolveUserLines(existingContent ?? '', userPatterns);
  const userBlock = [USER_BEGIN, ...userLines, USER_END].join('\n');

  const sections = preserved.length > 0 ? [userBlock, preserved, managedBlock] : [userBlock, managedBlock];
  return sections.join('\n\n') + '\n';
}

/**
 * Writes (or refreshes) the managed `.gitignore` at the root of a project's working tree,
 * guaranteeing `.collab/` and the other internal entries are always ignored — so the worker can
 * never stage or commit them — while merging in the project's current maintainer-editable
 * patterns and preserving any other existing content (see {@link buildManagedGitignore}).
 *
 * @param cwd - The working tree to write into (see `resolveWorkingTreePath`).
 * @param userPatterns - The project's current maintainer-editable patterns, null when the project
 *   has none recorded, or undefined when the caller cannot read them — the three states
 *   {@link buildManagedGitignore} documents; `undefined` preserves the user block already in the
 *   file instead of emptying it.
 */
export async function writeManagedGitignore(
  cwd: string,
  userPatterns: string | null | undefined,
): Promise<void> {
  const gitignorePath = path.join(cwd, '.gitignore');

  let existing: string | null = null;
  try {
    existing = await readFile(gitignorePath, 'utf8');
  } catch (error: unknown) {
    if (!isEnoent(error)) throw error;
  }

  const content = buildManagedGitignore(existing, userPatterns);
  await confirmClaim();
  await writeFile(gitignorePath, content, 'utf8');
}

/**
 * Tells whether the working tree's `.gitignore` already holds exactly what
 * {@link writeManagedGitignore} would write for `userPatterns`. A project without a repository, or a
 * file that cannot be read, counts as current: there is nothing this could fix. So does one with no
 * patterns saved and none in the file to clear: an imported repository keeps the `.gitignore` it came
 * with, or none, instead of gaining a change nobody asked for. The platform's own entries do not need
 * the file, since nothing stages `.collab/` or a temporary file in any case.
 *
 * @param cwd - The working tree.
 * @param userPatterns - The project's saved patterns, or null when it has none.
 * @returns False only when a write would change the file.
 */
export async function managedGitignoreIsCurrent(cwd: string, userPatterns: string | null): Promise<boolean> {
  try {
    await stat(path.join(cwd, '.git'));
  } catch {
    return true;
  }
  let existing: string | null = null;
  try {
    existing = await readFile(path.join(cwd, '.gitignore'), 'utf8');
  } catch (error: unknown) {
    if (!isEnoent(error)) return true;
  }
  const saved = resolveUserLines('', userPatterns);
  const inFile = resolveUserLines(existing ?? '', undefined);
  if (saved.length === 0 && inFile.length === 0) return true;
  return existing === buildManagedGitignore(existing, userPatterns);
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && Reflect.get(error, 'code') === 'ENOENT';
}
