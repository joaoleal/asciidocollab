import { Document } from '../../../src/entities/document';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { RecordAgentFileActivityUseCase } from '../../../src/use-cases/live/record-agent-file-activity';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { DOCUMENT, GRANT, PROJECT, liveWorld } from './live-world';

const TEXT_FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440057');
const IMAGE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440058');

/** Builds the live side with one text file whose document is known. */
async function setUp() {
  const world = liveWorld();
  const documents = new InMemoryDocumentRepository();
  await documents.save(
    new Document(
      DocumentId.create('550e8400-e29b-41d4-a716-446655440059'),
      TEXT_FILE,
      ContentId.create('550e8400-e29b-41d4-a716-44665544005a'),
      DOCUMENT.yjsStateId,
      MimeType.create('text/asciidoc'),
    ),
  );
  return { world, useCase: new RecordAgentFileActivityUseCase({ activity: world.activity, documents, clock: world.clock }) };
}

describe('RecordAgentFileActivityUseCase', () => {
  it("records an agent's read of a text file against its live document, which keeps its journal", async () => {
    const { world, useCase } = await setUp();
    await useCase.execute({ projectId: PROJECT, grantId: GRANT, fileNodeId: TEXT_FILE });
    expect(await world.activity.isInUse(DOCUMENT, world.clock.now())).toBe(true);
  });

  it('records a read of a binary file for the active-agent list only', async () => {
    const { world, useCase } = await setUp();
    await useCase.execute({ projectId: PROJECT, grantId: GRANT, fileNodeId: IMAGE });
    const [agent] = await world.activity.activeAgents(PROJECT, world.clock.now());
    expect(agent.fileNodeIds.map((id) => id.value)).toEqual([IMAGE.value]);
    expect(await world.activity.lastActivityAt(DOCUMENT)).toBeNull();
  });

  it('records a request that names no file, which keeps no journal', async () => {
    const { world, useCase } = await setUp();
    await useCase.execute({ projectId: PROJECT, grantId: GRANT, fileNodeId: null });
    const [agent] = await world.activity.activeAgents(PROJECT, world.clock.now());
    expect(agent.grantId.value).toBe(GRANT.value);
    expect(agent.fileNodeIds).toEqual([]);
    expect(await world.activity.isInUse(DOCUMENT, world.clock.now())).toBe(false);
  });
});
