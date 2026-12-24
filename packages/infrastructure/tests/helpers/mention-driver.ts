import { randomUUID } from 'node:crypto';
import type * as Domain from '@asciidocollab/domain';
import type { ContractAsker, ContractGrant, MentionContractDriver } from '../../../domain/tests/ports/review/mention-repositories.contract';

/** What the stores under test already hold. */
export interface MentionWorld {
  /** The project. */
  readonly project: string;
  /** Its document. */
  readonly document: string;
  /** The two grants. */
  readonly grants: Record<ContractGrant, string>;
  /** A member. */
  readonly userId: string;
  /** Another member. */
  readonly otherUserId: string;
}

/**
 * Drives the stores through one build of the domain, so the contract itself never touches a class.
 *
 * @param domain - The build of the domain the stores are written against.
 * @param stores - The comment, mention and request stores over the same data.
 * @param stores.reviews - Comments and replies.
 * @param stores.mentions - Whom they name.
 * @param stores.requests - What agents were asked in them.
 * @param world - What the stores already hold.
 * @returns The driver.
 */
export function mentionDriver(
  domain: Pick<
    typeof Domain,
    | 'AgentGrantId'
    | 'AgentRequest'
    | 'AgentRequestId'
    | 'DocumentId'
    | 'ProjectId'
    | 'ReviewComment'
    | 'ReviewCommentId'
    | 'ReviewMention'
    | 'ReviewMentionId'
    | 'UserId'
  >,
  stores: {
    readonly reviews: Domain.ReviewCommentRepository;
    readonly mentions: Domain.ReviewMentionRepository;
    readonly requests: Domain.AgentRequestRepository;
  },
  world: MentionWorld,
): MentionContractDriver {
  const { reviews, mentions, requests } = stores;
  const project = domain.ProjectId.create(world.project);
  const user = domain.UserId.create(world.userId);
  const askers: Record<ContractAsker, Domain.UserId> = { member: user, 'other-member': domain.UserId.create(world.otherUserId) };
  const idOf = (id: string): Domain.ReviewCommentId => domain.ReviewCommentId.create(id);
  const grantOf = (grant: ContractGrant): Domain.AgentGrantId => domain.AgentGrantId.create(world.grants[grant]);
  const nameOf = (mention: Domain.ReviewMention): string => {
    if (mention.targetUserId?.value === world.userId) return 'member';
    return mention.targetGrantId?.value === world.grants.agent ? 'agent' : 'other-agent';
  };

  return {
    comment: async (parentId) => {
      const id = randomUUID();
      await reviews.create(
        new domain.ReviewComment(idOf(id), project, domain.DocumentId.create(world.document), parentId === null ? null : idOf(parentId), 'comment', 'c', user),
      );
      return id;
    },
    deleteComment: (id) => reviews.delete(project, idOf(id)),
    mention: (commentId, targets) =>
      mentions.saveMany(
        targets.map((target) =>
          domain.ReviewMention.create({
            id: domain.ReviewMentionId.create(randomUUID()),
            commentId: idOf(commentId),
            targetUserId: target === 'member' ? user : null,
            targetGrantId: target === 'member' ? null : grantOf(target),
          }),
        ),
      ),
    mentioned: async (commentIds) => {
      const found = await mentions.listForComments(commentIds.map((id) => idOf(id)));
      return found.map((mention) => nameOf(mention)).toSorted((a, b) => a.localeCompare(b));
    },
    rewrite: async (id) => {
      const item = await reviews.findById(project, idOf(id));
      if (item === null) throw new Error('no comment');
      item.editBody('something else');
      await reviews.update(item);
    },
    request: async (commentId, grant, reason, createdAt, by = 'member') => {
      const id = randomUUID();
      await requests.save(
        domain.AgentRequest.create({
          id: domain.AgentRequestId.create(id),
          commentId: idOf(commentId),
          grantId: grantOf(grant),
          requestedById: askers[by],
          delivered: reason === null,
          notDeliveredReason: reason,
          createdAt,
        }),
        'c',
      );
      return id;
    },
    textChanged: (commentId, editor) => requests.withdrawAskedByOthers(idOf(commentId), askers[editor]),
    requests: async (commentIds) => {
      const found = await requests.listForComments(commentIds.map((id) => idOf(id)));
      return found.map(({ id, notDeliveredReason }) => ({ id: id.value, reason: notDeliveredReason }));
    },
    lastDelivered: async (threadId, grant) => {
      const found = await requests.findLastDelivered(idOf(threadId), grantOf(grant));
      return found?.id.value ?? null;
    },
  };
}
