import { ValidationError } from '../../errors/common/validation-error';
import { toProjectRelative } from '../files/relative-project-path';

/** Longest pattern accepted, in characters. */
export const PATH_PATTERN_MAX_LENGTH = 512;

/** Control characters and text-direction overrides, which make a pattern read differently from what it matches. */
const UNSAFE_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

/**
 * Matches one path segment against one pattern segment, where `*` stands for any run of characters and
 * `?` for exactly one. Iterative with one backtrack point, so it runs in time linear in the lengths for
 * every input an agent can send.
 *
 * @param pattern - One segment of the pattern, possibly holding `*` and `?`.
 * @param text - One segment of the candidate path.
 * @returns True when the segment matches.
 */
function segmentMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let starAt = -1;
  let resumeAt = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      starAt = p;
      resumeAt = t;
      p += 1;
    } else if (starAt === -1) {
      return false;
    } else {
      p = starAt + 1;
      resumeAt += 1;
      t = resumeAt;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
}

/**
 * Matches path segments against pattern segments, where a `**` segment stands for zero or more whole
 * segments. Memoised over (pattern index, path index), so the cost is bounded by their product.
 *
 * @param patternSegments - The pattern, split on `/`.
 * @param pathSegments - The path, split on `/`.
 * @returns True when the whole path matches the whole pattern.
 */
function segmentsMatch(patternSegments: readonly string[], pathSegments: readonly string[]): boolean {
  const memo = new Map<number, boolean>();
  const width = pathSegments.length + 1;
  const visit = (p: number, s: number): boolean => {
    const key = p * width + s;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let result: boolean;
    if (p === patternSegments.length) {
      result = s === pathSegments.length;
    } else if (patternSegments[p] === '**') {
      result = visit(p + 1, s) || (s < pathSegments.length && visit(p, s + 1));
    } else {
      result = s < pathSegments.length && segmentMatches(patternSegments[p], pathSegments[s]) && visit(p + 1, s + 1);
    }
    memo.set(key, result);
    return result;
  };
  return visit(0, 0);
}

/**
 * Splits a project path into segments, or answers null for one that could leave the project.
 *
 * @param path - A project path, with or without a leading `/`.
 * @returns The segments, or null when the path is empty or holds an empty, `.` or `..` segment or a backslash.
 */
function projectSegments(path: string): string[] | null {
  const relative = toProjectRelative(path);
  if (relative === '' || relative.includes('\\')) return null;
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments;
}

/**
 * A glob a grant narrows an agent's reach to, relative to the project root: `*` matches within one
 * segment, `?` one character, and a `**` segment any depth. It is the one matcher every agent read,
 * search, listing, move, creation and upload uses.
 */
export class PathPattern {
  private readonly segments: readonly string[];

  private constructor(
    /** The pattern as the user wrote it. */
    public readonly value: string,
  ) {
    this.segments = value.split('/');
  }

  /**
   * Validates a pattern.
   *
   * @param value - The candidate pattern, such as `docs/**` or `chapters/*.adoc`.
   * @returns The validated pattern, ready to match paths.
   * @throws {ValidationError} If it is empty, absolute, too long, holds an empty, `.` or `..` segment, a
   *   backslash, a control character or a text-direction override.
   */
  static create(value: string): PathPattern {
    if (value.length === 0 || value.length > PATH_PATTERN_MAX_LENGTH) {
      throw new ValidationError(`Invalid path pattern: must be 1 to ${PATH_PATTERN_MAX_LENGTH} characters`);
    }
    if (value.startsWith('/')) {
      throw new ValidationError(`Invalid path pattern: must be relative to the project. Got: ${value}`);
    }
    if (value.includes('\\') || UNSAFE_CHARACTERS.test(value)) {
      throw new ValidationError('Invalid path pattern: backslashes and control characters are not allowed');
    }
    if (value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new ValidationError(`Invalid path pattern: empty, . and .. segments are not allowed. Got: ${value}`);
    }
    return new PathPattern(value);
  }

  /**
   * Tells whether a project path falls under this pattern.
   *
   * @param path - A project path, with or without a leading `/`.
   * @returns True when the path matches; always false for a path that could leave the project.
   */
  matches(path: string): boolean {
    const pathSegments = projectSegments(path);
    return pathSegments !== null && segmentsMatch(this.segments, pathSegments);
  }

  /**
   * Compares by pattern text.
   *
   * @param other - Any value; only a PathPattern can be equal.
   * @returns True for a PathPattern with the same text.
   */
  equals(other: unknown): boolean {
    return other instanceof PathPattern && other.value === this.value;
  }
}

/**
 * Tells whether a grant's patterns let an agent reach a path. A grant without patterns reaches the whole
 * project, but never a path that could leave it.
 *
 * @param patterns - The grant's path patterns.
 * @param path - A project path, with or without a leading `/`.
 * @returns True when there are no patterns and the path stays in the project, or when any pattern matches.
 */
export function pathAllowedByPatterns(patterns: readonly PathPattern[], path: string): boolean {
  if (patterns.length === 0) return projectSegments(path) !== null;
  return patterns.some((pattern) => pattern.matches(path));
}
