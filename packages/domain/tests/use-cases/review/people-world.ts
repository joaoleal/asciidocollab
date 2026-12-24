import {
  AddressReviewItem,
  DecideAgentRequest,
  DocumentId,
  Email,
  NotifyUsersUseCase,
  ProjectMember,
  ReviewComment,
  ReviewCommentId,
  Role,
  User,
  UserId,
} from '../../../src';
import type { AddressReviewItemDependencies, FileNodeId } from '../../../src';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryAgentRequestRepository } from '../../ports/agent/in-memory-agent-request.repository';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { InMemoryReviewMentionRepository } from '../../ports/review/in-memory-review-mention.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { PROJECT, USER, uuid, type ReadWorldSetup } from '../agent/agent-read-world';
import { reviewWorld, type ReviewWorld } from '../agent/agent-review-world';

/** An editor of the project, who has no agent. */
export const EDITOR = UserId.create(uuid(601));
/** A viewer of the project. */
export const VIEWER = UserId.create(uuid(602));
/** Someone who is not in the project. */
export const STRANGER = UserId.create(uuid(603));

/** The review world with people who have names, and what records whom a comment addresses. */
export interface PeopleWorld extends ReviewWorld {
  readonly users: InMemoryUserRepository;
  readonly mentions: InMemoryReviewMentionRepository;
  readonly addressing: AddressReviewItemDependencies;
  readonly addressees: AddressReviewItem;
  readonly decide: DecideAgentRequest;
  readonly file: FileNodeId;
  readonly document: DocumentId;
  /**
   * Stores a comment or task on the file.
   *
   * @param seq - Seeds the id.
   * @param kind - What it is.
   * @param author - Who wrote it.
   * @returns The stored item.
   */
  thread(seq: number, kind?: 'comment' | 'task', author?: UserId): Promise<ReviewComment>;
}

/**
 * Builds the review world with a grant that may read reviews, an editor, a viewer and one file.
 *
 * @param setup - Overrides for the grant, the role and the policy.
 * @returns The stores and use cases.
 */
export async function peopleWorld(setup: ReadWorldSetup = {}): Promise<PeopleWorld> {
  const world = await reviewWorld({
    ...setup,
    grant: { scopes: ['projects:read', 'files:read', 'review:read', 'review:write'], ...setup.grant },
  });
  const users = new InMemoryUserRepository();
  for (const [id, name] of [[USER, 'Ana'], [EDITOR, 'Rui'], [VIEWER, 'Vera'], [STRANGER, 'Sam']] as const) {
    await users.save(new User(id, Email.create(`${name.toLowerCase()}@example.com`), name, 'hash', [], null, null));
  }
  await world.members.addMember(new ProjectMember(PROJECT, EDITOR, Role.create('editor')));
  await world.members.addMember(new ProjectMember(PROJECT, VIEWER, Role.create('viewer')));
  const file = await world.textFile(PROJECT, 'chapters/intro.adoc', 'Hello', 700);
  const mentions = new InMemoryReviewMentionRepository(world.reviews);
  const decide = new DecideAgentRequest({
    ...world.review,
    members: world.members,
    requests: world.requests,
  });
  const addressing: AddressReviewItemDependencies = {
    ...world.review,
    members: world.members,
    users,
    mentions,
    requests: world.requests,
    decideAgentRequest: decide,
  };
  const document = DocumentId.create(uuid(702));
  return {
    ...world,
    users,
    mentions,
    addressing,
    addressees: new AddressReviewItem(addressing),
    decide,
    file,
    document,
    async thread(seq, kind = 'comment', author = USER) {
      const item = new ReviewComment(
        ReviewCommentId.create(uuid(seq)),
        PROJECT,
        document,
        null,
        kind,
        'Please tighten this',
        author,
        kind === 'task' ? 'open' : null,
      );
      await world.reviews.create(item);
      return item;
    },
  };
}

/**
 * Builds the addressing step for tests about comments that name nobody.
 *
 * @returns An addressing step over empty stores; asking an agent through it fails the test.
 */
export function addressesNobody(): AddressReviewItem {
  const clock = new InMemoryClock();
  return new AddressReviewItem({
    members: new InMemoryProjectMemberRepository(),
    grants: new InMemoryAgentGrantRepository(),
    users: new InMemoryUserRepository(),
    projects: new InMemoryProjectRepository(),
    mentions: new InMemoryReviewMentionRepository(new InMemoryReviewCommentRepository()),
    requests: new InMemoryAgentRequestRepository(new InMemoryReviewCommentRepository()),
    notifyUsers: new NotifyUsersUseCase(new InMemoryNotificationRepository(), clock),
    decideAgentRequest: {
      execute: () => {
        throw new Error('no agent is addressed in this test');
      },
    },
  });
}
