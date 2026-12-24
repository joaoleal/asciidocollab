import {
  MAX_EDITABLE_TEXT_BYTES,
  documentMimeType,
  fitsEditableTextSize,
  isBinaryFormatPath,
  isEditableTextContent,
  projectFileKind,
} from '../../../src/value-objects/files/project-file-kind';

const text = (value: string): Buffer => Buffer.from(value, 'utf8');

describe('the rule deciding whether a project file is an editable document or an asset', () => {
  describe('text content', () => {
    it('makes an empty file editable text', () => {
      expect(isEditableTextContent(Buffer.alloc(0))).toBe(true);
      expect(projectFileKind('.gitignore', Buffer.alloc(0))).toBe('document');
    });

    it('accepts UTF-8 with a byte order mark', () => {
      const withBom = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), text('# Title\n')]);
      expect(isEditableTextContent(withBom)).toBe(true);
      expect(projectFileKind('README.md', withBom)).toBe('document');
    });

    it('accepts multi-byte characters', () => {
      expect(projectFileKind('notes.txt', text('Grüße — 日本語 — 🎉\n'))).toBe('document');
    });

    it('refuses a NUL byte anywhere in the content', () => {
      const withNul = Buffer.concat([text('a'.repeat(10_000)), Buffer.from([0]), text('b')]);
      expect(isEditableTextContent(withNul)).toBe(false);
      expect(projectFileKind('data.txt', withNul)).toBe('asset');
    });

    it('refuses invalid UTF-8, such as Latin-1 text', () => {
      const latin1 = Buffer.from('caf\u00E9\n', 'latin1');
      expect(isEditableTextContent(latin1)).toBe(false);
      expect(projectFileKind('menu.txt', latin1)).toBe('asset');
    });

    it('refuses a truncated multi-byte sequence', () => {
      expect(isEditableTextContent(Buffer.from([0x61, 0xE2, 0x82]))).toBe(false);
    });

    it('refuses a Git LFS pointer, which stands in for content that is not here', () => {
      const pointer = text('version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12345\n');
      expect(isEditableTextContent(pointer)).toBe(false);
      expect(projectFileKind('big.csv', pointer)).toBe('asset');
    });
  });

  describe('which files become documents', () => {
    it.each(['.gitignore', 'README.md', 'notes.txt', 'package.json', 'ci.yml', 'config.yaml', 'data.csv', 'build.sh', 'Gemfile', 'style.css', 'app.js', 'Makefile', 'doc.adoc', 'brand-theme.yml', 'page.xml', 'index.html'])(
      'makes text named %s a document',
      (name) => {
        expect(projectFileKind(name, text('some text\n'))).toBe('document');
      },
    );

    it('judges a nested path by its last segment', () => {
      expect(projectFileKind('/docs/sub/.gitignore', text('*.log\n'))).toBe('document');
    });

    it('makes binary content an asset whatever the name says', () => {
      const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]);
      expect(projectFileKind('notes.txt', png)).toBe('asset');
      expect(projectFileKind('chapter.adoc', png)).toBe('asset');
    });
  });

  describe('binary formats by name', () => {
    it.each(['logo.png', 'photo.JPG', 'manual.pdf', 'font.woff2', 'bundle.zip', 'clip.mp4'])(
      'keeps %s an asset even when its bytes decode as text',
      (name) => {
        expect(isBinaryFormatPath(name)).toBe(true);
        expect(projectFileKind(name, text('plain text'))).toBe('asset');
      },
    );

    it('keeps SVG an asset: it is text, but it is used and served as a picture', () => {
      const svg = text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>\n');
      expect(isEditableTextContent(svg)).toBe(true);
      expect(projectFileKind('diagrams/flow.svg', svg)).toBe('asset');
    });

    it('does not take a dotfile for an extension', () => {
      expect(isBinaryFormatPath('.png')).toBe(false);
      expect(projectFileKind('.png', text('x'))).toBe('document');
    });
  });

  describe('size', () => {
    it('makes text up to the limit a document', () => {
      expect(projectFileKind('data.csv', Buffer.alloc(MAX_EDITABLE_TEXT_BYTES, 0x61))).toBe('document');
    });

    it('keeps text over the limit an asset', () => {
      expect(projectFileKind('data.csv', Buffer.alloc(MAX_EDITABLE_TEXT_BYTES + 1, 0x61))).toBe('asset');
      expect(fitsEditableTextSize('data.csv', MAX_EDITABLE_TEXT_BYTES + 1)).toBe(false);
    });

    it('makes AsciiDoc and theme text a document whatever its size', () => {
      const large = Buffer.alloc(MAX_EDITABLE_TEXT_BYTES + 1, 0x61);
      expect(projectFileKind('book.adoc', large)).toBe('document');
      expect(projectFileKind('/themes/corporate-theme.yml', large)).toBe('document');
      expect(fitsEditableTextSize('book.adoc', Number.MAX_SAFE_INTEGER)).toBe(true);
    });
  });

  describe('the media type of a document', () => {
    it('keeps a text type', () => {
      expect(documentMimeType('text/asciidoc')).toBe('text/asciidoc');
      expect(documentMimeType('text/markdown')).toBe('text/markdown');
    });

    it('makes any other type plain text', () => {
      expect(documentMimeType('application/octet-stream')).toBe('text/plain');
      expect(documentMimeType('application/json')).toBe('text/plain');
    });

    it('never serves a document as a page', () => {
      expect(documentMimeType('text/html')).toBe('text/plain');
      expect(documentMimeType('TEXT/HTML; charset=utf-8')).toBe('text/plain');
    });

    it('keeps only the text types the app shows, so no other text type a browser runs as a page survives', () => {
      expect(documentMimeType('text/xml')).toBe('text/plain');
      expect(documentMimeType('text/xsl')).toBe('text/plain');
      expect(documentMimeType('text/javascript')).toBe('text/plain');
      expect(documentMimeType('text/vtt')).toBe('text/plain');
      expect(documentMimeType('text/csv')).toBe('text/csv');
      expect(documentMimeType('text/plain')).toBe('text/plain');
    });

    it('records a kept type without its parameters, in lower case', () => {
      expect(documentMimeType('Text/Markdown; charset=utf-8')).toBe('text/markdown');
      expect(documentMimeType('text/asciidoc;charset=ISO-8859-1')).toBe('text/asciidoc');
    });
  });
});
