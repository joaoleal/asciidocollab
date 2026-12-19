import { isAsciiDocumentFile } from '@/lib/asciidoc/file-name';

/**
 * @file Which text files hold prose. Spelling and grammar are checked, and words and reading time
 * counted, only in prose: in a `.gitignore`, a JSON file or a script every identifier would be flagged
 * and a word count means nothing.
 */

/** Extensions of formats written as prose. */
const PROSE_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'markdown', 'mdown', 'txt', 'text', 'rst', 'org', 'textile']);

/** Names of files without an extension that are prose by convention, compared case-insensitively. */
const PROSE_FILE_NAMES: ReadonlySet<string> = new Set([
  'readme', 'license', 'licence', 'copying', 'notice', 'authors', 'contributors', 'changelog', 'changes', 'news', 'history',
]);

/**
 * Whether a file is written as prose: AsciiDoc, Markdown, plain text and the like, and the README-style
 * files that carry no extension.
 *
 * @param path - The file's project-relative path or name.
 * @returns `true` for prose; `false` for code and configuration (`.gitignore`, `.json`, `.yml`, scripts…).
 */
export function isProseFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (isAsciiDocumentFile(name)) return true;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return PROSE_FILE_NAMES.has(name.toLowerCase());
  return PROSE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
