import { apiAttributeSeed } from '@asciidocollab/asciidoc-core';
import type { ProjectSnapshot } from '@asciidocollab/asciidoc-pdf';
import { assembleIncludes } from '@/workers/assemble-includes';

/** A line of a project file. */
export interface SourceLine {
  /** The file's project-relative path. */
  readonly path: string;
  /** The 1-based line in that file. */
  readonly line: number;
}

/** The text the mermaid pre-pass scans, and where each of its lines is written. */
export interface DocumentText {
  /** The document as the worker's diagram stage sees it. */
  readonly text: string;
  /**
   * Finds the file and line a line of {@link DocumentText.text} comes from.
   *
   * @param line - A 1-based line of the text.
   * @returns The project file and the line in it.
   */
  readonly originOf: (line: number) => SourceLine;
}

/** The engine name a mermaid block carries in its attribute line, whatever its other attributes. */
const MERMAID_WORD = /\bmermaid\b/i;

/** Whether `content` has an attribute line naming mermaid, which a mermaid block starts with. */
function holdsMermaidBlock(content: string): boolean {
  return content.split('\n').some((line) => line.startsWith('[') && MERMAID_WORD.test(line));
}

/** An include directive, alone on its line or inside a single-line conditional. */
const INCLUDE_WORD = /\binclude::/;

/**
 * How many characters of includes the pre-pass assembles at most. It runs on the main thread for every
 * preview render, so it takes far less than the worker's own limit; a diagram past it is not drawn
 * ahead and shows the worker's diagnostic instead.
 */
export const DOCUMENT_TEXT_CHARACTERS = 4 * 1024 * 1024;

/**
 * The document text the main-thread mermaid pre-pass scans: the render root with its includes.
 *
 * Both the live preview and the one-click export render the project from the RENDER ROOT
 * (`snapshot.rootPath`), and the worker cannot draw mermaid itself, so a diagram this text leaves out is
 * missing from the PDF. The includes are assembled with the same call and seed as the worker's, so the
 * pre-pass finds the blocks the worker will look up, a diagram whose source is itself an include among
 * them. That happens only when a file has a mermaid block and the root includes something: the preview runs
 * this on the main thread for every render, and otherwise the root's own text is enough.
 *
 * @param snapshot - The project as it will be rendered.
 * @returns The text to scan and the source of each of its lines.
 */
export function documentTextOf(snapshot: ProjectSnapshot): DocumentText {
  const { files, rootPath } = snapshot;
  const rootText = files[rootPath] ?? '';
  const needsIncludes = INCLUDE_WORD.test(rootText) && Object.values(files).some(holdsMermaidBlock);
  if (!needsIncludes) return { text: rootText, originOf: (line) => ({ path: rootPath, line }) };

  const { content, sourceMap } = assembleIncludes(rootPath, (path) => files[path] ?? null, {
    seedAttributes: apiAttributeSeed(snapshot.attributes),
    withSourceMap: true,
    maxIncludedCharacters: DOCUMENT_TEXT_CHARACTERS,
  });
  return {
    text: content,
    originOf: (line) => {
      const origin = sourceMap?.lineToSource[line - 1];
      return origin === undefined ? { path: rootPath, line } : { path: origin.path, line: origin.sourceLine };
    },
  };
}
