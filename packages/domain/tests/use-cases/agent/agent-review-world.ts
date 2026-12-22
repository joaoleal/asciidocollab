import { EndAgentGrant, NotifyUsersUseCase } from '../../../src';
import type { AgentReviewDependencies } from '../../../src';
import { InMemoryAgentRequestRepository } from '../../ports/agent/in-memory-agent-request.repository';
import { InMemoryStagedAssetRepository } from '../../ports/agent/in-memory-staged-asset.repository';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryProposalRepository } from '../../ports/review/in-memory-proposal.repository';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { readWorld, type ReadWorld, type ReadWorldSetup } from './agent-read-world';
import { agentWorkWorld } from '../../services/agent-work-world';

/** The read world with everything an agent's review writes touch. */
export interface ReviewWorld extends ReadWorld {
  readonly review: AgentReviewDependencies;
  readonly reviews: InMemoryReviewCommentRepository;
  readonly proposals: InMemoryProposalRepository;
  readonly requests: InMemoryAgentRequestRepository;
  readonly notifications: InMemoryNotificationRepository;
  readonly stagedAssets: InMemoryStagedAssetRepository;
}

/**
 * Builds the read world plus stored review items, proposals and notices.
 *
 * @param setup - Overrides for the grant, the role and the policy.
 * @returns The stores and the dependencies to build review use cases from.
 */
export async function reviewWorld(setup: ReadWorldSetup = {}): Promise<ReviewWorld> {
  const world = await readWorld(setup);
  const reviews = new InMemoryReviewCommentRepository();
  const proposals = new InMemoryProposalRepository(reviews);
  const requests = new InMemoryAgentRequestRepository(reviews);
  const notifications = new InMemoryNotificationRepository();
  const stagedAssets = new InMemoryStagedAssetRepository();
  const notifyUsers = new NotifyUsersUseCase(notifications, world.clock);
  const endAgentGrant = new EndAgentGrant({
    grants: world.grants,
    clients: world.clients,
    tokens: new InMemoryAgentTokenRepository(),
    work: agentWorkWorld({ streams: new InMemoryStreamRegistry(), grants: world.grants, clock: world.clock }).work,
    events: world.events,
    notifyUsers,
    auditLogs: world.audit,
    clock: world.clock,
  });
  const review: AgentReviewDependencies = {
    ...world.dependencies,
    documents: world.documents,
    reviews,
    proposals,
    requests,
    clients: world.clients,
    notifyUsers,
    endAgentGrant,
    stagedAssets,
  };
  return { ...world, review, reviews, proposals, requests, notifications, stagedAssets };
}
