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

/** The engine name a mermaid block carries, whatever its delimiter and attributes. */
const MERMAID_WORD = /\bmermaid\b/i;

/** An include directive, alone on its line or inside a single-line conditional. */
const INCLUDE_WORD = /\binclude::/;

/**
 * The document text the main-thread mermaid pre-pass scans: the render root with its includes.
 *
 * Both the live preview and the one-click export render the project from the RENDER ROOT
 * (`snapshot.rootPath`), and the worker cannot draw mermaid itself, so a diagram this text leaves out is
 * missing from the PDF. The includes are assembled with the same call and seed as the worker's, so the
 * pre-pass finds the blocks the worker will look up, a diagram whose source is itself an include among
 * them. That happens only when a file mentions mermaid and the root includes something: the preview runs
 * this on the main thread for every render, and otherwise the root's own text is enough.
 *
 * @param snapshot - The project as it will be rendered.
 * @returns The text to scan and the source of each of its lines.
 */
export function documentTextOf(snapshot: ProjectSnapshot): DocumentText {
  const { files, rootPath } = snapshot;
  const rootText = files[rootPath] ?? '';
  const needsIncludes = INCLUDE_WORD.test(rootText) && Object.values(files).some((content) => MERMAID_WORD.test(content));
  if (!needsIncludes) return { text: rootText, originOf: (line) => ({ path: rootPath, line }) };

  const { content, sourceMap } = assembleIncludes(rootPath, (path) => files[path] ?? null, {
    seedAttributes: new Map(Object.entries(snapshot.attributes)),
    withSourceMap: true,
  });
  return {
    text: content,
    originOf: (line) => {
      const origin = sourceMap?.lineToSource[line - 1];
      return origin === undefined ? { path: rootPath, line } : { path: origin.path, line: origin.sourceLine };
    },
  };
}
