import { ValidationError } from '../../errors/common/validation-error';
import { toProjectRelative } from '../files/relative-project-path';
import { hasUnsafeCharacters } from './plain-text';

/** Longest pattern accepted, in characters. */
export const PATH_PATTERN_MAX_LENGTH = 512;

/** Most segments one pattern may have, a run of `**` counting once; it bounds what one match costs. */
export const PATH_PATTERN_MAX_SEGMENTS = 32;

/**
 * Tells whether a `?` of a pattern takes any character at all.
 *
 * @returns Always true.
 */
function anyCharacter(): boolean {
  return true;
}

/**
 * Matches one path segment against one pattern segment, where `*` stands for any run of characters and
 * `?` for exactly one. Iterative with one backtrack point, so what it costs is bounded by the product of
 * the two lengths, which both have a limit.
 *
 * @param pattern - One segment of the pattern, possibly holding `*` and `?`.
 * @param text - One segment of the candidate path.
 * @param isOne - Tells whether a character of the text may stand under a `?`.
 * @returns True when the segment matches.
 */
function segmentMatches(pattern: string, text: string, isOne: (character: string) => boolean = anyCharacter): boolean {
  let p = 0;
  let t = 0;
  let starAt = -1;
  let resumeAt = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === '*') {
      starAt = p;
      resumeAt = t;
      p += 1;
    } else if (p < pattern.length && (pattern[p] === '?' ? isOne(text[t]) : pattern[p] === text[t])) {
      p += 1;
      t += 1;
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
 * Tells whether a pattern segment takes every name another pattern segment takes. The other one is read
 * as a text whose `*` only a `*` may take, since it stands for any number of characters, and whose `**`
 * no single segment may.
 *
 * @param pattern - The segment that must take at least as much.
 * @param other - The segment that must take no more.
 * @returns True when nothing the other takes is left out.
 */
function segmentCovers(pattern: string, other: string): boolean {
  return other !== '**' && segmentMatches(pattern, other, (character) => character !== '*');
}

/**
 * Matches path segments against pattern segments, where a `**` segment stands for zero or more whole
 * segments. Only the last `**` met is ever tried again, which is enough: an earlier one could only move
 * the rest of the match further right. So a match compares at most (pattern segments x path segments).
 *
 * @param patternSegments - The pattern, split on `/`.
 * @param pathSegments - The path, split on `/`.
 * @param matchesOne - Compares one pattern segment, never `**`, with one path segment.
 * @returns True when the whole path matches the whole pattern.
 */
export function segmentsMatch(
  patternSegments: readonly string[],
  pathSegments: readonly string[],
  matchesOne: (pattern: string, text: string) => boolean = segmentMatches,
): boolean {
  let p = 0;
  let s = 0;
  let anyDepthAt = -1;
  let resumeAt = 0;
  while (s < pathSegments.length) {
    if (patternSegments[p] === '**') {
      anyDepthAt = p;
      resumeAt = s;
      p += 1;
    } else if (p < patternSegments.length && matchesOne(patternSegments[p], pathSegments[s])) {
      p += 1;
      s += 1;
    } else if (anyDepthAt === -1) {
      return false;
    } else {
      p = anyDepthAt + 1;
      resumeAt += 1;
      s = resumeAt;
    }
  }
  while (patternSegments[p] === '**') p += 1;
  return p === patternSegments.length;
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
    /** The pattern, with every run of `**` segments written once. */
    public readonly value: string,
  ) {
    this.segments = value.split('/');
  }

  /**
   * Validates a pattern.
   *
   * @param value - The candidate pattern, such as `docs/**` or `chapters/*.adoc`.
   * @returns The validated pattern, ready to match paths.
   * @throws {ValidationError} If it is empty, absolute, too long, has too many segments, or holds an empty,
   *   `.` or `..` segment, a backslash, a control character or a text-direction override.
   */
  static create(value: string): PathPattern {
    if (value.length === 0 || value.length > PATH_PATTERN_MAX_LENGTH) {
      throw new ValidationError(`Invalid path pattern: must be 1 to ${PATH_PATTERN_MAX_LENGTH} characters`);
    }
    if (value.startsWith('/')) {
      throw new ValidationError(`Invalid path pattern: must be relative to the project. Got: ${value}`);
    }
    if (value.includes('\\') || hasUnsafeCharacters(value)) {
      throw new ValidationError('Invalid path pattern: backslashes and control characters are not allowed');
    }
    const written = value.split('/');
    if (written.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new ValidationError(`Invalid path pattern: empty, . and .. segments are not allowed. Got: ${value}`);
    }
    const segments = written.filter((segment, index) => segment !== '**' || written[index - 1] !== '**');
    if (segments.length > PATH_PATTERN_MAX_SEGMENTS) {
      throw new ValidationError(`Invalid path pattern: at most ${PATH_PATTERN_MAX_SEGMENTS} segments are allowed`);
    }
    return new PathPattern(segments.join('/'));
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
   * Tells whether this pattern reaches every path another one reaches, as `docs/**` does `docs/api/*.adoc`.
   *
   * @param other - The pattern that must reach no further.
   * @returns True when it surely does; false for the rare pair written so that it cannot be told.
   */
  covers(other: PathPattern): boolean {
    return segmentsMatch(this.segments, other.segments, segmentCovers);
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
