import { randomUUID } from 'node:crypto';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { FileNode } from '../../entities/file-node';
import { ReviewComment } from '../../entities/review-comment';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import { BinaryVersionMismatchError } from '../../errors/content/binary-version-mismatch';
import { FileConflictError } from '../../errors/file-tree/file-conflict';
import type { Result } from '../../types/result';
import { Timestamps } from '../../value-objects/common/timestamps';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import { SUGGESTION_TEXT_MAX_BYTES } from '../../value-objects/review/suggestion-details';
import { currentDigest } from './agent-binary-writes';
import { isTextFilePath, isUploadPath, namedPath, nodeAt } from './agent-file-support';
import { agentPath, notFound, projectFile } from './agent-read-support';
import type { AgentReviewDependencies } from './agent-review-support';
import type { ProposedChange, SuggestionOrigin } from './draft-suggestions';

/** The prefix of a binary file's version, as agents name it. */
const SHA256_VERSION = 'sha256:';

/** A new text file an agent proposes. */
export interface ProposedNewFile {
  /** What to do. */
  readonly operation: 'CREATE_FILE';
  /** Where it goes, relative to the project's root. */
  readonly path: string;
  /** Its whole text. */
  readonly text: string;
  /** Why, when it needs a reason of its own. */
  readonly rationale: string | null;
}

/** A new binary file an agent proposes, from a file it staged. */
export interface ProposedNewBinary {
  /** What to do. */
  readonly operation: 'ADD_BINARY';
  /** Where it goes, relative to the project's root. */
  readonly path: string;
  /** The staged file whose bytes it brings. */
  readonly stagedAssetId: StagedAssetId;
  /** Why, when it needs a reason of its own. */
  readonly rationale: string | null;
}

/** New bytes an agent proposes for a binary file, from a file it staged. */
export interface ProposedBinaryReplacement {
  /** What to do. */
  readonly operation: 'REPLACE_BINARY';
  /** The binary file. */
  readonly fileNodeId: FileNodeId;
  /** The staged file whose bytes take the place of the file's. */
  readonly stagedAssetId: StagedAssetId;
  /** Lowercase hex digest of the bytes the agent last read: the version it replaces. */
  readonly baseSha256: string;
  /** Why, when it needs a reason of its own. */
  readonly rationale: string | null;
}

/** A change of a whole file an agent proposes. */
export type ProposedFileChange = ProposedNewFile | ProposedNewBinary | ProposedBinaryReplacement;

/** Any change a proposal holds: of a passage of text, or of a whole file. */
export type ProposalChange = ProposedChange | ProposedFileChange;

/** A proposed change of a whole file with what it names. */
export interface TargetedFileChange {
  /** Its position in the request. */
  readonly index: number;
  /** The change. */
  readonly change: ProposedFileChange;
  /** The path it creates or replaces, without a leading slash. */
  readonly path: string;
  /** The file a replacement names; null for a new file. */
  readonly file: FileNode | null;
}

/** Why changes of whole files cannot become suggestions, besides a missing file. */
export type FileDraftError = AgentRefusedError | ValidationError | FileConflictError | BinaryVersionMismatchError;

/**
 * Tells a change of a whole file apart from a change of text.
 *
 * @param change - A change of the proposal.
 * @returns True for a new or replaced file.
 */
export function isProposedFileChange(change: ProposalChange): change is ProposedFileChange {
  return change.operation === 'CREATE_FILE' || change.operation === 'ADD_BINARY' || change.operation === 'REPLACE_BINARY';
}

/**
 * Finds what each change of a whole file names, before anything is authorized: the paths the authorizer is
 * asked about.
 *
 * @param dependencies - The file tree.
 * @param projectId - The project the request names.
 * @param changes - The changes with their positions in the request.
 * @returns The changes with their paths; null when a replaced file is missing; or why a path is no path.
 * @throws {Error} Only on a storage failure.
 */
export async function targetFileChanges(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes'>,
  projectId: ProjectId,
  changes: readonly { readonly index: number; readonly change: ProposedFileChange }[],
): Promise<Result<TargetedFileChange[] | null, ValidationError>> {
  const targets: TargetedFileChange[] = [];
  for (const { index, change } of changes) {
    if (change.operation === 'REPLACE_BINARY') {
      const file = await projectFile(dependencies, projectId, change.fileNodeId);
      if (file === null) return { success: true, value: null };
      targets.push({ index, change, path: agentPath(file), file });
      continue;
    }
    const named = namedPath(change.path);
    if (!named.success) return named;
    targets.push({ index, change, path: named.value.relative, file: null });
  }
  return { success: true, value: targets };
}

/**
 * Checks what can be checked of changes of whole files without the file tree: the format a path may have,
 * the size of a new text, and that no path, file or staged file is named twice.
 *
 * @param targets - The changes with their paths.
 * @returns What is wrong, or null.
 */
export function fileChangesProblem(targets: readonly TargetedFileChange[]): string | null {
  const paths = new Set<string>();
  const staged = new Set<string>();
  for (const { change, path } of targets) {
    if (change.operation === 'CREATE_FILE') {
      if (!isTextFilePath(path)) return 'A file of this format is uploaded, not created as text';
      if (Buffer.byteLength(change.text, 'utf8') > SUGGESTION_TEXT_MAX_BYTES) return 'A suggestion text must not exceed 256 KiB';
    } else {
      if (change.operation === 'ADD_BINARY' && !isUploadPath(path)) return 'A file a browser runs as a page is not uploaded';
      if (staged.has(change.stagedAssetId.value)) return 'A staged file is used once in a proposal';
      staged.add(change.stagedAssetId.value);
    }
    if (paths.has(path)) return 'Two changes of a proposal name the same file';
    paths.add(path);
  }
  return null;
}

/** Checks one change against the file tree and the agent's staged files. */
async function checkFileChange(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes' | 'assets' | 'fileStore' | 'stagedAssets'>,
  grant: AgentGrant,
  projectId: ProjectId,
  { change, file }: TargetedFileChange,
): Promise<Result<void, FileDraftError>> {
  if (change.operation !== 'CREATE_FILE') {
    const staged = await dependencies.stagedAssets.findById(projectId, change.stagedAssetId);
    if (staged === null || !staged.grantId.equals(grant.id)) return notFound();
  }
  if (change.operation === 'REPLACE_BINARY') {
    if (file === null) return notFound();
    if ((await dependencies.assets.findById(file.id)) === null) return { success: false, error: new ValidationError('A text file is changed with edits, not replaced') };
    const current = await currentDigest(dependencies, file);
    if (current === null) return notFound();
    if (current !== change.baseSha256) return { success: false, error: new BinaryVersionMismatchError(`${SHA256_VERSION}${current}`) };
    return { success: true, value: undefined };
  }
  const named = namedPath(change.path);
  if (!named.success) return named;
  const folder = await nodeAt(dependencies, projectId, named.value.folder);
  if (folder?.type.value !== 'folder') return notFound();
  const taken = await nodeAt(dependencies, projectId, named.value.path.value);
  if (taken !== null) return { success: false, error: new FileConflictError('A file already exists at that path', taken.id.value) };
  return { success: true, value: undefined };
}

/**
 * Turns changes of whole files into suggestions, once each is checked: a new file's folder exists and its
 * path is free, a replaced file is binary and still has the bytes the agent read, and every staged file is
 * this agent's, in this project. Nothing comes of them unless all fit.
 *
 * @param dependencies - The file tree, binary files' digests and the staged files.
 * @param grant - The grant that proposes, as the authorizer allowed it.
 * @param projectId - The project the request names.
 * @param targets - The changes with their paths.
 * @param drafting - Who the suggestions come from, and when they are made.
 * @param drafting.origin - Who the suggestions come from and what they answer.
 * @param drafting.now - When they are made.
 * @returns One suggestion per change, not stored yet; or why one does not fit.
 * @throws {Error} Only on a storage failure.
 */
export async function draftFileSuggestions(
  dependencies: Pick<AgentReviewDependencies, 'fileNodes' | 'assets' | 'fileStore' | 'stagedAssets'>,
  grant: AgentGrant,
  projectId: ProjectId,
  targets: readonly TargetedFileChange[],
  { origin, now }: { readonly origin: SuggestionOrigin; readonly now: Date },
): Promise<Result<ReviewComment[], FileDraftError>> {
  const suggestions: ReviewComment[] = [];
  for (const target of targets) {
    const checked = await checkFileChange(dependencies, grant, projectId, target);
    if (!checked.success) return checked;
    suggestions.push(fileSuggestionOf(target, projectId, origin, now));
  }
  return { success: true, value: suggestions };
}

/** Builds the stored suggestion of one change of a whole file. */
function fileSuggestionOf({ change, path }: TargetedFileChange, projectId: ProjectId, origin: SuggestionOrigin, now: Date): ReviewComment {
  return new ReviewComment(
    ReviewCommentId.create(randomUUID()),
    projectId,
    null,
    null,
    'suggestion',
    change.rationale ?? '',
    origin.authorId,
    null,
    null,
    null,
    null,
    null,
    null,
    new Timestamps(now, now),
    {
      operation: change.operation,
      text: change.operation === 'CREATE_FILE' ? change.text : null,
      assetId: change.operation === 'CREATE_FILE' ? null : change.stagedAssetId.value,
      targetPath: change.operation === 'REPLACE_BINARY' ? null : path,
      targetFileNodeId: change.operation === 'REPLACE_BINARY' ? change.fileNodeId : null,
      baseAssetSha256: change.operation === 'REPLACE_BINARY' ? change.baseSha256 : null,
      outcome: 'OPEN',
      rejectReason: null,
      proposalId: origin.proposalId,
      grantId: origin.grantId,
      answersThreadId: origin.answersThreadId,
      requestedById: origin.requestedById,
    },
  );
}
