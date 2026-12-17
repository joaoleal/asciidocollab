/** The longest branch name accepted: a file name limit, as git keeps each branch in a file of its name. */
const MAX_LENGTH = 244;

/** Git's revision and glob syntax, none of which a ref name may contain. */
const REVISION_SYNTAX = [' ', '~', '^', ':', '?', '*', '[', '\\', '..', '@{'];

/** A full SHA-1 or SHA-256 object name, which git reads as that commit rather than as a branch. */
const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** Whether a name holds an ASCII control character. */
function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => character < ' ' || character === '\u007F');
}

/**
 * Whether a caller-supplied value names a branch, and only that: git's own rules for a ref name
 * (`git check-ref-format --branch`), without the names git would read as something else (`HEAD`, a
 * full commit hash). A request that takes a branch can so never compose a revision expression, a
 * refspec or an option.
 *
 * @param value - The value to check.
 * @returns True when git would accept the value as a branch name.
 */
export function isGitBranchName(value: string): boolean {
  if (value.length === 0 || value.length > MAX_LENGTH) return false;
  if (value === 'HEAD' || value === '@' || value.startsWith('-') || value.endsWith('.')) return false;
  if (OBJECT_NAME.test(value) || hasControlCharacter(value)) return false;
  if (REVISION_SYNTAX.some((syntax) => value.includes(syntax))) return false;
  return value
    .split('/')
    .every((component) => component.length > 0 && !component.startsWith('.') && !component.endsWith('.lock'));
}
