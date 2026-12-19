import { isThemeFilePath } from '@asciidocollab/asciidoc-core';
import { isAsciiDocumentFileName } from './asciidoc-file-name';

/**
 * @file The one rule deciding whether a project file is an editable text document or an opaque asset.
 *
 * Every path that stores a file asks it: git import, pull, branch switch, undo and discard (through the
 * change reconciler), upload, project clone. A document is co-edited in the browser through its shared
 * Yjs state; an asset is kept as bytes and shown as an image or a download. Before this rule only
 * AsciiDoc documents and PDF themes were documents, so an imported `.gitignore` or `README.md` was
 * read-only while the same file created in the app was editable.
 *
 * The decision is made on the CONTENT, with two name-based refinements:
 *
 * - A file in a binary format by name (an image, a PDF, a font, an archive…) is an asset even if its bytes
 *   happen to decode as text. SVG is among them: it is text, but the project uses it as a picture, served
 *   by the image endpoint that `image::` macros, the preview and the PDF export read, and that endpoint
 *   serves assets only.
 * - Text larger than {@link MAX_EDITABLE_TEXT_BYTES} stays an asset (a shared editing session holds the
 *   whole text in every browser and in the collaboration server), except an AsciiDoc document or a theme,
 *   which the product exists to edit and which always were documents whatever their size.
 *
 * Content is text when it holds no NUL byte, decodes as strict UTF-8 (a byte order mark is allowed) and is
 * not a Git LFS pointer, whose text stands in for content that is not here.
 */

/** The largest text, in bytes, that is made an editable document unless it is AsciiDoc or a theme. */
export const MAX_EDITABLE_TEXT_BYTES = 4 * 1024 * 1024;

/** What a project file is stored as: an editable, co-edited text document, or an opaque asset. */
export type ProjectFileKind = 'document' | 'asset';

/**
 * Extensions of formats whose files are pictures, documents, fonts, archives, media or programs. Such a
 * file is an asset whatever its bytes are, so a picture never opens as text.
 */
const BINARY_FORMAT_EXTENSIONS: ReadonlySet<string> = new Set([
  // Pictures. SVG is text, but it is used and served as a picture.
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'ico', 'svg', 'svgz', 'avif', 'heic', 'heif',
  // Documents in a binary or packaged format.
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'epub',
  // Fonts.
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  // Archives and compressed files.
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'tar', 'jar',
  // Audio and video.
  'mp3', 'mp4', 'm4a', 'wav', 'ogg', 'flac', 'webm', 'mov', 'avi', 'mkv',
  // Programs and compiled code.
  'exe', 'dll', 'so', 'dylib', 'class', 'wasm', 'o', 'a',
]);

/** The first bytes of a Git LFS pointer file: text that stands in for content stored elsewhere. */
const LFS_POINTER_PREFIX = 'version https://git-lfs.github.com/spec/';

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** The lowercase extension of the path's last segment, or `''` for none or a bare dotfile. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Whether the path names a file the product edits whatever its size: AsciiDoc or a PDF theme. */
function isAuthoredFormat(path: string): boolean {
  const relative = path.replace(/^\/+/, '');
  return isAsciiDocumentFileName(relative.slice(relative.lastIndexOf('/') + 1)) || isThemeFilePath(relative);
}

/**
 * Whether bytes are text a person can edit: no NUL byte, strict UTF-8 (a leading byte order mark is
 * allowed) and not a Git LFS pointer. An empty file is text.
 *
 * @param bytes - The file's complete content.
 * @returns `true` for editable text.
 */
export function isEditableTextContent(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    return false;
  }
  return !text.replace(/^\uFEFF/, '').startsWith(LFS_POINTER_PREFIX);
}

/**
 * Whether a file of this size at this path may still be an editable document, before its bytes are
 * read: anything up to {@link MAX_EDITABLE_TEXT_BYTES}, and an AsciiDoc document or a theme of any size.
 * Lets a reader skip loading a large file that could only be an asset.
 *
 * @param path - The file's project-relative path, with or without a leading slash.
 * @param byteLength - The file's size in bytes.
 * @returns `false` only when the file is too large to be a document.
 */
export function fitsEditableTextSize(path: string, byteLength: number): boolean {
  return byteLength <= MAX_EDITABLE_TEXT_BYTES || isAuthoredFormat(path);
}

/**
 * Whether a file in a format is always an asset, whatever its bytes are.
 *
 * @param path - The file's project-relative path, with or without a leading slash.
 * @returns `true` for a picture (SVG included), a PDF, a font, an archive, media or a program.
 */
export function isBinaryFormatPath(path: string): boolean {
  return BINARY_FORMAT_EXTENSIONS.has(extensionOf(path));
}

/**
 * Decides what a project file is stored as, from its path and its complete content.
 *
 * @param path - The file's project-relative path, with or without a leading slash.
 * @param bytes - The file's complete content.
 * @returns `'document'` for editable text, `'asset'` for everything else.
 */
export function projectFileKind(path: string, bytes: Uint8Array): ProjectFileKind {
  if (isBinaryFormatPath(path)) return 'asset';
  if (!fitsEditableTextSize(path, bytes.length)) return 'asset';
  return isEditableTextContent(bytes) ? 'document' : 'asset';
}

/**
 * The media type a text document is stored and served with. A text type is kept; anything else (a guess
 * of `application/octet-stream` for `.gitignore`, `application/json`…) becomes `text/plain`, and so does
 * `text/html`, so that the content endpoint never serves a project file as a page.
 *
 * @param mimeType - The type the file arrived with or was guessed to have.
 * @returns The type to record on the document.
 */
export function documentMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (!lower.startsWith('text/') || lower.startsWith('text/html')) return 'text/plain';
  return mimeType;
}
