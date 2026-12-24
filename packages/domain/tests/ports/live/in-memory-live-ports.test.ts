import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { RegionClaim } from '../../../src/value-objects/live/region-claim';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { describeAgentFileActivityStoreContract } from './agent-file-activity-store.contract';
import { liveContractFixtures } from './live-contract-fixtures';
import { describeLiveDocumentGatewayContract } from './live-document-gateway.contract';
import { describeRegionClaimStoreContract } from './region-claim-store.contract';
import { describeRevisionJournalStoreContract } from './revision-journal-store.contract';
import { InMemoryAgentFileActivityStore } from './in-memory-agent-file-activity-store';
import { InMemoryLiveDocumentGateway } from './in-memory-live-document-gateway';
import { InMemoryRegionClaimStore } from './in-memory-region-claim-store';
import { InMemoryRevisionJournalStore } from './in-memory-revision-journal-store';

const fixtures = liveContractFixtures({ ProjectId, YjsStateId, UserId, AgentGrantId, FileNodeId });

describeRevisionJournalStoreContract(fixtures, async () => new InMemoryRevisionJournalStore());
describeAgentFileActivityStoreContract(fixtures, async () => new InMemoryAgentFileActivityStore());
describeRegionClaimStoreContract(fixtures, (properties) => RegionClaim.create(properties), async () => new InMemoryRegionClaimStore());
describeLiveDocumentGatewayContract(fixtures, async () => {
  const gateway = new InMemoryLiveDocumentGateway();
  return {
    gateway,
    seed: async (document, text) => gateway.seed(document, text),
    close: async () => undefined,
  };
});
