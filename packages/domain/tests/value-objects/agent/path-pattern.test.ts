import { PathPattern, pathAllowedByPatterns } from '../../../src/value-objects/agent/path-pattern';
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
