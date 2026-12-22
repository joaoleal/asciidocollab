import { PendingActionNotFoundError } from '../../errors/agent/pending-action-not-found';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { ProjectNotFoundError } from '../../errors/project/project-not-found';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { StagedAssetRepository, StagedAssetStore } from '../../ports/agent/staged-asset.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { Result } from '../../types/result';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { stagedBytesOf } from '../agent/agent-file-payload';
import { isImage, reviewQueueRefusal } from './get-review-queue';

/** The stores the image is read from. */
export interface ReadPendingActionImageDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: every member may look. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The waiting actions. */
  readonly pendingActions: Pick<PendingActionRepository, 'findById'>;
  /** The records of staged files. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById'>;
  /** The bytes of staged files. */
  readonly stagedStore: Pick<StagedAssetStore, 'read'>;
}

/** Which action's image is asked for. */
export interface ReadPendingActionImageInput {
  /** The signed-in user. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The waiting action. */
  readonly actionId: PendingActionId;
}

/** The new image, as kept aside. */
export interface PendingActionImageContent {
  /** What the bytes are. */
  readonly mediaType: string;
  /** The bytes, unchanged. */
  readonly bytes: Buffer;
  /** The file name the action gives it. */
  readonly filename: string;
}

/**
 * Reads the image an agent's waiting action would add, or put in place of a file, so the person deciding
 * sees it. Every member may look; the bytes are served as they were checked, never changed.
 */
export class ReadPendingActionImageUseCase {
  /**
   * @param dependencies - Projects, memberships, actions and the staged files.
   */
  constructor(private readonly dependencies: ReadPendingActionImageDependencies) {}

  /**
   * Reads the image.
   *
   * @param input - The member, the project and the action.
   * @returns The image; or not found when the project or the waiting action is missing, or it brings no image;
   *   or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    input: ReadPendingActionImageInput,
  ): Promise<Result<PendingActionImageContent, ProjectNotFoundError | PermissionDeniedError | PendingActionNotFoundError>> {
    const { actorId, projectId, actionId } = input;
    const { pendingActions, stagedAssets, stagedStore } = this.dependencies;
    const refusal = await reviewQueueRefusal(this.dependencies, projectId, actorId);
    if (refusal !== null) return { success: false, error: refusal };
    const action = await pendingActions.findById(projectId, actionId);
    const source = action === null || !action.isOpen() ? null : stagedBytesOf(action.kind, action.payload);
    const asset = source === null ? null : await stagedAssets.findById(projectId, source.stagedAssetId);
    const bytes = asset === null || !isImage(asset.mimeType) ? null : await stagedStore.read(asset.storageKey);
    if (source === null || asset === null || bytes === null) return { success: false, error: new PendingActionNotFoundError() };
    return { success: true, value: { mediaType: asset.mimeType, bytes, filename: source.path.split('/').at(-1) ?? source.path } };
  }
}
