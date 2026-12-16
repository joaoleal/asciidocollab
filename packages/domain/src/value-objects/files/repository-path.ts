/**
 * Canonicalises a caller-supplied file path into the repository-relative form `git` expects.
 *
 * Two path conventions meet at the git boundary: the file tree stores every node under a
 * leading-slash `FilePath` (`/guide.adoc`), while git names a working-tree file relative to the
 * repository root (`guide.adoc`). Handed the file-tree form, `git blame -- /guide.adoc` reads the
 * slash as the filesystem root and fails, so every git read that takes a single path accepts either
 * form and canonicalises it here first.
 *
 * Canonicalising is also where a path is held to the repository: a `..` segment anywhere is refused
 * outright rather than resolved, so no request can name a file above the working tree whatever git
 * itself would make of it. A NUL byte is refused too — no real path carries one, and a process
 * argument cannot.
 *
 * @param path - A project file path, with or without the file tree's leading slash.
 * @returns The path with every leading slash removed, or null when it is empty once stripped,
 *   contains a parent-directory (`..`) segment, or carries a NUL byte.
 */
export function toRepositoryRelativePath(path: string): string | null {
  const relative = path.replace(/^\/+/, '');
  if (relative.length === 0) return null;
  if (relative.includes('\0')) return null;
  if (relative.split('/').includes('..')) return null;
  return relative;
}
