import { ValidationError } from '../../errors/common/validation-error';

/**
 * The largest offset a history cursor may carry. A billion commits is far beyond any real
 * repository, and the ceiling keeps the offset a plain safe integer that can never be rendered in
 * exponent form when it is turned into git's `--skip=<n>`.
 */
export const HISTORY_CURSOR_MAX_OFFSET = 999_999_999;

/** A full commit hash: 40 hex digits (SHA-1 repositories) or 64 (SHA-256 repositories), lower case. */
const FULL_COMMIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The whole token grammar: `<full commit hash>.<offset>`, the offset without leading zeros. It is
 * anchored at both ends and admits only hex digits, one dot and decimal digits, so no token that
 * passes it can begin with `-` or carry whitespace, a ref name or a revision expression — the
 * shapes git would read as an option or as something other than one exact commit.
 */
const TOKEN_GRAMMAR = /^([0-9a-f]{40}|[0-9a-f]{64})\.(0|[1-9]\d{0,8})$/;

/**
 * A position inside a paginated commit history: the commit the walk started from (`anchor`) and
 * how many matching commits have already been returned (`offset`).
 *
 * Pinning the walk to the anchor commit — rather than to whatever `HEAD` is when the next page is
 * asked for — keeps the pages consistent while the branch moves: a commit made between two page
 * reads would otherwise shift every later commit down by one and repeat it on the next page. The
 * token is opaque to clients; only this class reads or writes its format.
 *
 * @invariant `anchor` is a full lower-case commit hash and `offset` an integer in
 *   `[0, HISTORY_CURSOR_MAX_OFFSET]`.
 */
export class HistoryCursor {
  private constructor(
    private readonly _anchor: string,
    private readonly _offset: number,
  ) {}

  /**
   * Builds a cursor from its parts.
   *
   * @param anchor - The full hash of the commit the history walk starts from.
   * @param offset - How many matching commits precede the next page.
   * @returns A cursor pointing `offset` commits into the walk from `anchor`.
   * @throws {ValidationError} If `anchor` is not a full commit hash or `offset` is not an integer
   *   in `[0, HISTORY_CURSOR_MAX_OFFSET]`.
   */
  static create(anchor: string, offset: number): HistoryCursor {
    if (!FULL_COMMIT_HASH.test(anchor)) {
      throw new ValidationError('A history cursor must start from a full commit hash.');
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > HISTORY_CURSOR_MAX_OFFSET) {
      throw new ValidationError('A history cursor offset must be a non-negative integer.');
    }
    return new HistoryCursor(anchor, offset);
  }

  /**
   * Reads a token a client sent back. Anything that is not exactly a token this class produced is
   * refused, so a cursor can never smuggle an option or a revision expression into `git log`.
   *
   * @param token - The opaque token, as received.
   * @returns The cursor, or null when the token is malformed.
   */
  static parse(token: string): HistoryCursor | null {
    const match = TOKEN_GRAMMAR.exec(token);
    if (match === null) return null;
    const offset = Number(match[2]);
    if (offset > HISTORY_CURSOR_MAX_OFFSET) return null;
    return new HistoryCursor(match[1], offset);
  }

  /** @returns The full hash of the commit the history walk starts from. */
  get anchor(): string {
    return this._anchor;
  }

  /** @returns How many matching commits precede the page this cursor points at. */
  get offset(): number {
    return this._offset;
  }

  /** @returns The opaque token handed to clients. */
  get value(): string {
    return `${this._anchor}.${this._offset}`;
  }

  /**
   * Compares this cursor with another value for equality.
   *
   * @param other - The value to compare against.
   * @returns True if both are cursors at the same anchor and offset.
   */
  equals(other: unknown): boolean {
    return other instanceof HistoryCursor && this._anchor === other._anchor && this._offset === other._offset;
  }
}
