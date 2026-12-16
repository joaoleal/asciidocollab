/**
 * Syntax highlighting for a read-mostly CodeMirror view of an arbitrary project file (the conflict
 * resolver's panes), matching the main editor: AsciiDoc files get the editor's own AsciiDoc language,
 * heading ramp and block/inline decorations; any other file gets the `@codemirror/language-data`
 * language its name matches, or stays plain text. Either way the editor's theme applies, so tokens
 * use the same `--syntax-*` colors in light and dark mode.
 *
 * Only the presentation half of the editor's extension set is reused — none of its completion,
 * linting, folding or collaboration machinery, which needs a live project context and has no place
 * in a side-by-side comparison.
 */
import { Prec, type Extension } from '@codemirror/state';
import { LanguageDescription, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { asciidoc } from '@/lib/codemirror/asciidoc-language';
import { asciidocTheme } from '@/lib/codemirror/asciidoc-theme';
import { asciidocHeadingLevels } from '@/lib/codemirror/asciidoc-heading-levels';
import { asciidocInlineStyleEmphasis } from '@/lib/codemirror/inline-style-registry';
import { asciidocBlockDecorations } from '@/lib/codemirror/asciidoc-block-decorations';
import { isAsciiDocumentFile } from '@/lib/asciidoc/file-name';

/** The last path segment — `matchFilename` and the AsciiDoc rule both judge by the file name. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * The editor's theme plus, for an AsciiDoc file, its structural decorations (heading levels, block
 * and inline emphasis). Language-independent of the parser itself, which {@link loadFileLanguage}
 * supplies, so a view can mount with these at once and highlight as soon as the language arrives.
 *
 * @param path - The file's project-relative path.
 * @returns The highlighting extensions for the file's type.
 */
export function fileHighlightingExtensions(path: string): Extension[] {
  const decorations = isAsciiDocumentFile(fileName(path))
    ? [asciidocHeadingLevels(), asciidocInlineStyleEmphasis(), asciidocBlockDecorations()]
    : [];
  // Same layering as the main editor: the default style underneath, the brand theme (with its own
  // highlight style) at highest precedence so its colors win.
  return [syntaxHighlighting(defaultHighlightStyle), ...decorations, Prec.highest(asciidocTheme)];
}

/**
 * The `@codemirror/language-data` entry a non-AsciiDoc file's name matches.
 *
 * @param path - The file's project-relative path.
 * @returns The matching language description, or null for an AsciiDoc file or an unknown type.
 */
export function matchFileLanguage(path: string): LanguageDescription | null {
  const name = fileName(path);
  if (isAsciiDocumentFile(name)) return null;
  return LanguageDescription.matchFilename(languages, name);
}

/**
 * Resolves the language for a file: AsciiDoc synchronously, any other known type by loading its
 * `@codemirror/language-data` parser (lazily, as the main editor does for source blocks).
 *
 * @param path - The file's project-relative path.
 * @param load - Loads a matched description's parser; injectable because the real loader is a
 * dynamic `import()`.
 * @returns The language support, or an empty extension for an unknown type or a failed load.
 */
export async function loadFileLanguage(
  path: string,
  load: (description: LanguageDescription) => Promise<Extension> = (description) => description.load(),
): Promise<Extension> {
  if (isAsciiDocumentFile(fileName(path))) return asciidoc();
  const description = matchFileLanguage(path);
  if (!description) return [];
  try {
    return await load(description);
  } catch {
    // A parser chunk that fails to load only costs the highlighting; the text still shows.
    return [];
  }
}
