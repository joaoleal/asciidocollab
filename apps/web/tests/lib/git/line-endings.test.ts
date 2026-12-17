import { restoreLineEndings, withUnixLineEndings } from '@/lib/git/line-endings';

const LF = '\n';
const CRLF = '\r\n';

function text(ending: string, ...lines: string[]): string {
  return lines.map((line) => line + ending).join('');
}

describe('withUnixLineEndings', () => {
  it('counts every kind of line break as one character', () => {
    expect(withUnixLineEndings('a\r\nb\nc\rd')).toBe('a\nb\nc\nd');
  });
});

describe('restoreLineEndings', () => {
  it('leaves a text alone when no version has Windows line endings', () => {
    const merged = text(LF, 'one', 'two');
    expect(restoreLineEndings(merged, { base: merged, ours: merged, theirs: merged })).toBe(merged);
  });

  it('keeps Windows line endings when all three versions have them, for hand-written lines too', () => {
    const sources = {
      base: text(CRLF, 'title', 'base'),
      ours: text(CRLF, 'title', 'ours'),
      theirs: text(CRLF, 'title', 'theirs'),
    };
    expect(restoreLineEndings(text(LF, 'title', 'written by hand', 'ours'), sources)).toBe(
      text(CRLF, 'title', 'written by hand', 'ours'),
    );
  });

  it('keeps a last line without an ending as it is', () => {
    const sources = { base: 'a\r\nb', ours: 'a\r\nours', theirs: 'a\r\ntheirs' };
    expect(restoreLineEndings('a\nours', sources)).toBe('a\r\nours');
  });

  it('takes the endings of the one side that changed them', () => {
    const base = text(LF, 'title', 'base', 'end');
    const ours = text(LF, 'title', 'ours', 'end');
    const theirs = text(CRLF, 'title', 'theirs', 'end');
    const expected = text(CRLF, 'title', 'ours', 'end');
    expect(restoreLineEndings(text(LF, 'title', 'ours', 'end'), { base, ours, theirs })).toBe(expected);
    expect(restoreLineEndings(text(LF, 'title', 'ours', 'end'), { base, ours: theirs, theirs: ours })).toBe(expected);
  });

  it('turns a file back to Unix line endings when that is what one side did', () => {
    const base = text(CRLF, 'title', 'base');
    const ours = text(CRLF, 'title', 'ours');
    const theirs = text(LF, 'title', 'theirs');
    expect(restoreLineEndings(text(LF, 'title', 'ours'), { base, ours, theirs })).toBe(text(LF, 'title', 'ours'));
  });

  it('keeps ours when both sides added the file with different endings', () => {
    const ours = text(CRLF, 'title', 'ours');
    const theirs = text(LF, 'title', 'theirs');
    expect(restoreLineEndings(text(LF, 'title', 'theirs'), { base: null, ours, theirs })).toBe(
      text(CRLF, 'title', 'theirs'),
    );
  });

  it('keeps every line of a mixed file as it was', () => {
    const base = 'one\r\ntwo\nthree\r\nbase\r\nlast\r\n';
    const ours = 'one\r\ntwo\nthree\r\nours\r\nlast\r\n';
    const theirs = 'one\r\ntwo\nthree\r\ntheirs\nlast\r\n';
    expect(restoreLineEndings('one\ntwo\nthree\nours\nlast\n', { base, ours, theirs })).toBe(ours);
    expect(restoreLineEndings('one\ntwo\nthree\ntheirs\nlast\n', { base, ours, theirs })).toBe(theirs);
  });

  it('keeps the endings of a conflict saved with the base text', () => {
    const base = text(CRLF, 'title', 'base');
    expect(
      restoreLineEndings(text(LF, 'title', 'base'), {
        base,
        ours: text(CRLF, 'title', 'ours'),
        theirs: text(CRLF, 'title', 'theirs'),
      }),
    ).toBe(base);
  });

  it('uses the only version with a line break when the others are a single line', () => {
    const sources = { base: 'one', ours: 'one', theirs: 'one\r\ntwo\r\n' };
    expect(restoreLineEndings('one\ntwo\n', sources)).toBe('one\r\ntwo\r\n');
  });
});
