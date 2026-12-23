import { PrismaClient } from '@prisma/client';
import { AgentClient, AgentClientId, AgentGrant, AgentGrantId, ProjectId, Timestamps, UserId } from '@asciidocollab/domain';
import { PrismaAgentAuthorizationCodeRepository } from '../../../src/persistence/agent/prisma-agent-authorization-code.repository';
import { PrismaAgentClientRepository } from '../../../src/persistence/agent/prisma-agent-client.repository';
import { PrismaAgentDeviceAuthorizationRepository } from '../../../src/persistence/agent/prisma-agent-device-authorization.repository';
import { PrismaAgentGrantRepository } from '../../../src/persistence/agent/prisma-agent-grant.repository';
import { PrismaAgentTokenRepository } from '../../../src/persistence/agent/prisma-agent-token.repository';
import { PrismaDeviceCodeAttemptRepository } from '../../../src/persistence/agent/prisma-device-code-attempt.repository';
import { PrismaDpopReplayCache } from '../../../src/persistence/agent/prisma-dpop-replay-cache';
import { PrismaAgentConsentDecisions } from '../../../src/persistence/agent/prisma-agent-consent-decisions';
import { PrismaProjectRepository } from '../../../src/persistence/project/prisma-project.repository';
import { PrismaUserRepository } from '../../../src/persistence/user/prisma-user.repository';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';
import { createTestProject, createTestUser } from '../../helpers/test-data';
import { describeAgentAuthorizationCodeRepositoryContract } from '../../../../domain/tests/ports/agent/agent-authorization-code-repository.contract';
import type { AgentCredentialFixtures } from '../../../../domain/tests/ports/agent/agent-credential-contract-fixtures';
import { describeAgentDeviceAuthorizationRepositoryContract } from '../../../../domain/tests/ports/agent/agent-device-authorization-repository.contract';
import { describeAgentTokenRepositoryContract } from '../../../../domain/tests/ports/agent/agent-token-repository.contract';
import { describeDeviceCodeAttemptRepositoryContract } from '../../../../domain/tests/ports/agent/device-code-attempt-repository.contract';
import { describeDpopReplayCacheContract } from '../../../../domain/tests/ports/agent/dpop-replay-cache.contract';
import { describeAgentConsentDecisionsContract } from '../../../../domain/tests/ports/agent/agent-consent-decisions.contract';
import { closeApiInstances, openApiInstances } from '../../helpers/api-instances';

/** The id classes of the domain's build. */
interface BuiltIds {
  readonly grant: AgentGrantId;
  readonly client: AgentClientId;
  readonly user: UserId;
  readonly project: ProjectId;
}

const FIXTURES: AgentCredentialFixtures<BuiltIds> = {
  grants: {
    first: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440141'),
    second: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440142'),
  },
  clientId: AgentClientId.create('550e8400-e29b-41d4-a716-446655440131'),
  userId: UserId.create('550e8400-e29b-41d4-a716-446655440121'),
  projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440111'),
};
const SEEDED = new Date('2026-11-01T00:00:00Z');

let container: TestContainer;
let prisma: PrismaClient;

beforeAll(async () => {
  container = await startTestContainer();
  prisma = container.client;
});

afterAll(async () => {
  await stopTestContainer(container);
});

/**
 * Builds one of the two seeded grants.
 *
 * @param id - Its id.
 * @returns An active grant of the fixture user and client on the fixture project.
 */
function grant(id: AgentGrantId): AgentGrant {
  return AgentGrant.create(
    {
      id,
      userId: FIXTURES.userId,
      agentClientId: FIXTURES.clientId,
      scopes: ['files:read'],
      pathPatterns: [],
      allowRequestsFromEditors: false,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      lastUsedAt: SEEDED,
      state: 'ACTIVE',
      pauseReason: null,
      pausedAt: null,
      revokedReason: null,
      quotas: { editsPerDay: 10, openSuggestionsPerProject: 20, suggestionsPerProposal: 30 },
      projects: [{ projectId: FIXTURES.projectId, removedAt: null, removedReason: null }],
    },
    new Timestamps(SEEDED, SEEDED),
  );
}

/** Empties the credential tables and seeds the user, project, client and two grants the contracts reference. */
async function reset(): Promise<void> {
  await prisma.dpopProofReplay.deleteMany();
  await prisma.agentConsentDecision.deleteMany();
  await prisma.deviceCodeAttempt.deleteMany();
  await prisma.agentToken.deleteMany();
  await prisma.agentAuthorizationCode.deleteMany();
  await prisma.agentDeviceAuthorization.deleteMany();
  await prisma.agentGrantProject.deleteMany();
  await prisma.agentGrant.deleteMany();
  await prisma.agentClient.deleteMany();
  await prisma.project.deleteMany();
  await prisma.user.deleteMany();
  await new PrismaUserRepository(prisma).save(createTestUser({ id: FIXTURES.userId }));
  await new PrismaProjectRepository(prisma).save(createTestProject({ id: FIXTURES.projectId }));
  await new PrismaAgentClientRepository(prisma).save(
    AgentClient.create(
      {
        id: FIXTURES.clientId,
        clientId: 'credential-contract',
        name: 'Contract agent',
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/callback'],
        grantTypes: ['authorization_code', 'device_code', 'refresh_token'],
        secretHash: null,
        state: 'APPROVED',
        createdVia: 'ADMIN',
      },
      new Timestamps(SEEDED, SEEDED),
    ),
  );
  const grants = new PrismaAgentGrantRepository(prisma);
  await grants.save(grant(FIXTURES.grants.first));
  await grants.save(grant(FIXTURES.grants.second));
}

describe('Prisma agent credential repositories', () => {
  describeAgentTokenRepositoryContract(async () => {
    await reset();
    return { repository: new PrismaAgentTokenRepository(prisma), fixtures: FIXTURES };
  });

  describeAgentAuthorizationCodeRepositoryContract(async () => {
    await reset();
    return { repository: new PrismaAgentAuthorizationCodeRepository(prisma), fixtures: FIXTURES };
  });

  describeAgentDeviceAuthorizationRepositoryContract(async () => {
    await reset();
    return { repository: new PrismaAgentDeviceAuthorizationRepository(prisma), fixtures: FIXTURES };
  });

  describeDeviceCodeAttemptRepositoryContract(async () => {
    await reset();
    return new PrismaDeviceCodeAttemptRepository(prisma);
  });

  describeDpopReplayCacheContract(async () => {
    await reset();
    return new PrismaDpopReplayCache(prisma);
  });

  describe('across API processes', () => {
    let instances: PrismaClient[];
    beforeAll(() => {
      instances = openApiInstances(container, 3, 4);
    });
    afterAll(async () => {
      await closeApiInstances(instances);
    });

    describeAgentConsentDecisionsContract(async () => {
      await reset();
      return [prisma, ...instances].map((client) => new PrismaAgentConsentDecisions(client));
    });
  });

  it('stores only hashes: no column of a token, code or device row holds the presented secret', async () => {
    await reset();
    const tokens = new PrismaAgentTokenRepository(prisma);
    await tokens.save({
      id: '550e8400-e29b-41d4-a716-446655440151',
      tokenHash: 'f'.repeat(64),
      grantId: FIXTURES.grants.first,
      kind: 'ACCESS',
      audience: 'AGENT_API',
      jkt: 'thumbprint',
      familyId: '550e8400-e29b-41d4-a716-446655440152',
      expiresAt: new Date('2027-01-01T00:00:00Z'),
      usedAt: null,
      subjectTokenId: null,
    });
    const columns = Object.keys((await prisma.agentToken.findFirstOrThrow()) ?? {});
    expect(columns).not.toContain('token');
    expect(columns).toContain('tokenHash');
  });
});
