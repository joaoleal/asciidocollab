/** Seven to 64 hexadecimal digits: an abbreviated or full SHA-1/SHA-256 object name. */
const COMMIT_HASH = /^[0-9a-f]{7,64}$/i;

/**
 * Whether a caller-supplied value names a commit by its hash, and only that. A git read that takes a
 * commit from a request accepts a bare object name and nothing git would otherwise evaluate — no
 * branch name, no `HEAD~1`, no `^` suffix, nothing that starts with `-` — so the request can only
 * ever select a commit, never compose a revision expression.
 *
 * @param value - The value to check.
 * @returns True when the value is seven to 64 hexadecimal digits.
 */
export function isCommitHash(value: string): boolean {
  return COMMIT_HASH.test(value);
}
