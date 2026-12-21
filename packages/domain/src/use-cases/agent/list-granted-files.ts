import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { Result } from '../../types/result';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentPath, authorizeRead, settleRead, type AgentReadDependencies, type AgentReadRequest } from './agent-read-support';
import { AGENT_PAGE_MAX, type AgentPageRequest } from './list-granted-projects';

/**
 * A file as an agent sees it in a listing. A text file's size and version come from reading it, so a
 * listing leaves them out rather than read every document; a binary's come from its stored metadata.
 */
export interface GrantedFile {
  /** The file. */
  readonly id: FileNodeId;
  /** Project-relative path, without a leading slash. */
  readonly path: string;
  /** Whether the file is a live text document or stored bytes. */
  readonly kind: 'text' | 'binary';
  /** The stored media type. */
  readonly mediaType: string;
  /** Byte size of a binary; null for text. */
  readonly size: number | null;
  /** A binary's `sha256:<hex>` version when known; null for text and for a binary not yet digested. */
  readonly version: string | null;
}

/** One page of files, ordered by path. */
export interface GrantedFilePage {
  /** The files on this page. */
  readonly items: readonly GrantedFile[];
  /** The path after which the next page starts, or null on the last page. */
  readonly next: string | null;
}

/** Lists a project's files that the grant's path patterns let the agent see. */
export class ListGrantedFilesUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Lists one page of the project's visible files.
   *
   * @param request - The grant and request origin.
   * @param projectId - The project listed.
   * @param page - The last path of the previous page and the page size.
   * @returns The page, or the refusal (not found for a missing or out-of-grant project).
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    request: AgentReadRequest,
    projectId: ProjectId,
    page: AgentPageRequest,
  ): Promise<Result<GrantedFilePage, AgentRefusedError>> {
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', []);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const limit = Math.max(1, Math.min(page.limit, AGENT_PAGE_MAX));
    const nodes = await this.dependencies.fileNodes.findByProjectId(projectId);
    const visible = nodes
      .filter((node) => node.type.value === 'file')
      .map((node) => ({ node, path: agentPath(node) }))
      .filter(({ path }) => pathAllowedByPatterns(grant.pathPatterns, path))
      .filter(({ path }) => page.after === null || path > page.after)
      .toSorted((a, b) => (a.path < b.path ? -1 : 1));
    const slice = visible.slice(0, limit);
    const stored = await this.dependencies.assets.findByIds(slice.map(({ node }) => node.id));
    const assets = new Map(stored.map((asset) => [asset.id.value, asset]));
    const items: GrantedFile[] = [];
    for (const { node, path } of slice) {
      const asset = assets.get(node.id.value);
      if (asset === undefined) {
        const document = await this.dependencies.documents.findByFileNodeId(node.id);
        items.push({ id: node.id, path, kind: 'text', mediaType: document?.mimeType.value ?? 'text/plain', size: null, version: null });
      } else {
        items.push({
          id: node.id,
          path,
          kind: 'binary',
          mediaType: asset.mimeType.value,
          size: Number(asset.sizeBytes),
          version: asset.sha256 === null ? null : `sha256:${asset.sha256}`,
        });
      }
    }
    const next = visible.length > limit ? (slice.at(-1)?.path ?? null) : null;
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'files', details: { count: items.length } });
    return { success: true, value: { items, next } };
  }
}
