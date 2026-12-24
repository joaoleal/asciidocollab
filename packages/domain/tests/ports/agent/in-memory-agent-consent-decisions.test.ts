import { describeAgentConsentDecisionsContract } from './agent-consent-decisions.contract';
import { InMemoryAgentConsentDecisions } from './in-memory-agent-consent-decisions';

describeAgentConsentDecisionsContract(async () => [new InMemoryAgentConsentDecisions()]);
