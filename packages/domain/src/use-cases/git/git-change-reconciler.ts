import { randomUUID } from 'crypto';
import { restoreLineEndings, withUnixLineEndings } from '@asciidocollab/asciidoc-core';
import { FileNode } from '../../entities/file-node';
import { Document } from '../../entities/document';
import { Asset } from '../../entities/asset';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { DocumentId } from '../../value-objects/ids/document-id';
import { ContentId } from '../../value-objects/ids/content-id';
import { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { MimeType } from '../../value-objects/files/mime-type';
import { FileNodeType } from '../../value-objects/files/file-node-type';
import { FilePath } from '../../value-objects/files/file-path';
import { documentMimeType, isEditableTextContent, projectFileKind } from '../../value-objects/files/project-file-kind';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { DocumentRepository } from '../../ports/file-tree/document.repository';
import { AssetRepository } from '../../ports/file-tree/asset.repository';
import { ProjectFileStore } from '../../ports/storage/project-file-store';
import { CollaborationSessionRepository } from '../../ports/project/collaboration-session.repository';
import { CollaborativeContentReader } from '../../ports/storage/collaborative-content-reader';
import { CollaborativeContentWriter } from '../../ports/storage/collaborative-content-writer';
import { Logger } from '../../ports/observability/logger';
import { GitMergeFileChange } from '../../ports/git/git-command-runner';
import { DomainError } from '../../errors/domain-error';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { Result } from '../../types/result';
import { removeUnrecordedFile } from '../remove-unrecorded-file';

/**
 * How the reconciler responded to a merge change that did not line up with the project's `FileNode`
 * tree. Most values still land the pulled content (materialized fresh, or written into the node
 * already at the path) or are a benign no-op. The exceptions carry `applied: false`: they all DROP
 * the pulled bytes — nothing is written to disk — because no file could safely hold them.
 * `content_dropped_folder_occupies_path` and `content_dropped_file_occupies_ancestor_path` drop the
 * change because a folder sits on the leaf path, or a file sits on an ancestor path;
 * `content_dropped_binary_open_document` drops it because the target path is held by a document open
 * in the editor and the room's next writeback would clobber whatever was written there — the user
 * must close the document to recover the content.
 *
 * Two more carry `applied: false` without the bytes being lost, since git has them:
 * `content_dropped_unsupported_name` for a file whose name can not be represented here, and
 * `content_not_delivered` for one that still could not be landed when it was tried for the last time.
 * `entry_skipped_submodule` and `entry_skipped_symbolic_link` say the same of a submodule or symbolic
 * link, which a project's file tree can not hold at all.
 *
 * `removed_path_occupied_by_folder` is BENIGN and audit-only (`applied: true`), exactly like
 * `removed_missing_node`: a pulled removal targeted a path where a FOLDER (with children) sits locally,
 * so the removal was skipped rather than deleting the folder and everything under it. NOTHING is lost —
 * the local folder and its contents are preserved intact; the upstream removal simply could not be
 * propagated. Because it is `applied: true`, `buildGitDriftSummary` leaves `droppedCount` at 0 and
 * surfaces no user-facing "dropped/recover" warning for an otherwise-lossless pull.
 * `removal_skipped_edited_since` is lossless in the same way: somebody typed into the document after git
 * set to work, so the file stays, holding what they see, as an uncommitted change.
 */
export type GitReconcileAnomalyKind =
  | 'added_path_occupied'
  | 'modified_missing_node'
  | 'removed_missing_node'
  | 'removed_path_occupied_by_folder'
  | 'removal_skipped_edited_since'
  | 'renamed_source_missing_dest_exists'
  | 'renamed_source_missing'
  | 'content_dropped_folder_occupies_path'
  | 'content_dropped_file_occupies_ancestor_path'
  | 'content_dropped_binary_open_document'
  | 'content_dropped_unsupported_name'
  | 'content_not_delivered'
  | 'entry_skipped_submodule'
  | 'entry_skipped_symbolic_link';

/**
 * One drift anomaly the reconciler hit while landing a merge. Reported (not only logged) so the pull
 * flow can persist it to the audit log and surface a count to the user, who otherwise has no way to
 * know a pulled change was auto-repaired or — for the collision/drop cases — dropped.
 */
export interface GitReconcileAnomaly {
  /** Workspace-relative POSIX path (no leading slash) the anomaly concerns; the destination for a rename. */
  readonly path: string;
  /** Which drift was hit and how it was handled. */
  readonly kind: GitReconcileAnomalyKind;
  /**
   * Whether the pulled content survived. `true` for every kind that landed the content or was a
   * benign no-op; `false` for the kinds where it did not arrive in the project and the user has to do
   * something to recover it (see {@link GitReconcileAnomalyKind}).
   */
  readonly applied: boolean;
  /** A user-readable sentence describing what happened and what, if anything, was lost. */
  readonly message: string;
}

/**
 * Shapes reconciler anomalies for an audit-log `metadata` field: the total, a dropped-change count,
 * and the per-anomaly list (path, kind, whether the content survived, and the user-readable message).
 * Returns an empty object when there were none, so a caller can spread it into an existing metadata
 * object and add nothing on a clean apply. Centralized so every git use case that lands a change-set
 * records drift the same way.
 */
export function anomalyAuditMetadata(anomalies: readonly GitReconcileAnomaly[]): Record<string, unknown> {
  if (anomalies.length === 0) return {};
  return {
    total: anomalies.length,
    droppedCount: anomalies.filter((anomaly) => !anomaly.applied).length,
    anomalies: anomalies.map((anomaly) => ({
      path: anomaly.path,
      kind: anomaly.kind,
      applied: anomaly.applied,
      message: anomaly.message,
    })),
  };
}

/**
 * The git action a change-set comes from. It decides how a drift message is worded (a discard is never
 * called a pull) and which mismatches are expected rather than anomalous (see {@link GitChangeReconciler.apply}).
 */
export type GitLandingOperation = 'pull' | 'branch-switch' | 'conflict-resolution' | 'undo' | 'discard';

/** How a landing operation's drift messages start: before a change, and before a piece of content. */
interface LandingWords {
  /** Opens "… a change to …", "… a removal of …". */
  readonly verb: string;
  /** Opens "… content for …", "… file …". */
  readonly adjective: string;
}

const LANDING_WORDS: Readonly<Record<GitLandingOperation, LandingWords>> = {
  pull: { verb: 'Pulled', adjective: 'Pulled' },
  'branch-switch': { verb: 'The branch switch brought', adjective: 'Incoming' },
  'conflict-resolution': { verb: 'The resolved merge brought', adjective: 'Incoming' },
  undo: { verb: 'The undo brought', adjective: 'Restored' },
  discard: { verb: 'The discard brought', adjective: 'Restored' },
};

/**
 * Mismatches that are the normal case for an operation, so they are neither logged nor reported. A
 * discard brings back files whose deletion removed their node, and drops files git sees but the
 * project tree never had; both leave no matching node by definition.
 */
const EXPECTED_MISMATCHES: Readonly<Partial<Record<GitLandingOperation, readonly GitReconcileAnomalyKind[]>>> = {
  discard: ['modified_missing_node', 'removed_missing_node'],
};

/** Mismatches that only say that an earlier run of the same operation had landed the change already. */
const LANDED_BEFORE: ReadonlySet<GitReconcileAnomalyKind> = new Set<GitReconcileAnomalyKind>([
  'added_path_occupied',
  'modified_missing_node',
  'removed_missing_node',
  'renamed_source_missing_dest_exists',
  'renamed_source_missing',
]);

/** How a change-set is to be landed. */
export interface LandingOptions {
  /** True when an earlier run may have landed part of it, so that finding it landed is nothing to report. */
  readonly resumed?: boolean;
  /** True to finish no matter what: a change that can not be landed is reported instead of failing the rest. */
  readonly settleForLess?: boolean;
}

/** How many affected paths the one drift log line names; the counts cover the rest. */
const LOGGED_PATH_SAMPLE = 10;

/**
 * Collects the drift of one landing run: the anomalies reported to the caller, and one summary log
 * line for the whole run, so a change-set of a thousand mismatches never writes a thousand lines.
 */
class LandingDrift {
  /** Message openings for the operation being landed. */
  readonly words: LandingWords;
  /** The anomalies recorded so far, in order. */
  readonly anomalies: GitReconcileAnomaly[] = [];
  private readonly deferredDemotions: string[] = [];

  constructor(
    private readonly operation: GitLandingOperation,
    private readonly resumed: boolean,
  ) {
    this.words = LANDING_WORDS[operation];
  }

  /** Records an anomaly, unless it is an expected mismatch for this operation. */
  push(anomaly: GitReconcileAnomaly): void {
    if (EXPECTED_MISMATCHES[this.operation]?.includes(anomaly.kind)) return;
    if (this.resumed && LANDED_BEFORE.has(anomaly.kind)) return;
    this.anomalies.push(anomaly);
  }

  /** Notes an open document that is not a document's any more; it keeps its live row until closed. */
  deferDemotion(path: string): void {
    this.deferredDemotions.push(path);
  }

  /** Writes the run's one summary line; a run without drift writes nothing. */
  logSummary(projectId: ProjectId, logger: Logger | undefined): void {
    const paths = [...this.anomalies.map((anomaly) => anomaly.path), ...this.deferredDemotions];
    if (paths.length === 0) return;
    const countsByKind: Record<string, number> = {};
    for (const { kind } of this.anomalies) countsByKind[kind] = (countsByKind[kind] ?? 0) + 1;
    if (this.deferredDemotions.length > 0) countsByKind.open_document_demotion_deferred = this.deferredDemotions.length;
    logger?.warn('Git changes did not line up with the project file tree', {
      projectId: projectId.value,
      operation: this.operation,
      total: paths.length,
      droppedCount: this.anomalies.filter((anomaly) => !anomaly.applied).length,
      countsByKind,
      samplePaths: paths.slice(0, LOGGED_PATH_SAMPLE),
    });
  }
}

/** The content a change puts in a file, with what the file held when git set to work, if known. */
interface LandedContent {
  readonly content: Buffer;
  readonly mimeType: string;
  readonly base?: Buffer;
}

/** What the changes of one run share: where they go, and what has come of them so far. */
interface LandingRun {
  readonly projectId: ProjectId;
  readonly activeDocumentIds: Set<string>;
  readonly nodesByPath: Map<string, FileNode>;
  readonly changedPaths: string[];
  readonly drift: LandingDrift;
}

/** Whether the project can represent a file of that name. */
function canBeNamed(path: string): boolean {
  try {
    FilePath.create(toAbsolute(path));
    return true;
  } catch {
    return false;
  }
}

/** What a successful reconcile hands back: every workspace-relative path it touched, and any drift anomalies. */
export interface GitChangeReconcileResult {
  /** Workspace-relative POSIX paths (no leading slash) of every file this run created, changed, moved, or removed. */
  readonly changedPaths: readonly string[];
  /**
   * Drift anomalies surfaced while landing the change-set, in the order they occurred. Empty on a
   * clean apply. The run also logs one summary line; reporting them here lets the pull flow record them to the audit
   * log and surface a count to the user.
   */
  readonly anomalies: readonly GitReconcileAnomaly[];
}

/**
 * Lands a clean merge's file-change-set into a project: writes the merged bytes to the file store,
 * routes content for live-edited documents through the collaborative source of truth, and reconciles
 * the project's `FileNode`/`Document`/`Asset` rows to match.
 *
 * This is a standalone domain service — the pull flow (and later branch-switch / conflict-resolution
 * landing) hand it a change-set already produced by a clean git merge and let it apply the whole set.
 * It reuses the exact per-file construction the repository-import flow uses (id minting, path
 * normalization, the AsciiDoc/theme-versus-asset classification), so a file that arrives through a
 * pull is indistinguishable from one that arrived through the original import.
 *
 * Content landing is where the collaborative source of truth matters. The file store is only a
 * projection of a document's Yjs state: writing it directly is invisible to anyone editing the file
 * live and is silently reverted by the next Yjs writeback. That holds for a document with NO open room
 * too — its persisted Yjs state outranks the file when the room next opens, so the editor would show
 * the pre-landing text and its writeback would overwrite the landed file. So for every co-editable
 * document a change lands into, open room or not, the merged content is routed through
 * {@link CollaborativeContentWriter.replaceContent} (in addition to the projection write); every asset
 * gets the projection write alone. A newly materialized document needs no routing: it has a fresh Yjs
 * state id with no persisted state, so its first room seeds from the file. Which rooms are open is
 * read once, up front, via {@link CollaborationSessionRepository.findActiveDocumentIds} — never one
 * `isActive` call per change — and decides only what may land in a LIVE room (binary content and
 * demoting renames into an open room are refused).
 *
 * A merge change-set is expected to line up with the project's `FileNode` tree, but this service never
 * throws on drift: a pull must not half-apply and then crash, and landing the same
 * change-set again finishes what an earlier run left. A `modified`/`renamed` change whose node
 * is missing is materialized fresh at its target (as though it were `added`); a `removed` change whose
 * node is missing is a no-op. Each such anomaly is reported, the run logs one summary of them, and the
 * batch continues. For a discard, a change without a node is the expected case and reported nowhere.
 *
 * A git-sourced rename is applied exactly as received — the path/name change is reconciled directly
 * against the repositories and the store. No cross-file reference rewrite runs here: the reference
 * bodies in the merged content already came from the remote, so rewriting them locally would corrupt
 * what was pulled — that rewrite exists only for a user-initiated rename.
 */
export class GitChangeReconciler {
  /**
   * @param fileNodeRepo - Reads the current tree and writes created/moved/removed nodes.
   * @param documentRepo - Reads a file's document (to route live content) and writes/removes document rows.
   * @param assetRepo - Writes/removes the row for every non-document file.
   * @param fileStore - Holds the projected bytes every change writes, moves, or removes.
   * @param collaborationSessionRepo - Read once to learn which documents currently have an open room.
   * @param collaborativeContentWriter - Routes merged content into a document's Yjs source of truth, open room or not.
   * @param collaborativeContentReader - Tells whether a document about to be removed was typed into.
   * @param logger - Optional sink for drift anomalies that must stay visible without failing the batch.
   */
  constructor(
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly documentRepo: DocumentRepository,
    private readonly assetRepo: AssetRepository,
    private readonly fileStore: ProjectFileStore,
    private readonly collaborationSessionRepo: CollaborationSessionRepository,
    private readonly collaborativeContentWriter: CollaborativeContentWriter,
    private readonly collaborativeContentReader: CollaborativeContentReader,
    private readonly logger?: Logger,
  ) {}

  /**
   * Applies every change in `changes` to the project, in order.
   *
   * @param projectId - The project the change-set lands in.
   * @param changes - The clean-merge file changes to apply.
   * @param operation - The git action the changes come from; words the drift messages and decides
   *   which mismatches are expected.
   * @param options - Whether this picks up an earlier run, and whether it has to come to an end.
   * @returns The workspace-relative paths touched on success; a typed failure when routing merged
   *   content into a live document could not be delivered.
   */
  async apply(
    projectId: ProjectId,
    changes: readonly GitMergeFileChange[],
    operation: GitLandingOperation = 'pull',
    options: LandingOptions = {},
  ): Promise<Result<GitChangeReconcileResult, DomainError>> {
    const drift = new LandingDrift(operation, options.resumed === true);
    const landed = await this.landChanges(projectId, changes, drift, options);
    drift.logSummary(projectId, this.logger);
    return landed;
  }

  /** Lands every change in order, recording mismatches on `drift`. */
  private async landChanges(
    projectId: ProjectId,
    changes: readonly GitMergeFileChange[],
    drift: LandingDrift,
    options: LandingOptions,
  ): Promise<Result<GitChangeReconcileResult, DomainError>> {
    // A single working view of the tree, keyed by leading-slash absolute path, kept current as the
    // batch proceeds so a folder created for an early `added` is visible to a later change.
    const nodesByPath = new Map<string, FileNode>();
    for (const node of await this.fileNodeRepo.findByProjectId(projectId)) {
      nodesByPath.set(node.path.value, node);
    }

    // Which documents currently have an open collaboration room — read once, not per change.
    const activeDocumentIdList = await this.collaborationSessionRepo.findActiveDocumentIds(projectId);
    const activeDocumentIds = new Set(activeDocumentIdList.map((id) => id.value));

    const changedPaths: string[] = [];

    const landing: LandingRun = { projectId, activeDocumentIds, nodesByPath, changedPaths, drift };
    for (const change of changes) {
      const landed = await (options.settleForLess ? this.landOrReport(change, landing) : this.landChange(change, landing));
      if (!landed.success) return landed;
    }
    return { success: true, value: { changedPaths, anomalies: drift.anomalies } };
  }

  /**
   * Lands one change, and reports it as dropped when that fails, so that one file nothing can be done
   * about does not keep the whole project waiting.
   */
  private async landOrReport(change: GitMergeFileChange, landing: LandingRun): Promise<Result<void, DomainError>> {
    let reason: string | null = null;
    try {
      const landed = await this.landChange(change, landing);
      if (!landed.success) reason = landed.error.message;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (reason !== null) {
      const path = change.type === 'renamed' ? change.toPath : change.path;
      this.logger?.warn('A git change could not be landed and is reported as dropped', {
        projectId: landing.projectId.value,
        path,
        error: reason,
      });
      landing.drift.push({
        path,
        kind: 'content_not_delivered',
        applied: false,
        message: `${landing.drift.words.adjective} content for "${path}" could not be applied to the document; the repository has it. Discard the changes to this file to recover it.`,
      });
    }
    return { success: true, value: undefined };
  }

  /** Lands one change, recording mismatches. */
  private async landChange(
    change: GitMergeFileChange,
    { projectId, activeDocumentIds, nodesByPath, changedPaths, drift }: LandingRun,
  ): Promise<Result<void, DomainError>> {
    if (change.type === 'skipped') {
      return this.leaveOutEntry(change, { projectId, activeDocumentIds, nodesByPath, changedPaths, drift });
    }
    if (change.type !== 'removed' && !canBeNamed(change.type === 'renamed' ? change.toPath : change.path)) {
      return this.leaveOutUnnameable(change, { projectId, activeDocumentIds, nodesByPath, changedPaths, drift });
    }
    switch (change.type) {
      case 'added': {
        // Normally the path is new, but under FileNode/working-tree drift a node may already exist
        // there (e.g. a prior local add landed it). Land into that node rather than mint a duplicate
        // at the same path — the same destination-occupied guard the modified/renamed branches apply.
        const existing = nodesByPath.get(toAbsolute(change.path));
        if (existing) {
          // `landContent` is the single source of truth for the destination-occupied outcome: it
          // writes the bytes into an existing FILE (returning true), or — when a FOLDER occupies the
          // path, or the file is an OPEN collaborative document taking BINARY content — drops the
          // bytes and records the one accurate `applied: false` anomaly (returning false). Push
          // the optimistic "updated in place" `added_path_occupied` anomaly ONLY when the content was
          // actually applied; pushing it up front would double-count a dropped change and
          // pair it with a second, contradictory `applied` flag while the bytes never landed.
          const landed = await this.landContent(projectId, existing, change, activeDocumentIds, drift);
          if (!landed.success) return landed;
          if (landed.value) {
            drift.push({
              path: change.path,
              kind: 'added_path_occupied',
              applied: true,
              message: `${drift.words.verb} a new file "${change.path}", but that path already existed here; its content was updated in place.`,
            });
            changedPaths.push(change.path);
          }
        } else {
          const created = await this.materializeFile(projectId, change.path, change.content, change.mimeType, nodesByPath, drift);
          if (created) changedPaths.push(change.path);
        }
        break;
      }
      case 'modified': {
        const node = nodesByPath.get(toAbsolute(change.path));
        if (node) {
          const landed = await this.landContent(projectId, node, change, activeDocumentIds, drift);
          if (!landed.success) return landed;
          if (landed.value) changedPaths.push(change.path);
        } else {
          // The materialize can be dropped by an ancestor file/folder collision (it records its own
          // applied:false anomaly); only when it actually created the file is this a "created a new
          // file" repair, so the modified_missing_node anomaly is pushed on that outcome alone —
          // never paired with a contradictory collision anomaly for the same change.
          const created = await this.materializeFile(projectId, change.path, change.content, change.mimeType, nodesByPath, drift);
          if (created) {
            drift.push({
              path: change.path,
              kind: 'modified_missing_node',
              applied: true,
              message: `${drift.words.verb} a change to "${change.path}", which did not exist here; it was created as a new file.`,
            });
            changedPaths.push(change.path);
          }
        }
        break;
      }
      case 'removed': {
        const node = nodesByPath.get(toAbsolute(change.path));
        if (!node) {
          drift.push({
            path: change.path,
            kind: 'removed_missing_node',
            applied: true,
            message: `${drift.words.verb} a removal of "${change.path}", which was already gone here; nothing to remove.`,
          });
          break;
        }
        const removed = await this.removeFile(projectId, node, change.base, nodesByPath, drift);
        if (!removed.success) return removed;
        if (removed.value) changedPaths.push(change.path);
        break;
      }
      case 'renamed': {
        const node = nodesByPath.get(toAbsolute(change.fromPath));
        if (node) {
          const landed = await this.applyRename(projectId, node, change, activeDocumentIds, nodesByPath, drift);
          if (!landed.success) return landed;
          if (landed.value) changedPaths.push(change.toPath);
        } else {
          // The source node is gone (drift). The missing-source check keys on fromPath, but a node
          // may already exist at toPath (e.g. a prior local rename/add landed the destination) — so
          // materializing unconditionally would mint a SECOND FileNode at the same path. When the
          // destination is already occupied, land the content into that node instead of creating a
          // duplicate; only materialize when toPath is genuinely empty.
          const existingAtDestination = nodesByPath.get(toAbsolute(change.toPath));
          if (existingAtDestination) {
            // `landContent` is the single source of truth for the destination-occupied outcome: it
            // writes the bytes into an existing FILE (returning true), or — when a FOLDER occupies the
            // destination, or the file is an OPEN collaborative document taking BINARY content —
            // drops the bytes and records the one accurate `applied: false` anomaly (returning
            // false). Push the optimistic "updated in place" `renamed_source_missing_dest_exists`
            // anomaly ONLY when the content was actually applied; pushing it up front would
            // double-count a dropped change and pair it with a second, contradictory
            // `applied` flag while the bytes never landed.
            const landed = await this.landContent(projectId, existingAtDestination, change, activeDocumentIds, drift);
            if (!landed.success) return landed;
            if (landed.value) {
              drift.push({
                path: change.toPath,
                kind: 'renamed_source_missing_dest_exists',
                applied: true,
                message: `${drift.words.verb} a rename to "${change.toPath}", whose original was missing but whose destination already existed; its content was updated in place.`,
              });
              changedPaths.push(change.toPath);
            }
          } else {
            // As with the modified-missing branch, an ancestor collision can drop the materialize
            // (recording its own applied:false anomaly); push the renamed_source_missing repair only
            // when the file was actually created, so the change is never double-counted.
            const created = await this.materializeFile(projectId, change.toPath, change.content, change.mimeType, nodesByPath, drift);
            if (created) {
              drift.push({
                path: change.toPath,
                kind: 'renamed_source_missing',
                applied: true,
                message: `${drift.words.verb} a rename of "${change.fromPath}", which did not exist here; "${change.toPath}" was created as a new file.`,
              });
              changedPaths.push(change.toPath);
            }
          }
        }
        break;
      }
    }
    return { success: true, value: undefined };
  }

  /**
   * Leaves out a submodule or symbolic link, which the file tree can not hold. Where a file of the tree
   * stood at that path, git has already put the entry in its place, so the file leaves the tree while
   * what is on disk stays as git wrote it.
   */
  private async leaveOutEntry(
    change: Extract<GitMergeFileChange, { type: 'skipped' }>,
    { nodesByPath, changedPaths, drift }: LandingRun,
  ): Promise<Result<void, DomainError>> {
    const node = nodesByPath.get(toAbsolute(change.path));
    if (node?.type.value === 'file') {
      const document = await this.documentRepo.findByFileNodeId(node.id);
      if (document) await this.documentRepo.delete(document.id);
      await this.assetRepo.delete(node.id);
      await this.fileNodeRepo.delete(node.id);
      nodesByPath.delete(node.path.value);
      changedPaths.push(change.path);
    }
    const what = change.entry === 'submodule' ? 'a submodule' : 'a symbolic link';
    drift.push({
      path: change.path,
      kind: change.entry === 'submodule' ? 'entry_skipped_submodule' : 'entry_skipped_symbolic_link',
      applied: false,
      message: `${drift.words.adjective} "${change.path}" is ${what}, which a project can not hold; it is not shown here, and the repository keeps it.`,
    });
    return { success: true, value: undefined };
  }

  /**
   * Leaves out a file whose name the project can not represent. Failing instead would stop every other
   * change from arriving. Git keeps the file; what it was renamed from is gone, so that goes here too.
   */
  private async leaveOutUnnameable(
    change: Exclude<GitMergeFileChange, { type: 'removed' | 'skipped' }>,
    landing: LandingRun,
  ): Promise<Result<void, DomainError>> {
    const path = change.type === 'renamed' ? change.toPath : change.path;
    landing.drift.push({
      path,
      kind: 'content_dropped_unsupported_name',
      applied: false,
      message: `${landing.drift.words.adjective} file "${path}" is not shown because its name has characters that are not supported here; the repository still has it. Rename it in the repository to recover it.`,
    });
    return change.type === 'renamed'
      ? this.landChange({ type: 'removed', path: change.fromPath, base: change.base }, landing)
      : { success: true, value: undefined };
  }

  /**
   * Creates a fresh `FileNode` (and, on demand, its parent folder chain) for the file at `path`,
   * writes its bytes, and records it as a `Document` or an `Asset` by the rule every path that stores a
   * file applies ({@link projectFileKind}). Serves both `added` changes and the drift fallback for a `modified`/`renamed` change whose
   * node is missing.
   *
   * @returns `true` when the file was created; `false` when it was dropped because a file node
   *   occupies one of its ancestor paths (drift) — {@link ensureFolder} has already recorded the one
   *   accurate `content_dropped_file_occupies_ancestor_path` anomaly, so the caller must add none.
   */
  private async materializeFile(
    projectId: ProjectId,
    path: string,
    content: Buffer,
    mimeType: string,
    nodesByPath: Map<string, FileNode>,
    drift: LandingDrift,
  ): Promise<boolean> {
    const segments = path.split('/').filter((segment) => segment.length > 0);
    const fileName = segments.at(-1)!;
    const parentId = await this.ensureFolder(projectId, segments.slice(0, -1), nodesByPath, drift, path);
    if (parentId === null) return false;

    const fileNodeId = FileNodeId.create(randomUUID());
    const filePath = FilePath.create(`/${segments.join('/')}`);
    const node = new FileNode(fileNodeId, projectId, parentId, fileName, FileNodeType.create('file'), filePath);
    await this.fileNodeRepo.save(node);
    nodesByPath.set(filePath.value, node);

    await this.fileStore.write(projectId, filePath, content);

    await this.classify(path, fileNodeId, content, mimeType);
    return true;
  }

  /** Records a file that has neither yet as a `Document` or an `Asset`. */
  private async classify(path: string, fileNodeId: FileNodeId, content: Buffer, mimeType: string): Promise<void> {
    // Editable text becomes a co-editable Document; everything else an opaque Asset (Asset.id ==
    // FileNode.id, a 1:1 FK relationship) — the rule the import, the upload and the clone apply too.
    await (projectFileKind(path, content) === 'document'
      ? this.saveNewDocument(fileNodeId, mimeType)
      : this.assetRepo.save(new Asset(fileNodeId, MimeType.create(mimeType), BigInt(content.length))));
  }

  /** Records a new `Document` with fresh ids; the collaboration server seeds its state from the file. */
  private async saveNewDocument(fileNodeId: FileNodeId, mimeType: string): Promise<void> {
    await this.documentRepo.save(
      new Document(
        DocumentId.create(randomUUID()),
        fileNodeId,
        ContentId.create(randomUUID()),
        YjsStateId.create(randomUUID()),
        MimeType.create(documentMimeType(mimeType)),
      ),
    );
  }

  /**
   * Writes merged content for an existing file: to the file store, and — for a co-editable document,
   * whether or not its room is currently open — also into the collaborative source of truth, so open
   * editors see it and neither the next writeback nor the next room open (which prefers persisted Yjs
   * state over the file) can revert it. An asset gets the projection write alone. The file's row then
   * follows its new content ({@link reconcileRowClassification}): text that was an asset becomes a
   * document, and a document whose content became binary becomes an asset.
   *
   * Binary content targeting a path held by an OPEN document is the one case that writes NOTHING: the
   * room's own writeback owns that file and would clobber any bytes landed here on its next save, and
   * there is no mechanism that re-applies them once the room closes — so writing them would be a
   * pointless, misleading no-op. The change is dropped instead, with an actionable anomaly.
   *
   * What an open document holds beyond the content git worked from was typed while it was at work; the
   * collaborative source of truth keeps that, and writes it to the file again along with the change.
   *
   * @returns `true` when the content was landed; `false` when it was dropped — a folder occupies the
   *   path, or binary content targets a path an open document holds. The caller uses this to keep a
   *   dropped path out of `changedPaths`, which must list only files that actually changed.
   */
  private async landContent(
    projectId: ProjectId,
    node: FileNode,
    change: LandedContent,
    activeDocumentIds: Set<string>,
    drift: LandingDrift,
  ): Promise<Result<boolean, DomainError>> {
    const { content, base } = change;
    const gitPath = node.path.value.replace(/^\/+/, '');
    if (node.type.value !== 'file') {
      // Drift: a folder occupies the path a content change targets. Writing file bytes onto a folder
      // path would corrupt the tree, so skip the landing and warn rather than overwrite it — the same
      // never-throw-on-drift posture the missing-node branches take. Unlike those, this DROPS the
      // pulled bytes (they have nowhere safe to land), so it is reported with `applied: false`.
      drift.push({
        path: gitPath,
        kind: 'content_dropped_folder_occupies_path',
        applied: false,
        message: `${drift.words.adjective} content for "${gitPath}" could not be applied because a folder occupies that path; the change was dropped. Remove or rename the folder to recover the change.`,
      });
      return { success: true, value: false };
    }

    // Read the file's Document row ONCE: reused below both to decide the binary-into-open-document
    // drop and — when the change lands — to decide whether the content also routes through the
    // collaborative writer. A second, identical findByFileNodeId for the same node is exactly the
    // redundant read this single fetch exists to avoid.
    const document = await this.documentRepo.findByFileNodeId(node.id);
    if (document === null && (await this.assetRepo.findById(node.id)) === null) {
      // An earlier run was cut short between creating the file and recording what it is.
      await this.fileStore.write(projectId, node.path, content);
      await this.classify(gitPath, node.id, content, change.mimeType);
      return { success: true, value: true };
    }

    if (this.wouldDropBinaryIntoOpenDocument(content, document, activeDocumentIds)) {
      // Binary content cannot land in a path held by an OPEN live document: the room owns that file and
      // its next writeback would clobber any bytes written here, and nothing re-applies them once the
      // room closes. DROP the change — write nothing — and tell the user how to recover it.
      this.recordBinaryOpenDocumentDrop(drift, gitPath);
      return { success: true, value: false };
    }

    // Reached only when the change WILL apply: the projection write lands the bytes.
    await this.fileStore.write(projectId, node.path, content);

    // The row follows the content. A document minted here has no collaborative state yet, so the
    // collaboration server seeds it from the file just written; only a document that was already one
    // (kept, or kept open until its room closes) takes the content through the collaborative writer.
    const keptDocument = await this.reconcileRowClassification(
      gitPath,
      node.id,
      document,
      change,
      activeDocumentIds,
      drift,
    );

    // Every co-editable document is reconciled through the collaborative source of truth — open room or
    // not. A dormant document still has persisted Yjs state from its last session, and the collaboration
    // server loads that state in preference to the file when the room next opens; a projection-only
    // landing would reopen showing the pre-landing text, and the room's write-back would then overwrite
    // the landed file. Going through the server is also what makes this safe against a room opening
    // mid-landing: the server owns the single in-memory copy, so the replacement either loads the
    // dormant state itself or applies to the room that just opened — never one racing the other.
    // Binary content is never decoded into the text (an open document's binary case returned above).
    if (keptDocument && isEditableTextContent(content)) {
      const written = await this.collaborativeContentWriter.replaceContent(
        projectId,
        keptDocument.yjsStateId,
        content.toString('utf8'),
        base?.toString('utf8'),
      );
      if (!written.success) {
        return { success: false, error: new GitCommandFailedError(written.error.message) };
      }
    }

    return { success: true, value: true };
  }

  /**
   * Whether landing `content` would be DROPPED as `content_dropped_binary_open_document`: `document`
   * (the file's Document row, already looked up by the caller — `null` when it has none) is in an OPEN
   * collaboration room AND the content is not editable text ({@link isEditableTextContent}). The single
   * source of truth for that outcome, so {@link landContent} and the `renamed` branch decide it
   * identically.
   *
   * Takes the already-fetched `document` rather than a `fileNodeId` to look up itself: the caller reads
   * the Document row once and reuses it (in `landContent`, also for deciding whether to route content
   * through the collaborative writer), rather than this predicate re-reading it internally on every
   * call. For a rename, the caller passes the row fetched for the SOURCE node's id evaluated against the
   * DESTINATION's name/path, because {@link reconcileRowClassification} KEEPS the source's live Document
   * row in place at the destination — that kept row is the "open document at the destination"; it does
   * not assume a Document already exists there under a different id.
   */
  private wouldDropBinaryIntoOpenDocument(
    content: Buffer,
    document: Document | null,
    activeDocumentIds: Set<string>,
  ): boolean {
    // Only TEXT may be pushed into an open collaboration room. A document whose content turns binary
    // keeps its live Document row while the room is open (see reconcileRowClassification), so without
    // this guard binary bytes would be decoded as UTF-8 and written into every connected editor —
    // mojibake. Text is told from binary by the content, as the rule that makes a file a Document does.
    if (isEditableTextContent(content)) return false;
    return document !== null && activeDocumentIds.has(document.id.value);
  }

  /** Records the one truthful `content_dropped_binary_open_document` anomaly for `gitPath`. */
  private recordBinaryOpenDocumentDrop(drift: LandingDrift, gitPath: string): void {
    drift.push({
      path: gitPath,
      kind: 'content_dropped_binary_open_document',
      applied: false,
      message: `${drift.words.adjective} binary content for "${gitPath}" could not be applied because a document is open in the editor at that path; the change was dropped. Close the document to recover the content.`,
    });
  }

  /**
   * Applies a rename to an existing node: re-saves it (SAME id) at the destination path and name,
   * moves its stored bytes, then lands the merged content exactly as `modified` does. The repository's
   * own `move` only reparents, so the path/name change is applied by re-saving the entity.
   *
   * A demoting rename into an OPEN room (e.g. notes.adoc → logo.png with binary content) is decided
   * UP FRONT: because {@link reconcileRowClassification} keeps the source's live Document row at the
   * destination, {@link landContent} would drop the binary content there — but only after the node was
   * already re-saved and its bytes already moved, leaving the mutated tree disagreeing with an
   * `applied: false` result. So when the destination would drop, the rename is skipped WHOLE — nothing
   * is re-saved, moved, or reclassified — and the one truthful drop anomaly is recorded instead.
   */
  private async applyRename(
    projectId: ProjectId,
    node: FileNode,
    change: Extract<GitMergeFileChange, { type: 'renamed' }>,
    activeDocumentIds: Set<string>,
    nodesByPath: Map<string, FileNode>,
    drift: LandingDrift,
  ): Promise<Result<boolean, DomainError>> {
    const segments = change.toPath.split('/').filter((segment) => segment.length > 0);
    const newName = segments.at(-1)!;

    // Decide the binary-into-open-document drop BEFORE mutating anything (before ensureFolder can even
    // create a parent folder). Read this node's Document row because reconcileRowClassification KEEPS
    // its live Document row at the destination. If it would drop, skip the rename entirely so the
    // persisted tree and the reported result cannot disagree.
    const sourceDocument = await this.documentRepo.findByFileNodeId(node.id);
    if (this.wouldDropBinaryIntoOpenDocument(change.content, sourceDocument, activeDocumentIds)) {
      this.recordBinaryOpenDocumentDrop(drift, change.toPath);
      return { success: true, value: false };
    }

    const parentId = await this.ensureFolder(projectId, segments.slice(0, -1), nodesByPath, drift, change.toPath);
    // A file node on an ancestor of the destination cannot hold a child; ensureFolder has recorded the
    // one accurate applied:false collision anomaly, so drop the rename before mutating anything.
    if (parentId === null) return { success: true, value: false };
    const newPath = FilePath.create(`/${segments.join('/')}`);

    const movedNode = new FileNode(node.id, projectId, parentId, newName, node.type, newPath);
    await this.fileNodeRepo.save(movedNode);
    nodesByPath.delete(node.path.value);
    nodesByPath.set(newPath.value, movedNode);

    // Where the working tree is also the project's file store, git has renamed the file already.
    if ((await this.fileStore.read(projectId, node.path)) !== null) {
      const moved = await this.fileStore.move(projectId, node.path, newPath);
      if (!moved.success) return moved;
    }

    // A rename can change what the file is (notes.txt → logo.png, or new content that is no longer
    // text). The node keeps its id; landing the content makes its row follow, exactly as it does for a
    // modified file.
    return this.landContent(projectId, movedNode, change, activeDocumentIds, drift);
  }

  /**
   * Ensures the file node's persistence row matches what its path and new content now are
   * ({@link projectFileKind}): a co-editable `Document` for editable text, an opaque `Asset` otherwise —
   * the rule {@link materializeFile} applies. Swaps the row only when the kind actually changed, so a
   * change that keeps the kind touches nothing. This is also how a file stored as an asset by an older
   * rule becomes a document the next time a pull, switch or undo brings it.
   *
   * When the change would demote a Document whose collaboration room is currently open, the demotion is
   * skipped: deleting the live row would orphan the open editors — the next Yjs writeback would target a
   * deleted row. The live Document row is kept intact — so text content still lands into the open room,
   * while binary content was already dropped by {@link landContent}'s own guard — and the
   * reclassification is deferred until the room is closed, the same never-destroy-a-live-document
   * posture {@link landContent} takes with active documents.
   *
   * @returns The Document row that is still in place from before, whose collaborative state must take
   *   the new content; `null` when the file is an asset now or its Document was minted here.
   */
  private async reconcileRowClassification(
    gitPath: string,
    fileNodeId: FileNodeId,
    existingDocument: Document | null,
    change: LandedContent,
    activeDocumentIds: Set<string>,
    drift: LandingDrift,
  ): Promise<Document | null> {
    const shouldBeDocument = projectFileKind(gitPath, change.content) === 'document';
    if (!shouldBeDocument && existingDocument === null) {
      // Still an asset with new bytes: its record follows them, and the digest of the old bytes goes, so
      // the next read computes it and no version check passes against bytes that are gone.
      await this.assetRepo.replace(new Asset(fileNodeId, MimeType.create(change.mimeType), BigInt(change.content.length)));
      return null;
    }
    if (shouldBeDocument === (existingDocument !== null)) return existingDocument;

    if (existingDocument && activeDocumentIds.has(existingDocument.id.value)) {
      // The demotion target is a live document; keep its row so open editors are not orphaned.
      drift.deferDemotion(gitPath);
      return existingDocument;
    }

    if (existingDocument) {
      // Was a Document; it is not text any more. Remove the document row and record it as an Asset.
      await this.documentRepo.delete(existingDocument.id);
      await this.assetRepo.save(new Asset(fileNodeId, MimeType.create(change.mimeType), BigInt(change.content.length)));
    } else {
      // Was an Asset; it is editable text now. Remove the asset row (no-op if absent) and mint it.
      await this.assetRepo.delete(fileNodeId);
      await this.saveNewDocument(fileNodeId, change.mimeType);
    }
    return null;
  }

  /**
   * Removes an existing file: its document/asset row, its node, and its stored bytes.
   *
   * Under drift the pulled removal can target a path where a FOLDER (with children) now sits locally.
   * `FileNodeRepository.delete` is a bare row delete with no cascade, so deleting the folder would
   * orphan its children (their `parentId` would point at a deleted row) or throw on the foreign key —
   * either way breaking the never-throw-on-drift posture. So a non-file node is left untouched: the
   * removal is skipped, one benign `removed_path_occupied_by_folder` anomaly is recorded, and nothing
   * on disk changes.
   *
   * A document somebody typed into after git set to work stays as well: what they typed exists nowhere
   * else. Git has deleted the file by now, so it is written again with what the document holds.
   *
   * @returns `true` when the file was removed; `false` when the removal was skipped (anomaly already
   *   recorded), so the caller keeps the path out of `changedPaths`; a `GitCommandFailedError` when it
   *   could not be established whether the document was typed into.
   */
  private async removeFile(
    projectId: ProjectId,
    node: FileNode,
    base: Buffer | undefined,
    nodesByPath: Map<string, FileNode>,
    drift: LandingDrift,
  ): Promise<Result<boolean, DomainError>> {
    const gitPath = node.path.value.replace(/^\/+/, '');
    if (node.type.value !== 'file') {
      drift.push({
        path: gitPath,
        kind: 'removed_path_occupied_by_folder',
        applied: true,
        message: `${drift.words.verb} a removal of "${gitPath}", but a folder occupies that path locally; the removal was skipped to avoid deleting the folder and its contents.`,
      });
      return { success: true, value: false };
    }

    const document = await this.documentRepo.findByFileNodeId(node.id);
    if (document && base !== undefined) {
      const live = await this.collaborativeContentReader.readContent(projectId, document.yjsStateId);
      if (!live.success) return { success: false, error: new GitCommandFailedError(live.error.message) };
      const original = base.toString('utf8');
      if (live.value !== null && withUnixLineEndings(live.value) !== withUnixLineEndings(original)) {
        await this.fileStore.write(projectId, node.path, Buffer.from(restoreLineEndings(live.value, original), 'utf8'));
        drift.push({
          path: gitPath,
          kind: 'removal_skipped_edited_since',
          applied: true,
          message: `${drift.words.verb} a removal of "${gitPath}", but somebody edited it at the same moment; the file was kept with those edits.`,
        });
        return { success: true, value: false };
      }
    }
    if (document) await this.documentRepo.delete(document.id);
    // Safe when the node was never an asset — a delete of a missing row is a no-op.
    await this.assetRepo.delete(node.id);
    await this.fileNodeRepo.delete(node.id);
    // Git owns the working tree and has deleted the file by now, so there is rarely anything left to remove.
    await removeUnrecordedFile(this.fileStore, projectId, node.path, this.logger);
    nodesByPath.delete(node.path.value);
    return { success: true, value: true };
  }

  /**
   * Returns the id of the folder at `segments` under the project root, creating it — and every
   * ancestor it needs — on demand, and recording each created folder in the working view. Empty
   * `segments` resolves to the project root folder (path `/`).
   *
   * Two drift cases are guarded rather than assumed away. When a FILE node already occupies an
   * ancestor path, the pulled file cannot be parented under it without corrupting the tree, so the
   * change is DROPPED: one `content_dropped_file_occupies_ancestor_path` anomaly (`applied: false`) is
   * recorded and `null` is returned, propagated up so no node is created and the caller adds no anomaly
   * of its own. When empty `segments` finds no `/` node (root missing from the working view), the root
   * is resolved by its `null` parent instead of recursing on the unchanged empty list — which would
   * never terminate; a project with genuinely no root is corrupt and fails loudly.
   *
   * @returns The resolved/created folder id, or `null` when the change was dropped for an ancestor
   *   file/folder collision (anomaly already recorded).
   */
  private async ensureFolder(
    projectId: ProjectId,
    segments: readonly string[],
    nodesByPath: Map<string, FileNode>,
    drift: LandingDrift,
    targetPath: string,
  ): Promise<FileNodeId | null> {
    const path = `/${segments.join('/')}`;
    const existing = nodesByPath.get(path);
    if (existing) {
      if (existing.type.value !== 'folder') {
        // Drift: a FILE node sits on an ancestor path where a folder is needed. Parenting the pulled
        // file under a file would corrupt the tree, so drop the change — the same never-corrupt-the-tree
        // posture landContent takes when a folder occupies a leaf path — with one accurate applied:false
        // anomaly. Counts stay correct: callers push no anomaly of their own for a null (dropped) result.
        const ancestorPath = path.replace(/^\/+/, '');
        drift.push({
          path: ancestorPath,
          kind: 'content_dropped_file_occupies_ancestor_path',
          applied: false,
          message: `${drift.words.adjective} file "${targetPath}" could not be created because "${ancestorPath}" is a file, not a folder; the change was dropped. Remove or rename that file to recover the change.`,
        });
        return null;
      }
      return existing.id;
    }

    if (segments.length === 0) {
      // The project root ('/') is absent from the working view. Resolve it by its null parent rather
      // than recurse on the unchanged empty segment list (which would loop forever); a project with no
      // root at all is corrupt and cannot land a change, so fail with a clear domain error.
      for (const rootNode of nodesByPath.values()) {
        if (rootNode.parentId === null) return rootNode.id;
      }
      throw new GitCommandFailedError('Cannot land the pulled change: the project has no root folder.');
    }

    const parentId = await this.ensureFolder(projectId, segments.slice(0, -1), nodesByPath, drift, targetPath);
    if (parentId === null) return null;
    const folderId = FileNodeId.create(randomUUID());
    const name = segments.at(-1)!;
    const filePath = FilePath.create(path);
    const folder = new FileNode(folderId, projectId, parentId, name, FileNodeType.create('folder'), filePath);
    await this.fileNodeRepo.save(folder);
    nodesByPath.set(path, folder);
    return folderId;
  }
}

/** Turns a workspace-relative git path (no leading slash) into the leading-slash key the tree uses. */
function toAbsolute(path: string): string {
  return `/${path}`;
}
