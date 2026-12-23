import { createHash } from 'node:crypto';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import {
  agentPath,
  authorizeRead,
  notFound,
  projectFile,
  readLiveText,
  reportActivity,
  settleRead,
  untrusted,
  type AgentReadDependencies,
  type AgentReadRequest,
  type UntrustedText,
} from './agent-read-support';

/** A 1-based, inclusive range of lines. */
export interface LineRange {
  /** First line, from 1. */
  readonly from: number;
  /** Last line, inclusive. */
  readonly to: number;
}

/** A text file's lines, as stored live, with the version they are at. */
export interface AgentTextFile {
  /** Distinguishes text from bytes. */
  readonly kind: 'text';
  /** The file. */
  readonly id: FileNodeId;
  /** Project-relative path. */
  readonly path: string;
  /** The stored media type. */
  readonly mediaType: string;
  /** The version covering exactly the whole text, which only increases. */
  readonly version: number;
  /** The lines returned, with `\n` endings, marked as data. */
  readonly text: UntrustedText;
  /** Which lines were returned and how many the file has. */
  readonly lines: { readonly from: number; readonly to: number; readonly total: number };
  /**
   * The entity tag of exactly what was returned: the version for the whole text, the version with the lines
   * (`<version>;lines=<from>-<to>`) for part of it, so a tag of some lines never stands for others.
   */
  readonly tag: string;
  /** Whether the agent already holds this tag, so nothing needs sending; such a read is never counted as seen. */
  readonly unchanged: boolean;
}

/** A binary file's bytes with their stored metadata. */
export interface AgentBinaryFile {
  /** Distinguishes bytes from text. */
  readonly kind: 'binary';
  /** The file. */
  readonly id: FileNodeId;
  /** Project-relative path. */
  readonly path: string;
  /** The stored media type, served as is. */
  readonly mediaType: string;
  /** Byte size. */
  readonly size: number;
  /** Lowercase hex digest of the bytes; also the file's version. */
  readonly sha256: string;
  /** The bytes. */
  readonly bytes: Buffer;
}

/** What reading a file returns. */
export type AgentFile = AgentTextFile | AgentBinaryFile;

/** Why a file read fails. */
export type ReadAgentFileError = AgentRefusedError | ValidationError | CollaborativeDocumentUnavailableError;

/** The read: which file and, for text, which lines. */
export interface ReadAgentFileInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file named by the request. */
  readonly fileNodeId: FileNodeId;
  /** The lines wanted; the whole file when omitted. */
  readonly lines?: LineRange;
  /** Entity tags the agent says it holds, unquoted (`*` holds any), for a conditional read of text. */
  readonly held?: readonly string[];
}

/**
 * Reports the limit a read went over, with the advice that fits the file kind.
 *
 * @param limit - The instance's read limit in bytes.
 * @param kind - Whether the file is text, which can be read by line range.
 * @returns The `limit` refusal.
 */
function overLimit(limit: number, kind: 'text' | 'binary'): AgentRefusedError {
  const advice = kind === 'text' ? ' Ask for fewer lines.' : '';
  return new AgentRefusedError(AgentRefusal.create('limit', `The file is larger than the read limit of ${limit} bytes.${advice}`));
}

/**
 * Cuts the requested lines out of a text.
 *
 * @param text - The whole text, `\n`-separated.
 * @param range - The lines wanted, or undefined for all.
 * @returns The selected text and range, or a validation error for a range that starts past the end.
 */
function selectLines(
  text: string,
  range: LineRange | undefined,
): Result<{ text: string; from: number; to: number; total: number }, ValidationError> {
  const lines = text.split('\n');
  const total = lines.length;
  if (range === undefined) return { success: true, value: { text, from: 1, to: total, total } };
  if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 1 || range.to < range.from) {
    return { success: false, error: new ValidationError('A line range runs from a first line of 1 or more to a last line not before it.') };
  }
  if (range.from > total) {
    return { success: false, error: new ValidationError(`The file has ${total} lines.`) };
  }
  const to = Math.min(range.to, total);
  return { success: true, value: { text: lines.slice(range.from - 1, to).join('\n'), from: range.from, to, total } };
}

/**
 * Reads one file for an agent: a text file's live lines with their version, or a binary's bytes with
 * the stored type, size and digest (computed and saved on this read when no writer stored it).
 */
export class ReadAgentFileUseCase {
  /**
   * @param dependencies - The stores and services agent reads use.
   */
  constructor(private readonly dependencies: AgentReadDependencies) {}

  /**
   * Authorizes the path, reads the file, reports the use to collab and records the read.
   *
   * @param request - The grant and request origin.
   * @param input - The project, file and optional line range.
   * @returns The file, or a refusal (not found for a missing or out-of-grant file, `limit` over the read
   *   limit), a validation error for a bad line range, or unavailable when collab cannot answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: ReadAgentFileInput): Promise<Result<AgentFile, ReadAgentFileError>> {
    const file = await projectFile(this.dependencies, input.projectId, input.fileNodeId);
    if (file === null) {
      const refusal = await authorizeRead(this.dependencies, request, input.projectId, 'files:read', []);
      return refusal.success ? notFound() : refusal;
    }
    const path = agentPath(file);
    const allowed = await authorizeRead(this.dependencies, request, input.projectId, 'files:read', [path]);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const { readMaxBytes } = await this.dependencies.settings.defaults();

    const document = await this.dependencies.documents.findByFileNodeId(file.id);
    let result: AgentFile;
    if (document === null) {
      const asset = await this.dependencies.assets.findById(file.id);
      if (asset === null) return notFound();
      if (asset.sizeBytes > BigInt(readMaxBytes)) return { success: false, error: overLimit(readMaxBytes, 'binary') };
      const bytes = await this.dependencies.fileStore.read(input.projectId, file.path);
      if (bytes === null) return notFound();
      let sha256 = asset.sha256;
      if (sha256 === null) {
        sha256 = createHash('sha256').update(bytes).digest('hex');
        await this.dependencies.assets.recordSha256(asset, sha256);
      }
      result = { kind: 'binary', id: file.id, path, mediaType: asset.mimeType.value, size: bytes.length, sha256, bytes };
    } else {
      const live = await readLiveText(this.dependencies, input.projectId, document);
      if (!live.success) return live;
      const selected = selectLines(live.value.text, input.lines);
      if (!selected.success) {
        // A malformed range is still an authorized request, though nothing of the file was read.
        await reportActivity(this.dependencies, grant, input.projectId, null);
        return selected;
      }
      if (Buffer.byteLength(selected.value.text, 'utf8') > readMaxBytes) {
        return { success: false, error: overLimit(readMaxBytes, 'text') };
      }
      const whole = selected.value.from === 1 && selected.value.to === selected.value.total;
      const tag = whole ? `${live.value.version}` : `${live.value.version};lines=${selected.value.from}-${selected.value.to}`;
      result = {
        kind: 'text',
        id: file.id,
        path,
        mediaType: document.mimeType.value,
        version: live.value.version,
        text: untrusted(selected.value.text),
        lines: { from: selected.value.from, to: selected.value.to, total: selected.value.total },
        tag,
        unchanged: (input.held ?? []).some((held) => held === '*' || held === tag),
      };
    }
    // Seen means the whole text was sent; an unchanged answer sends nothing.
    if (result.kind === 'text' && !result.unchanged && result.lines.from === 1 && result.lines.to === result.lines.total) {
      await this.dependencies.sessions.markSeen(grant.id, file.id, result.version, this.dependencies.clock.now());
    }
    await settleRead(this.dependencies, request, grant, {
      projectId: input.projectId,
      file,
      operation: 'file',
      details: { fileNodeId: file.id.value, path },
    });
    return { success: true, value: result };
  }
}
