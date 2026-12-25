import { extractSymbols, realSectionTitles } from '@asciidocollab/asciidoc-core';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { Result } from '../../types/result';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import {
  agentPath,
  authorizeRead,
  notFound,
  projectFile,
  readLiveText,
  settleRead,
  untrusted,
  type AgentReadDependencies,
  type AgentReadRequest,
  type UntrustedText,
} from './agent-read-support';

/** One section of a file, with the lines it spans. */
export interface OutlineSection {
  /** The section's id as the renderer generates it, or null when ids are switched off above it. */
  readonly id: string | null;
  /** Heading level: 0 for the document title, 1 for `==`, `##` or a title underlined with `-`, up to 5. */
  readonly level: number;
  /** The heading's title, marked as data. */
  readonly title: UntrustedText;
  /** Line range from the heading to the line before the next heading at the same or a higher level. */
  readonly lines: { readonly from: number; readonly to: number };
}

/** A text file's sections at one version. */
export interface FileOutline {
  /** The file. */
  readonly id: FileNodeId;
  /** Project-relative path. */
  readonly path: string;
  /** The version the outline was taken at. */
  readonly version: number;
  /** The sections, in document order. */
  readonly sections: readonly OutlineSection[];
}

/** Why an outline cannot be given. */
export type GetFileOutlineError = AgentRefusedError | CollaborativeDocumentUnavailableError;

/** The nearest line where a heading at a level or above it starts. */
function endBefore(nextAtLevel: readonly number[], level: number): number {
  let nearest = nextAtLevel[level];
  for (let above = 0; above < level; above += 1) nearest = Math.min(nearest, nextAtLevel[above]);
  return nearest;
}

/**
 * Lists the real section headings of a text, with their ids and line spans. Only the file's own
 * headings count: included files are not followed, so the outline never reaches past the grant.
 *
 * @param fileId - Identifies the file for the symbol extractor.
 * @param text - The file's text with `\n` endings.
 * @returns The sections in document order.
 */
export function outlineOf(fileId: string, text: string): OutlineSection[] {
  const ids = new Map<number, string>();
  for (const symbol of extractSymbols(fileId, text)) {
    if (symbol.kind === 'section') ids.set(symbol.range.from, symbol.name);
  }
  const titles = realSectionTitles(text);
  const lines = text.split('\n');
  const found: { id: string | null; level: number; title: string; line: number }[] = [];
  // A title may start inside its line, in the brackets of a conditional that holds it.
  let line = 1;
  let nextLine = lines[0].length + 1;
  for (const [offset, title] of titles) {
    while (nextLine <= offset) {
      nextLine += lines[line].length + 1;
      line += 1;
    }
    found.push({ id: ids.get(offset) ?? null, level: title.level, title: title.text, line });
  }
  // Last heading first: where the nearest later heading at each level starts.
  const nextAtLevel: number[] = Array.from({ length: 6 }, () => lines.length + 1);
  const sections: OutlineSection[] = [];
  for (const heading of found.toReversed()) {
    sections.push({
      id: heading.id,
      level: heading.level,
      title: untrusted(heading.title),
      lines: { from: heading.line, to: endBefore(nextAtLevel, heading.level) - 1 },
    });
    nextAtLevel[heading.level] = heading.line;
  }
  return sections.toReversed();
}

/** Gives an agent a text file's sections, with ids and line ranges, at the file's current version. */
export class GetFileOutlineUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Authorizes the path, reads the live text and lists its sections.
   *
   * @param request - The grant and request origin.
   * @param projectId - The project named by the request.
   * @param fileNodeId - The file named by the request.
   * @returns The outline; not found for a missing, out-of-grant or binary file; unavailable when collab
   *   cannot answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    request: AgentReadRequest,
    projectId: ProjectId,
    fileNodeId: FileNodeId,
  ): Promise<Result<FileOutline, GetFileOutlineError>> {
    const file = await projectFile(this.dependencies, projectId, fileNodeId);
    if (file === null) {
      const refusal = await authorizeRead(this.dependencies, request, projectId, 'files:read', []);
      return refusal.success ? notFound() : refusal;
    }
    const path = agentPath(file);
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', [path]);
    if (!allowed.success) return allowed;
    const document = await this.dependencies.documents.findByFileNodeId(file.id);
    if (document === null) return notFound();
    const live = await readLiveText(this.dependencies, projectId, document);
    if (!live.success) return live;
    await settleRead(this.dependencies, request, allowed.value.grant, {
      projectId,
      file,
      operation: 'outline',
      details: { fileNodeId: file.id.value, path },
    });
    return {
      success: true,
      value: { id: file.id, path, version: live.value.version, sections: outlineOf(file.id.value, live.value.text) },
    };
  }
}
