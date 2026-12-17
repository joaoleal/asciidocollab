/**
 * The names the platform keeps beside a project's files: `.git` (git's own metadata) and `.collab` (the
 * collaboration state). `git~1` is the short name a Windows or SMB volume gives `.git`.
 */
const RESERVED_METADATA_NAMES: ReadonlySet<string> = new Set(['.git', '.collab', 'git~1']);

/** Characters a file system may drop when it compares names, so `.g\u200Cit` can open `.git`. */
const IGNORABLE_CHARACTERS = /[\u200C-\u200F\u202A-\u202E\u206A-\u206F\uFEFF]/g;

/**
 * Reports whether one file or folder name belongs to the platform rather than to the project, however
 * it is written: in any letter case, with the trailing dots, spaces or stream suffix (`.git::$DATA`)
 * some file systems ignore, or with invisible characters in it. The comparison follows what a file
 * system might open, not only what this one does, because the storage volume is the deployer's choice.
 * It is the whole name that counts, so `.gitignore`, `.github` and `mygit` are ordinary names.
 *
 * @param name - A single path segment.
 * @returns True when the name is reserved for platform metadata.
 */
export function isReservedMetadataName(name: string): boolean {
  const [base = ''] = name.replaceAll(IGNORABLE_CHARACTERS, '').toLowerCase().split(':');
  let end = base.length;
  while (end > 0 && (base[end - 1] === '.' || base[end - 1] === ' ')) end -= 1;
  return RESERVED_METADATA_NAMES.has(base.slice(0, end));
}

/**
 * Reports whether any segment of a path, at any depth, is reserved for platform metadata. A backslash
 * separates segments here too: it is an ordinary character on Linux, but not on every volume.
 *
 * @param path - A path in either the file tree's or git's form.
 * @returns True when the path leads into platform metadata.
 */
export function hasReservedMetadataSegment(path: string): boolean {
  return path.split(/[/\\]/).some((segment) => isReservedMetadataName(segment));
}

/**
 * Reports whether a path names a file of the project the one way git writes it: relative to the
 * repository root, forward slashes, no empty, `.` or `..` segment, no NUL byte, and nowhere inside
 * `.git` or `.collab`. Anything that changes or deletes files on request checks this first. A path is
 * refused, never cleaned up, so what was checked is exactly what is later used.
 *
 * @param path - The path to check.
 * @returns True when the path is canonical and names project content.
 */
export function isProjectContentPath(path: string): boolean {
  if (path.includes('\0')) return false;
  if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return !hasReservedMetadataSegment(path);
}

/**
 * Canonicalises a caller-supplied file path into the repository-relative form `git` expects.
 *
 * Two path conventions meet at the git boundary: the file tree stores every node under a
 * leading-slash `FilePath` (`/guide.adoc`), while git names a working-tree file relative to the
 * repository root (`guide.adoc`). Handed the file-tree form, `git blame -- /guide.adoc` reads the
 * slash as the filesystem root and fails, so every git read that takes a single path accepts either
 * form and canonicalises it here first.
 *
 * The leading slash is the only difference it forgives: what remains must satisfy
 * {@link isProjectContentPath}, so no request can name a file above the working tree or inside the
 * platform's own metadata, whatever git itself would make of it.
 *
 * @param path - A project file path, with or without the file tree's leading slash.
 * @returns The path with every leading slash removed, or null when what remains does not name a file
 *   of the project.
 */
export function toRepositoryRelativePath(path: string): string | null {
  const relative = path.replace(/^\/+/, '');
  return isProjectContentPath(relative) ? relative : null;
}
