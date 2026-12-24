import type { SuggestionOperation, SuggestionOutcome } from '@asciidocollab/primitives';
import type { AgentGrantId } from '../ids/agent-grant-id';
import type { FileNodeId } from '../ids/file-node-id';
import type { ProposalId } from '../ids/proposal-id';
import type { ReviewCommentId } from '../ids/review-comment-id';
import type { UserId } from '../ids/user-id';

/** Longest text a suggestion may put into a document or a new file, in UTF-8 bytes: 256 KiB. */
export const SUGGESTION_TEXT_MAX_BYTES = 256 * 1024;

/** Longest reason a person may give an agent for rejecting its suggestion, in characters. */
export const REJECT_REASON_MAX_LENGTH = 1000;

/** The change a suggested item proposes, where it came from and where its decision stands. */
export interface SuggestionDetails {
  /** What accepting it does. */
  readonly operation: SuggestionOperation;
  /** The new text; null for a deletion and for a binary file. */
  readonly text: string | null;
  /** The staged binary file it adds or puts in place of another. */
  readonly assetId: string | null;
  /** Where a new file goes, relative to the project's root. */
  readonly targetPath: string | null;
  /** The binary file it replaces; null once that file was deleted. */
  readonly targetFileNodeId: FileNodeId | null;
  /** Digest of the binary file it was made against. */
  readonly baseAssetSha256: string | null;
  /** Where the decision stands. */
  readonly outcome: SuggestionOutcome;
  /** Why a person rejected it. */
  readonly rejectReason: string | null;
  /** The proposal it came with; null for a person's suggestion. */
  readonly proposalId: ProposalId | null;
  /** The grant it was made under; null for a person's suggestion, and once that grant is gone. */
  readonly grantId: AgentGrantId | null;
  /** The comment or task it answers. */
  readonly answersThreadId: ReviewCommentId | null;
  /** The member who asked the agent for it. */
  readonly requestedById: UserId | null;
}
