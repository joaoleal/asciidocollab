import { restoreLineEndings, usualLineEnding, withUnixLineEndings } from '../src';

describe('withUnixLineEndings', () => {
  it.each([
    ['Windows', 'one\r\ntwo\r\n'],
    ['classic Mac OS', 'one\rtwo\r'],
    ['Unix', 'one\ntwo\n'],
    ['mixed', 'one\r\ntwo\r'],
  ])('counts a break as one character in a file with %s line endings', (_kind, text) => {
    expect(withUnixLineEndings(text)).toBe('one\ntwo\n');
  });

  it('keeps empty lines apart', () => {
    expect(withUnixLineEndings('a\r\n\r\nb\n\r\nc\r\rd')).toBe('a\n\nb\n\nc\n\nd');
  });
});

describe('usualLineEnding', () => {
  it.each([
    ['a\r\nb\r\nc\n', '\r\n'],
    ['a\nb\nc\r\n', '\n'],
    ['a\rb\r', '\r'],
    ['a\r\nb\n', '\r\n'],
    ['one line', null],
    ['', null],
  ])('of %j is %j', (text, expected) => {
    expect(usualLineEnding(text)).toBe(expected);
  });
});

describe('restoreLineEndings', () => {
  const WINDOWS = 'one\r\ntwo\r\nthree\r\n';

  it.each([
    ['Windows', WINDOWS],
    ['Unix', 'one\ntwo\n'],
    ['classic Mac OS', 'one\rtwo\r'],
    ['mixed', 'one\r\ntwo\nthree\r\n\r\n\nfour\rfive'],
    ['a repeated line with different endings', 'x\r\nx\nx\r\nx\n'],
    ['no text', ''],
  ])('gives back an unedited file with %s line endings byte for byte', (_kind, original) => {
    expect(restoreLineEndings(withUnixLineEndings(original), original)).toBe(original);
  });

  it('gives new lines the ending of the file', () => {
    expect(restoreLineEndings('one\nnew\ntwo\nthree\nlast\n', WINDOWS)).toBe('one\r\nnew\r\ntwo\r\nthree\r\nlast\r\n');
  });

  it('goes by the fallback only when the file has no line break', () => {
    expect(restoreLineEndings('one\ntwo\n', 'one', '\r\n')).toBe('one\r\ntwo\r\n');
    expect(restoreLineEndings('one\ntwo\n', '')).toBe('one\ntwo\n');
    expect(restoreLineEndings('one\ntwo\nthree\n', 'one\ntwo\n', '\r\n')).toBe('one\ntwo\nthree\n');
  });

  it('never leaves a stray carriage return that came with the text', () => {
    expect(restoreLineEndings('one\r\ntwo\rthree', 'one\ntwo\n')).toBe('one\ntwo\nthree');
  });

  describe('in a file that mixes line endings', () => {
    const MIXED = 'alpha\r\nbeta\r\ngamma\ndelta\r\nomega\r\n';

    it('changes only the line that was edited, which keeps its ending', () => {
      expect(restoreLineEndings('alpha\nbeta\ngamma!\ndelta\nomega\n', MIXED)).toBe('alpha\r\nbeta\r\ngamma!\ndelta\r\nomega\r\n');
    });

    it('keeps every ending around inserted and removed lines, and gives new lines the usual one', () => {
      expect(restoreLineEndings('new\nalpha\ngamma\nnewer\ndelta\nomega\n', MIXED)).toBe(
        'new\r\nalpha\r\ngamma\nnewer\r\ndelta\r\nomega\r\n',
      );
    });

    it('keeps the ending of a line that another one was split from', () => {
      expect(restoreLineEndings('alpha\nbeta\ngam\nma\ndelta\nomega\n', MIXED)).toBe(
        'alpha\r\nbeta\r\ngam\nma\r\ndelta\r\nomega\r\n',
      );
    });

    it('is not thrown off by a line that moved', () => {
      expect(restoreLineEndings('omega\nalpha\nbeta\ngamma\ndelta\n', MIXED)).toBe(
        'omega\r\nalpha\r\nbeta\r\ngamma\ndelta\r\n',
      );
    });

    it('gives an ending to a last line that had none', () => {
      expect(restoreLineEndings('a\nb\nc\n', 'a\r\nb\nc')).toBe('a\r\nb\nc\r\n');
      expect(restoreLineEndings('a\nb', 'a\r\nb\nc')).toBe('a\r\nb');
    });

    it('copes with a large file that was rewritten as a whole', () => {
      const original = Array.from({ length: 20_000 }, (_, line) => `old ${line}${line % 2 === 0 ? '\r\n' : '\n'}`).join('');
      const text = Array.from({ length: 20_000 }, (_, line) => `new ${line}\n`).join('');
      expect(withUnixLineEndings(restoreLineEndings(text, original))).toBe(text);
    });
  });
});
