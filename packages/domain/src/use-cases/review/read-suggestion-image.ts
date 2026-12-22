import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { ProjectNotFoundError } from '../../errors/project/project-not-found';
import { ReviewItemNotFoundError } from '../../errors/review/review-item-not-found';
import type { StagedAssetRepository, StagedAssetStore } from '../../ports/agent/staged-asset.repository';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type { ReviewCommentRepository } from '../../ports/review/review-comment.repository';
import type { Result } from '../../types/result';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import { StagedAssetId } from '../../value-objects/ids/staged-asset-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { mediaTypeEssence } from '../content/upload-validation';
import { reviewQueueRefusal } from './get-review-queue';
import { suggestionTargets, type SuggestionTargetDependencies } from './suggestion-target';

/** The stores the image is read from. */
export interface ReadSuggestionImageDependencies extends SuggestionTargetDependencies {
  /** Projects, to tell a missing one apart. */
  readonly projects: Pick<ProjectRepository, 'findById'>;
  /** Memberships: every member may look. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
  /** The suggestions. */
  readonly reviews: Pick<ReviewCommentRepository, 'findSuggestions'>;
  /** The records of staged files. */
  readonly stagedAssets: Pick<StagedAssetRepository, 'findById'>;
  /** The bytes of staged files. */
  readonly stagedStore: Pick<StagedAssetStore, 'read'>;
}

/** Which suggestion's image is asked for. */
export interface ReadSuggestionImageInput {
  /** The signed-in user. */
  readonly actorId: UserId;
  /** The project. */
  readonly projectId: ProjectId;
  /** The binary suggestion. */
  readonly suggestionId: ReviewCommentId;
}

/** The new image, as kept aside. */
export interface SuggestionImageContent {
  /** What the bytes are. */
  readonly mediaType: string;
  /** The bytes, unchanged. */
  readonly bytes: Buffer;
  /** The name of the file it adds or replaces. */
  readonly filename: string;
}

/**
 * Reads the image a binary suggestion would add, or put in place of a file, so its reviewers see it beside
 * the one it replaces. Every member may look, as every member sees the suggestion; the bytes are served as
 * they were checked, never changed.
 */
export class ReadSuggestionImageUseCase {
  /**
   * @param dependencies - Projects, memberships, suggestions, the file tree and the staged files.
   */
  constructor(private readonly dependencies: ReadSuggestionImageDependencies) {}

  /**
   * Reads the image.
   *
   * @param input - The member, the project and the suggestion.
   * @returns The image; not found when the project or the suggestion is missing, it brings no image, or its
   *   staged file is gone; or a refusal for a non-member.
   * @throws {Error} Only on a storage failure.
   */
  async execute(
    input: ReadSuggestionImageInput,
  ): Promise<Result<SuggestionImageContent, ProjectNotFoundError | PermissionDeniedError | ReviewItemNotFoundError>> {
    const { actorId, projectId, suggestionId } = input;
    const { reviews, stagedAssets, stagedStore } = this.dependencies;
    const refusal = await reviewQueueRefusal(this.dependencies, projectId, actorId);
    if (refusal !== null) return { success: false, error: refusal };
    const [item] = await reviews.findSuggestions(projectId, [suggestionId]);
    const details = item?.suggestion ?? null;
    const binary = details !== null && (details.operation === 'ADD_BINARY' || details.operation === 'REPLACE_BINARY');
    const asset = !binary || details.assetId === null ? null : await stagedAssets.findById(projectId, StagedAssetId.create(details.assetId));
    const bytes = asset === null || !mediaTypeEssence(asset.mimeType).startsWith('image/') ? null : await stagedStore.read(asset.storageKey);
    if (asset === null || bytes === null) return { success: false, error: new ReviewItemNotFoundError(suggestionId.value) };
    const target = await suggestionTargets(this.dependencies, projectId)(item);
    const path = target?.path ?? 'image';
    return { success: true, value: { mediaType: asset.mimeType, bytes, filename: path.split('/').at(-1) ?? path } };
  }
}
