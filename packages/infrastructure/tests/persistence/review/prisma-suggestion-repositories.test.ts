import * as domain from '@asciidocollab/domain';
import type { PrismaClient } from '@prisma/client';
import { PrismaAgentClientRepository } from '../../../src/persistence/agent/prisma-agent-client.repository';
import { PrismaAgentGrantRepository } from '../../../src/persistence/agent/prisma-agent-grant.repository';
import { PrismaDocumentRepository } from '../../../src/persistence/file-tree/prisma-document.repository';
import { PrismaFileNodeRepository } from '../../../src/persistence/file-tree/prisma-file-node.repository';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaProposalRepository } from '../../../src/persistence/review/prisma-proposal.repository';
import * as reviewComments from '../../../src/persistence/review/prisma-review-comment.repository';
import { PrismaAgentRequestRepository } from '../../../src/persistence/agent/prisma-agent-request.repository';
import { PrismaPendingActionRepository } from '../../../src/persistence/agent/prisma-pending-action.repository';
import { PrismaAgentWaitingItemsRepository } from '../../../src/persistence/review/prisma-agent-waiting-items.repository';
import { PrismaReviewMentionRepository } from '../../../src/persistence/review/prisma-review-mention.repository';
import { PrismaReviewCommentRepository } from '../../../src/persistence/review/prisma-review-comment.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { describeSuggestionRepositoriesContract } from '../../../../domain/tests/ports/review/suggestion-repositories.contract';
import { describeMentionRepositoriesContract } from '../../../../domain/tests/ports/review/mention-repositories.contract';
import { describeAgentWaitingItemsContract } from '../../../../domain/tests/ports/review/agent-waiting-items.contract';
import { mentionDriver } from '../../helpers/mention-driver';
import { suggestionDriver } from '../../helpers/suggestion-driver';
import { waitingItemsDriver } from '../../helpers/waiting-items-driver';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { closeApiInstances, inTurn, openApiInstances } from '../../helpers/api-instances';
import { createTestDocument, createTestFileNode, createTestProject, createTestUser } from '../../helpers/test-data';

const uuid = (n: number): string => `550e8400-e29b-41d4-a716-4466554400${String(n).padStart(2, '0')}`;
const PROJECTS = { first: uuid(1), second: uuid(2) };
const GRANTS = { agent: uuid(5), 'other-agent': uuid(6) };
const USER = domain.UserId.create(uuid(7));
const OTHER_USER = domain.UserId.create(uuid(9));
const CLIENT = domain.AgentClientId.create(uuid(8));
const SEEDED = new Date('2026-11-01T00:00:00Z');

let container: TestContainer;
let prisma: PrismaClient;
/** Separate API processes on the same database, for the proposals that race against a limit. */
let instances: PrismaClient[];

beforeAll(async () => {
  container = await startTestContainer();
  prisma = container.client;
  instances = openApiInstances(container);
});

afterAll(async () => {
  await closeApiInstances(instances);
  await stopTestContainer(container);
});

/** A proposal store whose writes against the limit go to several API processes in turn, the rest to the main client. */
class ProposalsAcrossInstances extends PrismaProposalRepository {
  private readonly next = inTurn(instances.map((instance) => new PrismaProposalRepository(instance)));

  override create(...arguments_: Parameters<PrismaProposalRepository['create']>): ReturnType<PrismaProposalRepository['create']> {
    return this.next().create(...arguments_);
  }

  override replaceSuggestion(
    ...arguments_: Parameters<PrismaProposalRepository['replaceSuggestion']>
  ): ReturnType<PrismaProposalRepository['replaceSuggestion']> {
    return this.next().replaceSuggestion(...arguments_);
  }
}

/** Empties the tables the contract touches and seeds the member, the grants and the projects. */
async function seed(): Promise<Record<keyof typeof PROJECTS, string>> {
  await prisma.reviewComment.deleteMany();
  await prisma.proposal.deleteMany();
  await prisma.pendingAction.deleteMany();
  await prisma.document.deleteMany();
  await prisma.fileNode.deleteMany();
  await prisma.agentGrantProject.deleteMany();
  await prisma.agentGrant.deleteMany();
  await prisma.agentClient.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();

  await new PrismaUserRepository(prisma).save(createTestUser({ id: USER }));
  await new PrismaUserRepository(prisma).save(createTestUser({ id: OTHER_USER }));
  await new PrismaAgentClientRepository(prisma).save(
    domain.AgentClient.create(
      {
        id: CLIENT,
        clientId: 'contract-agent',
        name: 'Contract agent',
        ownerUserId: null,
        redirectUris: ['http://127.0.0.1/cb'],
        grantTypes: ['authorization_code', 'refresh_token'],
        secretHash: null,
        state: 'PENDING',
        createdVia: 'ADMIN',
      },
      new domain.Timestamps(SEEDED, SEEDED),
    ),
  );
  const documents = { first: '', second: '' };
  for (const project of ['first', 'second'] as const) {
    const projectId = domain.ProjectId.create(PROJECTS[project]);
    await new PrismaProjectRepository(prisma).save(createTestProject({ id: projectId }));
    const root = createTestFileNode(projectId, { type: domain.FileNodeType.create('folder'), path: domain.FilePath.create('/') });
    await new PrismaFileNodeRepository(prisma).save(root);
    const file = createTestFileNode(projectId, { parentId: root.id, name: 'doc.adoc', path: domain.FilePath.create('/doc.adoc') });
    await new PrismaFileNodeRepository(prisma).save(file);
    const document = createTestDocument(file.id);
    await new PrismaDocumentRepository(prisma).save(document);
    documents[project] = document.id.value;
  }
  for (const id of Object.values(GRANTS)) {
    await new PrismaAgentGrantRepository(prisma).save(
      domain.AgentGrant.create(
        {
          id: domain.AgentGrantId.create(id),
          userId: USER,
          agentClientId: CLIENT,
          scopes: ['review:write'],
          pathPatterns: [],
          allowRequestsFromEditors: false,
          expiresAt: new Date('2027-01-01T00:00:00Z'),
          lastUsedAt: SEEDED,
          state: 'ACTIVE',
          pauseReason: null,
          pausedAt: null,
          revokedReason: null,
          quotas: { editsPerDay: 10, openSuggestionsPerProject: 20, suggestionsPerProposal: 30 },
          projects: Object.values(PROJECTS).map((project) => ({
            projectId: domain.ProjectId.create(project),
            removedAt: null,
            removedReason: null,
          })),
        },
        new domain.Timestamps(SEEDED, SEEDED),
      ),
    );
  }
  return documents;
}

describe('Prisma suggestion stores', () => {
  describeSuggestionRepositoriesContract(async () => {
    const documents = await seed();
    return suggestionDriver(domain, new PrismaReviewCommentRepository(prisma), new ProposalsAcrossInstances(prisma), {
      projects: PROJECTS,
      documents,
      grants: GRANTS,
      userId: USER.value,
      deleteDocument: async (id) => {
        await prisma.document.delete({ where: { id } });
      },
      // The replacement counts the open suggestions between its read and its write; the change commits there.
      async duringReplace(between, replace) {
        const count = reviewComments.countOpenSuggestions;
        const pause = jest.spyOn(reviewComments, 'countOpenSuggestions').mockImplementationOnce(async (...arguments_) => {
          const open = await count(...arguments_);
          await between();
          return open;
        });
        try {
          return await replace();
        } finally {
          pause.mockRestore();
        }
      },
    });
  });
});

describe('Prisma mention and agent request stores', () => {
  describeMentionRepositoriesContract(async () => {
    const documents = await seed();
    return mentionDriver(
      domain,
      {
        reviews: new PrismaReviewCommentRepository(prisma),
        mentions: new PrismaReviewMentionRepository(prisma),
        requests: new PrismaAgentRequestRepository(prisma),
      },
      { project: PROJECTS.first, document: documents.first, grants: GRANTS, userId: USER.value, otherUserId: OTHER_USER.value },
    );
  });
});

describe('suggestions of new content for a binary file', () => {
  it('are listed by the file they replace, which has no document', async () => {
    await seed();
    const reviews = new PrismaReviewCommentRepository(prisma);
    const { id: fileNodeId } = await prisma.fileNode.findFirstOrThrow({ where: { projectId: PROJECTS.first } });
    const suggest = async (seq: number, targetFileNodeId: domain.FileNodeId | null) => {
      const item = new domain.ReviewComment(
        domain.ReviewCommentId.create(uuid(seq)), domain.ProjectId.create(PROJECTS.first), null, null, 'suggestion', '', USER, null, null, null, null, null, null, undefined,
        {
          operation: targetFileNodeId === null ? 'CREATE_FILE' : 'REPLACE_BINARY', text: targetFileNodeId === null ? 'New.' : null, assetId: null,
          targetPath: targetFileNodeId === null ? 'new.adoc' : null, targetFileNodeId, baseAssetSha256: null, outcome: 'OPEN', rejectReason: null,
          proposalId: null, grantId: domain.AgentGrantId.create(GRANTS.agent), answersThreadId: null, requestedById: null,
        },
      );
      await reviews.create(item);
    };
    const target = domain.FileNodeId.create(fileNodeId);
    await suggest(42, target);
    await suggest(43, null);

    const keys = await reviews.listSuggestionKeys(domain.ProjectId.create(PROJECTS.first), { targetFileNodeId: target });
    expect(keys.map(({ id }) => id.value)).toEqual([uuid(42)]);
  });
});

describe('agents in stored review items', () => {
  it('keeps which agent a task is assigned to and which one wrote a reply', async () => {
    const documents = await seed();
    const reviews = new PrismaReviewCommentRepository(prisma);
    const projectId = domain.ProjectId.create(PROJECTS.first);
    const documentId = domain.DocumentId.create(documents.first);
    const taskId = domain.ReviewCommentId.create(uuid(40));
    const replyId = domain.ReviewCommentId.create(uuid(41));
    const agent = domain.AgentGrantId.create(GRANTS.agent);
    const task = new domain.ReviewComment(taskId, projectId, documentId, null, 'task', 'Fix it', USER, 'open');
    await reviews.create(task);
    task.assign(null, null, agent);
    await reviews.update(task);
    await reviews.create(
      new domain.ReviewComment(replyId, projectId, documentId, taskId, 'comment', 'On it', USER, null, null, null, null, null, null, undefined, null, null, agent),
    );

    const stored = await reviews.findById(projectId, taskId);
    expect([stored?.assigneeId, stored?.assigneeGrantId?.value, stored?.authorGrantId]).toEqual([null, GRANTS.agent, null]);
    const reply = await reviews.findById(projectId, replyId);
    expect([reply?.authorGrantId?.value, reply?.suggestion]).toEqual([GRANTS.agent, null]);
  });
});

describe('Prisma store of what an agent has waiting', () => {
  describeAgentWaitingItemsContract(async () => {
    const documents = await seed();
    return waitingItemsDriver(
      domain,
      {
        waiting: new PrismaAgentWaitingItemsRepository(prisma),
        reviews: new PrismaReviewCommentRepository(prisma),
        pendingActions: new PrismaPendingActionRepository(prisma),
      },
      { projects: PROJECTS, documents, grants: GRANTS, userId: USER.value },
    );
  });
});
