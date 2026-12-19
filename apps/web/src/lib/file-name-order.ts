/**
 * The one order in which the app lists file names and paths: the way a person reads them, so
 * `page-2` comes before `page-10`, and letter case does not split a list in two. Every git file list
 * and the project tree use it, so the same files never appear in two different orders.
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Orders two names numerically and case-blind, then, for names that compare equal that way
 * (`Readme` and `README`), by code unit, so the order never depends on what came first.
 *
 * @param left - One file or folder name.
 * @param right - The other.
 * @returns A negative number when `left` comes first, positive when `right` does, 0 only for equal strings.
 */
export function compareFileNames(left: string, right: string): number {
  const natural = collator.compare(left, right);
  if (natural !== 0) return natural;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Orders two project-relative paths folder by folder, each step with {@link compareFileNames}, so a
 * flat list reads in the same order as the folder tree: `docs/page-2.adoc` before `docs/page-10.adoc`,
 * and everything in `docs/` together. A trailing `/` (a whole folder listed as one entry) is ignored.
 *
 * @param left - One path, `/`-separated.
 * @param right - The other.
 * @returns A negative number when `left` comes first, positive when `right` does, 0 only for equal paths.
 */
export function compareFilePaths(left: string, right: string): number {
  const leftParts = withoutTrailingSlash(left).split('/');
  const rightParts = withoutTrailingSlash(right).split('/');
  const shared = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < shared; index += 1) {
    const order = compareFileNames(leftParts[index], rightParts[index]);
    if (order !== 0) return order;
  }
  if (leftParts.length !== rightParts.length) return leftParts.length - rightParts.length;
  return compareFileNames(left, right);
}

function withoutTrailingSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}
