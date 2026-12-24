import { PATH_PATTERN_MAX_SEGMENTS, PathPattern, pathAllowedByPatterns, segmentsMatch } from '../../../src/value-objects/agent/path-pattern';
import { ValidationError } from '../../../src/errors/common/validation-error';

describe('PathPattern', () => {
  it.each(['docs/**', 'chapters/*.adoc', 'README.adoc', 'images/logo-?.png', '**/*.adoc', 'a b/c (1).adoc'])(
    'accepts the project-relative pattern %p',
    (value) => {
      expect(PathPattern.create(value).value).toBe(value);
    },
  );

  it.each([
    ['an empty pattern', ''],
    ['an absolute path', '/docs/**'],
    ['a parent segment', 'docs/../secret/**'],
    ['a leading parent segment', '../**'],
    ['a current-directory segment', './docs/**'],
    ['a backslash', String.raw`docs\**`],
    ['an empty segment', 'docs//a.adoc'],
    ['a trailing slash', 'docs/'],
    ['a control character', 'docs/\u0000a'],
    ['a text-direction override', 'docs/\u202Ea'],
    ['an overlong pattern', 'a/'.repeat(300) + 'b'],
  ])('refuses %s', (_label, value) => {
    expect(() => PathPattern.create(value)).toThrow(ValidationError);
  });

  it('writes consecutive ** segments as one, which reach the same paths', () => {
    const pattern = PathPattern.create('docs/**/**/**/a.adoc');
    expect(pattern.value).toBe('docs/**/a.adoc');
    expect(pattern.equals(PathPattern.create('docs/**/a.adoc'))).toBe(true);
    expect(pattern.matches('docs/a.adoc')).toBe(true);
    expect(pattern.matches('docs/x/y/a.adoc')).toBe(true);
  });

  it('accepts as many segments as the cap and refuses one more, counted after collapsing **', () => {
    const atCap = Array.from({ length: PATH_PATTERN_MAX_SEGMENTS }, () => 'a').join('/');
    expect(PathPattern.create(atCap).matches(atCap)).toBe(true);
    expect(() => PathPattern.create(`${atCap}/a`)).toThrow(ValidationError);
    expect(PathPattern.create(Array.from({ length: 100 }, () => '**').join('/')).value).toBe('**');
  });

  it('matches a single segment with * and one character with ?', () => {
    const pattern = PathPattern.create('chapters/*.adoc');
    expect(pattern.matches('chapters/01-intro.adoc')).toBe(true);
    expect(pattern.matches('/chapters/01-intro.adoc')).toBe(true);
    expect(pattern.matches('chapters/sub/01-intro.adoc')).toBe(false);
    expect(pattern.matches('chapters/01-intro.md')).toBe(false);
    expect(PathPattern.create('img-?.png').matches('img-1.png')).toBe(true);
    expect(PathPattern.create('img-?.png').matches('img-12.png')).toBe(false);
  });

  it('matches any depth with **, including none', () => {
    const pattern = PathPattern.create('docs/**');
    expect(pattern.matches('docs/a.adoc')).toBe(true);
    expect(pattern.matches('docs/x/y/z.adoc')).toBe(true);
    expect(pattern.matches('docsextra/a.adoc')).toBe(false);
    expect(pattern.matches('other/docs/a.adoc')).toBe(false);
    expect(PathPattern.create('**/*.adoc').matches('index.adoc')).toBe(true);
    expect(PathPattern.create('**/*.adoc').matches('a/b/c.adoc')).toBe(true);
    expect(PathPattern.create('a/**/z.adoc').matches('a/z.adoc')).toBe(true);
    expect(PathPattern.create('a/**/z.adoc').matches('a/b/c/z.adoc')).toBe(true);
  });

  it('never matches a path that climbs out of the project', () => {
    expect(PathPattern.create('**').matches('../outside.adoc')).toBe(false);
    expect(PathPattern.create('docs/**').matches('docs/../secret.adoc')).toBe(false);
    expect(PathPattern.create('**').matches('docs/./a.adoc')).toBe(false);
  });

  it('treats * literally around other characters and is case-sensitive', () => {
    expect(PathPattern.create('a*b').matches('ab')).toBe(true);
    expect(PathPattern.create('a*b').matches('aXXb')).toBe(true);
    expect(PathPattern.create('a*b').matches('aXXc')).toBe(false);
    expect(PathPattern.create('*.adoc').matches('*draft.adoc')).toBe(true);
    expect(PathPattern.create('Docs/**').matches('docs/a.adoc')).toBe(false);
  });

  it('is equal only to a pattern with the same text', () => {
    expect(PathPattern.create('docs/**').equals(PathPattern.create('docs/**'))).toBe(true);
    expect(PathPattern.create('docs/**').equals(PathPattern.create('docs/*'))).toBe(false);
    expect(PathPattern.create('docs/**').equals('docs/**')).toBe(false);
  });
});

describe('pathAllowedByPatterns', () => {
  it('allows every project path when a grant names no patterns', () => {
    expect(pathAllowedByPatterns([], 'any/where.adoc')).toBe(true);
    expect(pathAllowedByPatterns([], '../outside.adoc')).toBe(false);
  });

  it('allows a path any pattern matches, and nothing else', () => {
    const patterns = [PathPattern.create('docs/**'), PathPattern.create('README.adoc')];
    expect(pathAllowedByPatterns(patterns, '/docs/a.adoc')).toBe(true);
    expect(pathAllowedByPatterns(patterns, 'README.adoc')).toBe(true);
    expect(pathAllowedByPatterns(patterns, 'secret/a.adoc')).toBe(false);
  });
});

/**
 * Lists every sequence over an alphabet up to a length, the empty one included.
 *
 * @param alphabet - The segments to combine.
 * @param maxLength - The longest sequence.
 * @returns The sequences, shortest first.
 */
function sequences(alphabet: readonly string[], maxLength: number): string[][] {
  const all: string[][] = [[]];
  let last: string[][] = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    last = last.flatMap((head) => alphabet.map((next) => [...head, next]));
    all.push(...last);
  }
  return all;
}

/**
 * Matches by the definition of `**`, trying everything: it takes nothing, or one segment and stays.
 *
 * @param pattern - The pattern's segments.
 * @param path - The path's segments.
 * @returns True when the whole path matches.
 */
function byDefinition(pattern: readonly string[], path: readonly string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === '**') return byDefinition(rest, path) || (path.length > 0 && byDefinition(pattern, path.slice(1)));
  return path.length > 0 && head === path[0] && byDefinition(rest, path.slice(1));
}

/**
 * Compares two segments as plain text.
 *
 * @param pattern - The pattern's segment.
 * @param text - The path's segment.
 * @returns True when they are the same.
 */
function equal(pattern: string, text: string): boolean {
  return pattern === text;
}

describe('covers', () => {
  it.each([
    ['docs/**', 'docs/api/**'],
    ['docs/**', 'docs/*.adoc'],
    ['docs/**', 'docs/**'],
    ['**', 'a/b.adoc'],
    ['**/*.adoc', 'docs/intro-*.adoc'],
    ['docs/*', 'docs/a*b'],
    ['docs/ch-?.adoc', 'docs/ch-1.adoc'],
  ])('%s covers the narrower %s', (wider, narrower) => {
    expect(PathPattern.create(wider).covers(PathPattern.create(narrower))).toBe(true);
  });

  it.each([
    ['docs/api/**', 'docs/**'],
    ['docs/*', 'docs/**'],
    ['docs/?', 'docs/*'],
    ['docs/a?', 'docs/a*'],
    ['docs/**', 'notes/**'],
    ['docs/**', '**'],
  ])('%s does not cover %s', (pattern, other) => {
    expect(PathPattern.create(pattern).covers(PathPattern.create(other))).toBe(false);
  });

  it('never says so of a pattern that reaches a path outside, over every short pattern and path', () => {
    const patterns = sequences(['**', '*', '?', 'a', 'a*'], 3)
      .filter((segments) => segments.length > 0)
      .map((segments) => PathPattern.create(segments.join('/')));
    const paths = sequences(['a', 'ab', 'b'], 4).filter((segments) => segments.length > 0).map((segments) => segments.join('/'));
    const reach = new Map(patterns.map((pattern) => [pattern, paths.filter((path) => pattern.matches(path))]));
    const wrong: string[] = [];
    for (const wider of patterns) {
      const reached = new Set(reach.get(wider));
      for (const narrower of patterns) {
        if (wider.covers(narrower) && reach.get(narrower)?.some((path) => !reached.has(path))) wrong.push(`${wider.value} ${narrower.value}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('segmentsMatch', () => {
  it('agrees with the definition of ** on every short pattern and path', () => {
    for (const pattern of sequences(['**', 'a', 'b'], 5)) {
      for (const path of sequences(['a', 'b'], 5)) {
        expect([pattern, path, segmentsMatch(pattern, path, equal)]).toEqual([pattern, path, byDefinition(pattern, path)]);
      }
    }
  });

  it('compares at most one pattern segment per path segment and ** for the pattern that backtracks most', () => {
    // Every ** may stop anywhere in a path of `a`, and the last segment only then turns out not to match.
    const pattern = [...Array.from({ length: PATH_PATTERN_MAX_SEGMENTS / 2 - 1 }, () => ['**', 'a']).flat(), '**', 'b'];
    const path = Array.from({ length: 200 }, () => 'a');
    let comparisons = 0;
    const counting = (segment: string, text: string): boolean => {
      comparisons += 1;
      return segment === text;
    };
    expect(pattern).toHaveLength(PATH_PATTERN_MAX_SEGMENTS);
    expect(segmentsMatch(pattern, path, counting)).toBe(false);
    expect(comparisons).toBeLessThanOrEqual(PATH_PATTERN_MAX_SEGMENTS * path.length);
  });
});
