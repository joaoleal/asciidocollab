import {
  buildIncludeGraphWithInheritance,
  readsAsUri,
  renderGatingAttributes,
  RENDER_INTRINSIC_ATTRIBUTES,
  type IncludedFileReader,
} from '@asciidocollab/asciidoc-core';
import { resolveSandboxedPath } from '../../value-objects/files/sandboxed-path';

/** A project AsciiDoc document paired with the content the scan parses. */
export interface ScannedDocument {
  /** The file node id (the symbol/reference `fileId`). */
  fileId: string;
  /** The project-relative path, with no leading slash (the include-resolution base). */
  path: string;
  /** The document's full text (the same snapshot the scan reads). */
  content: string;
}

/**
 * The attributes each document inherits from the documents that include it, rooted at the project
 * main file. This is what lets a heading's auto-generated id reflect an `idprefix`/`idseparator`
 * (or `sectids`) a PARENT set above the include — matching what the preview renders and what the
 * editor's symbol index resolves, so find-usages and rename derive the same section ids the author
 * actually references. Passing these into `extractSymbols(fileId, content, seed)` is the single
 * reason the domain scan agrees with the editor on cross-file id generation.
 *
 * Returns an empty map when no main file is configured: with no root there is no include tree, so
 * every document is standalone and inherits nothing (the pre-existing per-file behaviour, which is
 * already correct for that case). Files unreachable from the root also inherit nothing.
 *
 * The include walk resolves each `{attr}`-substituted target through {@link resolveSandboxedPath}
 * (Constitution IX: include targets are user-controlled and must be confined to the project). The
 * attributes the preview's renderer sets itself decide `ifdef::backend-…[]` regions, as they do in the
 * editor's index.
 *
 * @param documents - Every AsciiDoc document in the project, with its resolved content.
 * @param mainFileId - The configured main file id, or null when none is set.
 * @param renderOptions - The attributes the project's render options set, which decide conditional
 *   regions as they do in the render (an `ifeval` on `{doctype}`); none by default.
 * @returns File id → inherited attributes (lowercase name → value); empty for the root and
 *   unreachable files.
 */
export function projectInheritedAttributes(
  documents: readonly ScannedDocument[],
  mainFileId: string | null,
  renderOptions: ReadonlyMap<string, string> = new Map(),
): Map<string, ReadonlyMap<string, string>> {
  return projectInheritedScopes(documents, mainFileId, renderOptions).attributes;
}

/** What each document starts from because of the documents that include it. */
export interface InheritedScopes {
  /** File id → the attributes it inherits (lowercase name → value), as {@link projectInheritedAttributes}. */
  readonly attributes: Map<string, ReadonlyMap<string, string>>;
  /** File id → the names its includers unset above its include point, which also unset a render option. */
  readonly unsets: Map<string, ReadonlySet<string>>;
  /**
   * Reads the files a document includes, whether or not a main file is set. It tells the walk when the
   * main file's render may refuse includes for its limits, so the walk does not take its scopes for the
   * render's.
   *
   * @param fileId - The document whose includes to follow.
   */
  readonly includesOf: (fileId: string) => IncludedFileReader;
}

/**
 * The attributes each document inherits, and the names its includers unset, in one walk of the
 * include tree; see {@link projectInheritedAttributes} for the rules.
 *
 * @param documents - Every AsciiDoc document in the project, with its resolved content.
 * @param mainFileId - The configured main file id, or null when none is set.
 * @param renderOptions - The attributes the project's render options set, which decide conditional
 *   regions as they do in the render (an `ifeval` on `{doctype}`); none by default.
 * @param intrinsics - What the renderer sets itself, which decides `ifdef::backend-…[]` regions; the
 *   HTML preview's by default.
 * @returns Both maps, empty when there is no main file or it is not among `documents`, and the reader
 *   of included files.
 */
export function projectInheritedScopes(
  documents: readonly ScannedDocument[],
  mainFileId: string | null,
  renderOptions: ReadonlyMap<string, string> = new Map(),
  intrinsics: ReadonlyMap<string, string> = RENDER_INTRINSIC_ATTRIBUTES,
): InheritedScopes {
  // What decides a conditional region before the documents set anything.
  const gating = renderGatingAttributes(intrinsics, renderOptions);
  const byId = new Map(documents.map((document) => [document.fileId, document]));
  const byPath = new Map(documents.map((document) => [document.path, document.fileId]));

  const readContent = (fileId: string): string | null => byId.get(fileId)?.content ?? null;
  const resolveInclude = (fromFileId: string, target: string): string | null => {
    const from = byId.get(fromFileId);
    if (!from) return null;
    // Asciidoctor includes no file for a target it reads as a URL (`ch:one.adoc`).
    if (readsAsUri(target)) return null;
    const sandboxed = resolveSandboxedPath(from.path, target);
    return sandboxed.ok ? (byPath.get(sandboxed.path) ?? null) : null;
  };

  // The walk of the file the render starts from counts its limits exactly; only another file's may not.
  const readerOf = (renderMayDropIncludes: boolean) => (fileId: string): IncludedFileReader => ({
    fileId,
    readContent,
    resolveInclude,
    seedAttributes: gating,
    renderMayDropIncludes: renderMayDropIncludes && fileId !== mainFileId,
  });
  // With no main file each document renders on its own, and its walk counts the render's limits as it does.
  if (mainFileId === null || !byId.has(mainFileId)) return { attributes: new Map(), unsets: new Map(), includesOf: readerOf(false) };

  const { inheritedAttributes, inheritedUnsets, withinIncludeLimits } = buildIncludeGraphWithInheritance(
    mainFileId,
    readContent,
    resolveInclude,
    gating,
  );
  return { attributes: inheritedAttributes, unsets: inheritedUnsets, includesOf: readerOf(!withinIncludeLimits) };
}
