import { GitCommandFailedError } from './git-command-failed';

/** The ESC character that opens every terminal escape sequence. */
const ESCAPE = 0x1B;

/** Whether a code point is a C0/C1 control character, which has no place in a one-line message. */
function isControlCharacter(codePoint: number): boolean {
  return codePoint <= 0x1F || (codePoint >= 0x7F && codePoint <= 0x9F);
}

/**
 * Removes ANSI/VT escape sequences (colour codes and the like) a hook may print, then every remaining
 * control character. A CSI sequence (`ESC [` … final byte `@`–`~`) is dropped whole; any other escape
 * drops itself and the one character after it.
 */
function stripTerminalCodes(line: string): string {
  const characters = [...line];
  let kept = '';
  for (let index = 0; index < characters.length; index += 1) {
    const codePoint = characters[index]?.codePointAt(0) ?? 0;
    if (codePoint === ESCAPE) {
      if (characters[index + 1] === '[') {
        index += 2;
        while (index < characters.length) {
          const inner = characters[index]?.codePointAt(0) ?? 0;
          if (inner >= 0x40 && inner <= 0x7E) break;
          index += 1;
        }
      } else {
        index += 1;
      }
      continue;
    }
    if (!isControlCharacter(codePoint)) kept += characters[index] ?? '';
  }
  return kept;
}

/**
 * Raised when a repository hook (`pre-commit`, `commit-msg`, …) refused a commit. A narrower
 * {@link GitCommandFailedError}: every caller that handles a failed git command keeps handling this
 * one, while the commit dialog can show the hook's own explanation.
 *
 * Unlike its parent it carries process output — but only the hook's first non-blank line, with
 * escape sequences and control characters removed and the length capped, which is what a hook
 * author writes for the person committing. Nothing else of the process (argv, paths, environment)
 * is kept.
 */
export class CommitHookRejectedError extends GitCommandFailedError {
  readonly name: string = 'CommitHookRejectedError';

  /** The longest hook message kept, ellipsis included. */
  static readonly MAX_MESSAGE_LENGTH = 200;

  /** The hook's first non-blank output line, sanitized and capped; empty when it printed nothing. */
  readonly hookMessage: string;

  /** @param hookOutput - What the hook printed; only its first non-blank line is kept. */
  constructor(hookOutput: string) {
    super('A repository hook refused the commit');
    this.hookMessage = firstLineOf(hookOutput);
  }
}

/** The first non-blank line of `output`, sanitized and capped at {@link CommitHookRejectedError.MAX_MESSAGE_LENGTH}. */
function firstLineOf(output: string): string {
  const line =
    output
      .split(/\r?\n/)
      .map((candidate) => stripTerminalCodes(candidate).trim())
      .find((candidate) => candidate.length > 0) ?? '';
  const limit = CommitHookRejectedError.MAX_MESSAGE_LENGTH;
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}
