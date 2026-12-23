import { createHash } from 'node:crypto';
import { textVersion } from '../../src/text/text-version';

describe('textVersion', () => {
  it('names a text by the SHA-256 of its UTF-8 bytes', () => {
    expect(textVersion('= Title\n')).toBe(`sha256:${createHash('sha256').update('= Title\n', 'utf8').digest('hex')}`);
  });

  it('is the same whatever line breaks the text has, as the editor knows only one kind', () => {
    expect(textVersion('a\r\nb\rc\n')).toBe(textVersion('a\nb\nc\n'));
  });

  it('tells apart texts that differ in anything else', () => {
    expect(textVersion('a\nb')).not.toBe(textVersion('a\nb\n'));
  });
});
