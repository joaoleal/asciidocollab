import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MagicByteMediaTypeSniffer } from '../../src/services/media-type-sniffer';

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'uploads');

/** Reads one fixture file. */
function fixture(name: string): Buffer {
  return readFileSync(path.join(FIXTURES, name));
}

const sniffer = new MagicByteMediaTypeSniffer();

describe('MagicByteMediaTypeSniffer', () => {
  it.each([
    ['image/png', 'pixel.png'],
    ['image/jpeg', 'pixel.jpg'],
    ['image/gif', 'pixel.gif'],
    ['image/webp', 'pixel.webp'],
    ['image/bmp', 'pixel.bmp'],
    ['image/tiff', 'pixel.tiff'],
    ['application/pdf', 'document.pdf'],
    ['image/svg+xml', 'drawing.svg'],
    ['text/plain', 'notes.txt'],
    ['text/csv', 'table.csv'],
  ])('accepts a real %s file', (mediaType, name) => {
    expect(sniffer.matches(mediaType, fixture(name))).toBe(true);
  });

  it.each([
    ['image/png', 'html-named.png'],
    ['image/png', 'html-then-png.png'],
    ['image/jpeg', 'pixel.png'],
    ['image/gif', 'pixel.webp'],
    ['image/webp', 'pixel.gif'],
    ['image/tiff', 'pixel.bmp'],
    ['application/pdf', 'program.exe'],
    ['image/bmp', 'text-starting-bm.bmp'],
    ['image/svg+xml', 'pixel.png'],
    ['image/svg+xml', 'notes.txt'],
    ['text/plain', 'pixel.png'],
    ['text/plain', 'invalid-utf8.txt'],
    ['text/plain', 'nul.txt'],
    ['text/csv', 'gif-then-script.gif'],
  ])('refuses %s for %s, whose bytes are something else', (mediaType, name) => {
    expect(sniffer.matches(mediaType, fixture(name))).toBe(false);
  });

  it('takes a GIF with text after its image as a GIF, which is all it is served as', () => {
    expect(sniffer.matches('image/gif', fixture('gif-then-script.gif'))).toBe(true);
  });

  it('accepts any bytes as application/octet-stream, which is never shown inline', () => {
    expect(sniffer.matches('application/octet-stream', fixture('program.exe'))).toBe(true);
    expect(sniffer.matches('application/octet-stream', fixture('html-named.png'))).toBe(true);
  });

  it('refuses a type it has no rule for', () => {
    expect(sniffer.matches('text/html', fixture('html-named.png'))).toBe(false);
    expect(sniffer.matches('application/zip', Buffer.from('PK\u0003\u0004'))).toBe(false);
  });

  it('ignores case and parameters of the declared type', () => {
    expect(sniffer.matches('IMAGE/PNG', fixture('pixel.png'))).toBe(true);
    expect(sniffer.matches('text/plain; charset=utf-8', fixture('notes.txt'))).toBe(true);
  });

  it('refuses a file shorter than its type’s signature', () => {
    expect(sniffer.matches('image/png', fixture('pixel.png').subarray(0, 4))).toBe(false);
    expect(sniffer.matches('image/webp', fixture('pixel.webp').subarray(0, 10))).toBe(false);
    expect(sniffer.matches('image/bmp', fixture('pixel.bmp').subarray(0, 10))).toBe(false);
  });

  it('accepts an SVG with a byte order mark and leading whitespace, and an empty text file', () => {
    const svg = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('\n  '), fixture('drawing.svg')]);
    expect(sniffer.matches('image/svg+xml', svg)).toBe(true);
    expect(sniffer.matches('text/plain', Buffer.alloc(0))).toBe(true);
  });
});
