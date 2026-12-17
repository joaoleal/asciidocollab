import { isThemeFilePath } from '@asciidocollab/asciidoc-core';
import { isAsciiDocumentFileName } from './asciidoc-file-name';

/**
 * Whether a project file is text that people edit together (an AsciiDoc document or a theme) rather
 * than an opaque asset. Only such a file has a live copy that can be ahead of the stored one.
 *
 * @param path - The file's path below the project root, with or without a leading slash.
 * @returns True for a file that is opened in a shared editing session.
 */
export function isCoEditableTextPath(path: string): boolean {
  const relative = path.replace(/^\/+/, '');
  return isAsciiDocumentFileName(relative.split('/').at(-1) ?? '') || isThemeFilePath(relative);
}
