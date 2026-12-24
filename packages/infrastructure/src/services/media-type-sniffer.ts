import type { MediaTypeSniffer } from '@asciidocollab/domain';

/** Tells whether a file's bytes carry one media type's signature. */
type Rule = (bytes: Uint8Array) => boolean;

/**
 * Tells whether the bytes start with a signature at an offset.
 *
 * @param bytes - The file.
 * @param signature - The bytes that must be there.
 * @param offset - Where they must start.
 * @returns True when every signature byte is there.
 */
function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

/**
 * Reads an ASCII string as its bytes, for signatures that are text.
 *
 * @param text - ASCII only.
 * @returns The byte values.
 */
function ascii(text: string): number[] {
  return [...text].map((character) => character.codePointAt(0) ?? 0);
}

/** Sizes of the bitmap information headers Windows and OS/2 bitmaps use; anything else after `BM` is not one. */
const BMP_INFO_HEADER_SIZES: ReadonlySet<number> = new Set([12, 16, 40, 52, 56, 64, 108, 124]);

/** Offset of the information header's size field in a bitmap: right after the 14-byte file header. */
const BMP_INFO_HEADER_OFFSET = 14;

/** Tells a Windows bitmap by its `BM` mark and an information header of a known size. */
function isBitmap(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, ascii('BM')) || bytes.length < BMP_INFO_HEADER_OFFSET + 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return BMP_INFO_HEADER_SIZES.has(view.getUint32(BMP_INFO_HEADER_OFFSET, true));
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Decodes strict UTF-8 text without a NUL character.
 *
 * @param bytes - The file.
 * @returns The text, or null for anything that is not text.
 */
function utf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

/** Tells text whose first character after white space opens markup, which is all an SVG shows before its parse. */
function isMarkupText(bytes: Uint8Array): boolean {
  const text = utf8Text(bytes);
  return text !== null && text.replace(/^\uFEFF/, '').trimStart().startsWith('<');
}

/**
 * The rules, one per type that uploads accept. A type that has no rule is refused, so a type added to the
 * upload allowlist without one here can never be accepted by mistake.
 */
const RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ['image/png', (bytes) => startsWith(bytes, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])],
  ['image/jpeg', (bytes) => startsWith(bytes, [0xFF, 0xD8, 0xFF])],
  ['image/gif', (bytes) => startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))],
  ['image/webp', (bytes) => startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)],
  ['image/bmp', isBitmap],
  ['image/tiff', (bytes) => startsWith(bytes, [0x49, 0x49, 0x2A, 0x00]) || startsWith(bytes, [0x4D, 0x4D, 0x00, 0x2A])],
  ['application/pdf', (bytes) => startsWith(bytes, ascii('%PDF-'))],
  ['image/svg+xml', isMarkupText],
  ['text/plain', (bytes) => utf8Text(bytes) !== null],
  ['text/csv', (bytes) => utf8Text(bytes) !== null],
  // Never shown inline, so any bytes are what it says: unknown data.
  ['application/octet-stream', () => true],
]);

/**
 * Checks uploads against a hand-written table of signatures: the leading bytes of each image and PDF type,
 * strict UTF-8 for the text types, markup text for SVG (whose content the SVG validator then checks), and
 * anything for `application/octet-stream`. Signatures are matched at the start of the file only.
 */
export class MagicByteMediaTypeSniffer implements MediaTypeSniffer {
  /**
   * Checks the bytes against the declared type.
   *
   * @param mediaType - The declared type; case and parameters are ignored.
   * @param bytes - The whole file.
   * @returns True when the bytes bear the type out; false otherwise and for a type without a rule.
   */
  matches(mediaType: string, bytes: Uint8Array): boolean {
    const essence = mediaType.split(';')[0].trim().toLowerCase();
    const rule = RULES.get(essence);
    return rule !== undefined && rule(bytes);
  }
}
