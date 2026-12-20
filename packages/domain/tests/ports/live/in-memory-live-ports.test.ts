import { describeAgentFileActivityStoreContract } from './agent-file-activity-store.contract';
import { describeLiveDocumentGatewayContract } from './live-document-gateway.contract';
import { describeRevisionJournalStoreContract } from './revision-journal-store.contract';
import { InMemoryAgentFileActivityStore } from './in-memory-agent-file-activity-store';
import { InMemoryLiveDocumentGateway } from './in-memory-live-document-gateway';
import { InMemoryRevisionJournalStore } from './in-memory-revision-journal-store';

describeRevisionJournalStoreContract(async () => new InMemoryRevisionJournalStore());
describeAgentFileActivityStoreContract(async () => new InMemoryAgentFileActivityStore());
describeLiveDocumentGatewayContract(async () => {
  const gateway = new InMemoryLiveDocumentGateway();
  return {
    gateway,
    seed: async (document, text) => gateway.seed(document, text),
    close: async () => undefined,
  };
});
