import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { AuditLog } from '../../entities/audit-log';
import type { Document } from '../../entities/document';
import type { FileNode } from '../../entities/file-node';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import { BaseVersionRequiredError } from '../../errors/content/base-version-required';
import { EditConflictError, type EditConflict } from '../../errors/content/edit-conflict';
import { StaleVersionError } from '../../errors/content/stale-version';
import type { GitOperationInProgressError } from '../../errors/git/git-operation-in-progress';
import type { AgentEditIntentRepository } from '../../ports/agent/agent-edit-intent.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type {
  AnchoredEditOutcome,
  ApplyAnchoredEditsResult,
  CollaborativeWriteError,
  EditAnchor,
} from '../../ports/storage/collaborative-document-service';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { GitWriteGuard } from '../../services/git-write-guard';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import type { AuditLogId } from '../../value-objects/ids/audit-log-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { auditEntryOf } from '../audit-recording';
import { agentEditRecord, agentNameOf, appliedRanges, settleAgentEdit, type AgentEditSettlement } from './agent-edit-support';
import {
  agentPath,
  discloseConflicts,
  notFound,
  projectFile,
  reportActivity,
  type AgentReadDependencies,
  type AgentReadRequest,
} from './agent-read-support';
import type { ConsumeAgentQuotaUseCase } from './consume-agent-quota';
import type { CreatePendingAction } from './create-pending-action';
import { editEffects } from './edit-effects';
import { heldEditPayload } from './held-edit-payload';

/** The stores and services an agent's direct edit touches. */
export interface AgentEditDependencies extends AgentReadDependencies, Pick<AgentEditSettlement, 'markers'> {
  /** The agent's name, for the document's history, the mark and the audit. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Counts each batch that applied against the day. */
  readonly consumeQuota: Pick<ConsumeAgentQuotaUseCase, 'charge'>;
  /** Keeps a batch a person must approve. */
  readonly createPendingAction: Pick<CreatePendingAction, 'execute'>;
  /** Keeps what to record of an edit that nobody comes back to settle. */
  readonly intents: Pick<AgentEditIntentRepository, 'begin' | 'settle'>;
  /** Keeps the edit and git's own changes to the files apart. */
  readonly gitWriteGuard: Pick<GitWriteGuard, 'during'>;
  /** How long the live side may take, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** One change to a text file. */
export interface AgentFileChange {
  /** Where, in the version the agent read. */
  readonly anchor: EditAnchor;
  /** The text the agent read there. */
  readonly expected: string;
  /** The text to put there. */
  readonly replacement: string;
}

/** A batch of changes to one text file. */
export interface AgentEditInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The file. */
  readonly fileNodeId: FileNodeId;
  /** The version the agent read, or null when the request names none. */
  readonly baseVersion: number | null;
  /** `atomic`: all changes or none; `partial`: every change that still fits. */
  readonly mode: 'atomic' | 'partial';
  /** The changes. */
  readonly edits: readonly AgentFileChange[];
}

/** What became of a batch that was not refused. */
export type AgentEditResult =
  | {
      /** It is in the document. */
      readonly kind: 'applied';
      /** The file's version now. */
      readonly version: number;
      /** Positions of the changes that were made, or whose text was there already. */
      readonly applied: readonly number[];
      /** The changes that did not fit; empty unless the agent asked for those that do. */
      readonly conflicts: readonly EditConflict[];
    }
  | {
      /** It waits for a person's approval; the document is as it was. */
      readonly kind: 'pending';
      /** What the person decides about. */
      readonly pendingActionId: PendingActionId;
      /** The changes that did not fit and are not part of it. */
      readonly conflicts: readonly EditConflict[];
    };

/** Why a batch changed nothing, or why nobody can tell. */
export type AgentEditError =
  | AgentRefusedError
  | ValidationError
  | BaseVersionRequiredError
  | StaleVersionError
  | EditConflictError
  | GitOperationInProgressError
  | CollaborativeWriteError;

/** A text file of the project with its live document. */
interface TextFile {
  readonly file: FileNode;
  readonly document: Document;
}

/** What the live side answered, and the access it was asked with. */
interface Attempt {
  /** Names the edit until it is settled. */
  readonly intent: AuditLogId;
  readonly allowed: AgentAuthorizationAllowed;
  /** Whether the batch waits for a person's approval, whatever it removes. */
  readonly forApproval: boolean;
  readonly agentName: string;
  readonly answer: Result<ApplyAnchoredEditsResult, CollaborativeWriteError>;
}

/**
 * Tells whether a batch may have changed the document, so that it keeps its charge against the day: one
 * that applied, and one whose outcome the live side could not report.
 *
 * @param result - What the edit answered.
 * @returns False for a batch that changed nothing, including one held for a person.
 */
function mayHaveApplied(result: Result<AgentEditResult, AgentEditError>): boolean {
  if (!result.success) return result.error instanceof ApplyOutcomeUnknownError;
  return result.value.kind === 'applied';
}

/** Bytes of every text a batch carries. */
function textBytes(edits: readonly AgentFileChange[]): number {
  let bytes = 0;
  for (const { anchor, expected, replacement } of edits) {
    bytes += Buffer.byteLength(expected, 'utf8') + Buffer.byteLength(replacement, 'utf8');
    if (anchor.kind === 'occurrence') bytes += Buffer.byteLength(anchor.text, 'utf8');
  }
  return bytes;
}

/**
 * Changes a text file for an agent whose user, project and instance allow it. The changes are made to the
 * live document, each only where the text the agent read still is, so nobody's typing is lost. A batch that
 * removes a large part of the file, and every batch while the instance requires approval, waits for a
 * person instead. A batch the instance holds for approval is not charged against the day, so the day's
 * limit never refuses it; it counts once approved and applied.
 */
export class EditAgentFile {
  /**
   * @param dependencies - The stores and services an edit touches.
   */
  constructor(private readonly dependencies: AgentEditDependencies) {}

  /**
   * Makes the changes, or keeps them for approval.
   *
   * @param request - The grant and request origin.
   * @param input - The file, the version the agent read and the changes.
   * @returns What was done; a refusal, also when a limit or the day's quota is reached or too much waits; that the version is
   *   missing or too old; every change that does not fit; that git holds the project; or that the live
   *   side did not answer, with whether the changes may have been made.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: AgentEditInput): Promise<Result<AgentEditResult, AgentEditError>> {
    const target = await this.findText(input);
    const allowed = await this.authorize(request, input.projectId, target);
    if (!allowed.success) return allowed;
    if (target === null) return notFound();
    const problem = await this.problemOf(input);
    if (problem !== null) return { success: false, error: problem };

    const { grant, needsApproval } = allowed.value;
    // A batch held for approval is not charged now: it counts once a person approves it and it applies.
    if (needsApproval) return this.write(request, input, target, grant, true);
    const charged = await this.dependencies.consumeQuota.charge(
      { grant, ...(request.context === undefined ? {} : { context: request.context }) },
      () => this.write(request, input, target, grant, false),
      mayHaveApplied,
    );
    return charged.success ? charged.value : charged;
  }

  /**
   * Inside git's guard, hands the batch to the live side, then records and answers what it did. A batch
   * that went uncharged because it is held for approval stays held, even when asking again no longer
   * requires approval.
   */
  private async write(
    request: AgentReadRequest,
    input: AgentEditInput,
    target: TextFile,
    charged: AgentGrant,
    forApproval: boolean,
  ): Promise<Result<AgentEditResult, AgentEditError>> {
    const guarded = await this.dependencies.gitWriteGuard.during(input.projectId, () => this.attempt(request, input, target, charged, forApproval));
    if (!guarded.success) return guarded;
    if (!guarded.value.success) return guarded.value;
    const attempt = guarded.value.value;
    const settled = await this.settle(request, input, target, attempt);
    if (settled.success) await reportActivity(this.dependencies, attempt.allowed.grant, input.projectId, target.file);
    return settled;
  }

  /** Finds the text file, or null when the project has none by that id. */
  private async findText({ projectId, fileNodeId }: AgentEditInput): Promise<TextFile | null> {
    const file = await projectFile(this.dependencies, projectId, fileNodeId);
    const document = file === null ? null : await this.dependencies.documents.findByFileNodeId(file.id);
    return file === null || document === null ? null : { file, document };
  }

  /** Asks whether the agent may edit the file. A missing file is asked about too, so that a refusal reads the same. */
  private async authorize(
    request: AgentReadRequest,
    projectId: ProjectId,
    target: TextFile | null,
  ): Promise<Result<AgentAuthorizationAllowed, AgentRefusedError>> {
    const paths = target === null ? [] : [agentPath(target.file)];
    const decision = await this.dependencies.authorizer.evaluate(request.principal, projectId, 'edit', paths, {
      scope: 'files:write',
      context: request.context,
    });
    return decision.allowed ? { success: true, value: decision } : { success: false, error: new AgentRefusedError(decision.refusal) };
  }

  /** Finds what is wrong with the batch itself, cheapest first. */
  private async problemOf({ baseVersion, edits }: AgentEditInput): Promise<BaseVersionRequiredError | ValidationError | AgentRefusedError | null> {
    const { batchMaxChanges, batchMaxBytes } = await this.dependencies.settings.defaults();
    if (edits.length > batchMaxChanges) {
      return new AgentRefusedError(AgentRefusal.create('limit', `A batch holds at most ${batchMaxChanges} changes.`));
    }
    if (textBytes(edits) > batchMaxBytes) {
      return new AgentRefusedError(AgentRefusal.create('limit', `The texts of a batch take at most ${batchMaxBytes} bytes.`));
    }
    if (baseVersion === null) return new BaseVersionRequiredError();
    return edits.length === 0 ? new ValidationError('A batch holds at least one change') : null;
  }

  /** Asks once more and hands the batch, charged or held for approval, to the live side. */
  private async attempt(
    request: AgentReadRequest,
    input: AgentEditInput,
    target: TextFile,
    charged: AgentGrant,
    heldForApproval: boolean,
  ): Promise<Result<Attempt, AgentRefusedError>> {
    const { clients, collaboration, clock, collabDeadlineMs } = this.dependencies;
    const agentName = await agentNameOf(clients, charged);
    // Kept before the document changes, so that an edit is on record even when this process never hears its outcome.
    const kept = auditEntryOf(agentEditRecord({ ...target, grant: charged, agentName, landed: null, approval: null, context: request.context }), clock.now());
    await this.dependencies.intents.begin(kept);
    // Nothing is awaited between this answer and the request below: access that ended until now stops the edit.
    const allowed = await this.authorize(request, input.projectId, target);
    if (!allowed.success) {
      await this.forget(kept.id);
      return allowed;
    }
    const { grant, policy, needsApproval } = allowed.value;
    const forApproval = heldForApproval || needsApproval;
    const answer = await collaboration.applyAnchoredEdits({
      document: { projectId: input.projectId, yjsStateId: target.document.yjsStateId },
      baseVersion: input.baseVersion,
      mode: input.mode,
      deletionThreshold: { percent: policy.deletionThresholdPercent, chars: policy.deletionThresholdChars },
      hold: forApproval,
      approved: false,
      attribution: { userId: grant.userId, grantId: grant.id, agentName },
      edits: input.edits,
      deadline: new Date(clock.now().getTime() + collabDeadlineMs),
    });
    return { success: true, value: { intent: kept.id, allowed: allowed.value, forApproval, agentName, answer } };
  }

  /** Drops what was kept of an edit that changed nothing. The answer stands when that fails; the sweep then says it may have been made. */
  private async forget(intent: AuditLogId): Promise<void> {
    try {
      await this.dependencies.intents.settle(intent, null);
    } catch (error) {
      this.dependencies.logger?.warn('could not settle an agent edit that changed nothing', { error });
    }
  }

  /** Records what the live side did and turns it into the agent's answer. */
  private async settle(
    request: AgentReadRequest,
    input: AgentEditInput,
    { file, document }: TextFile,
    { intent, allowed: { grant }, forApproval, agentName, answer }: Attempt,
  ): Promise<Result<AgentEditResult, AgentEditError>> {
    const landed = { grant, agentName, file, document, approval: null, context: request.context };
    // The record takes the place of what was kept, in one step; when that fails the sweep records the edit.
    const settlement = { ...this.dependencies, auditLog: { save: (record: AuditLog) => this.dependencies.intents.settle(intent, record) } };
    if (!answer.success) {
      const lost = answer.error instanceof ApplyOutcomeUnknownError;
      await (lost ? settleAgentEdit(settlement, { ...landed, landed: null }) : this.forget(intent));
      return answer;
    }
    const result = answer.value;
    if (result.kind !== 'evaluated' || !result.outcomes.some(({ status }) => status === 'applied')) await this.forget(intent);
    switch (result.kind) {
      case 'too_old': {
        return { success: false, error: new StaleVersionError(result.version) };
      }
      case 'overlapping': {
        return { success: false, error: new ValidationError(`Changes ${result.indexes.join(' and ')} reach into the same text`) };
      }
      case 'held': {
        const held = result.held.map(({ index, anchor, line }) => {
          const { expected, replacement } = input.edits[index];
          return { anchor, line, expected, replacement };
        });
        const kept = await this.dependencies.createPendingAction.execute({
          grant,
          agentName,
          projectId: input.projectId,
          kind: forApproval ? 'DIRECT_WRITE' : 'OVERSIZE_EDIT',
          requestedById: null,
          payload: heldEditPayload(file.id, held),
          effects: editEffects({ path: agentPath(file), changes: held, removedChars: result.removedChars, documentChars: result.documentChars }),
          context: request.context,
        });
        if (!kept.success) return kept;
        return { success: true, value: { kind: 'pending', pendingActionId: kept.value.id, conflicts: await this.conflictsOf(request, grant, file, result.refused) } };
      }
      case 'evaluated': {
        const applied = result.outcomes.flatMap(({ index, status }) => (status === 'applied' ? [index] : []));
        const conflicts = await this.conflictsOf(request, grant, file, result.outcomes);
        if (applied.length === 0) return { success: false, error: new EditConflictError(conflicts) };
        const ranges = appliedRanges(result.outcomes);
        await settleAgentEdit(settlement, { ...landed, landed: { ranges, removedChars: result.removedChars } });
        return { success: true, value: { kind: 'applied', version: result.version, applied, conflicts } };
      }
    }
  }

  /** Lists the changes that do not fit, with the text there now as far as the agent may read it. */
  private async conflictsOf(
    request: AgentReadRequest,
    grant: AgentGrant,
    file: FileNode,
    outcomes: readonly AnchoredEditOutcome[],
  ): Promise<EditConflict[]> {
    const conflicts = outcomes.flatMap((outcome): EditConflict[] => {
      if (outcome.status === 'applied') return [];
      const { index, status: reason } = outcome;
      return [{ index, reason, current: outcome.status === 'changed' ? outcome.current : null, heldBy: outcome.status === 'claimed' ? outcome.heldBy : null }];
    });
    const path = agentPath(file);
    const texts = await discloseConflicts(this.dependencies, request, grant, file.projectId, conflicts.map(({ current }) => ({ path, current })));
    return conflicts.map((conflict, position) => ({ ...conflict, current: texts[position] }));
  }
}
