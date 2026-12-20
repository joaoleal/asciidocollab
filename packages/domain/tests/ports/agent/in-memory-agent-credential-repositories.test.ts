import { AgentClientId, AgentGrantId, ProjectId, UserId } from '../../../src';
import { describeAgentAuthorizationCodeRepositoryContract } from './agent-authorization-code-repository.contract';
import type { AgentCredentialFixtures } from './agent-credential-contract-fixtures';

/** The id classes of the domain's source. */
interface SourceIds {
  readonly grant: AgentGrantId;
  readonly client: AgentClientId;
  readonly user: UserId;
  readonly project: ProjectId;
}
import { describeAgentDeviceAuthorizationRepositoryContract } from './agent-device-authorization-repository.contract';
import { describeAgentTokenRepositoryContract } from './agent-token-repository.contract';
import { describeDeviceCodeAttemptRepositoryContract } from './device-code-attempt-repository.contract';
import { InMemoryAgentAuthorizationCodeRepository } from './in-memory-agent-authorization-code.repository';
import { InMemoryAgentDeviceAuthorizationRepository } from './in-memory-agent-device-authorization.repository';
import { InMemoryAgentTokenRepository } from './in-memory-agent-token.repository';
import { InMemoryDeviceCodeAttemptRepository } from './in-memory-device-code-attempt.repository';

const FIXTURES: AgentCredentialFixtures<SourceIds> = {
  grants: {
    first: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440041'),
    second: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440042'),
  },
  clientId: AgentClientId.create('550e8400-e29b-41d4-a716-446655440031'),
  userId: UserId.create('550e8400-e29b-41d4-a716-446655440021'),
  projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440011'),
};

describeAgentTokenRepositoryContract(async () => ({ repository: new InMemoryAgentTokenRepository(), fixtures: FIXTURES }));
describeAgentAuthorizationCodeRepositoryContract(async () => ({
  repository: new InMemoryAgentAuthorizationCodeRepository(),
  fixtures: FIXTURES,
}));
describeAgentDeviceAuthorizationRepositoryContract(async () => ({
  repository: new InMemoryAgentDeviceAuthorizationRepository(),
  fixtures: FIXTURES,
}));
describeDeviceCodeAttemptRepositoryContract(async () => new InMemoryDeviceCodeAttemptRepository());
