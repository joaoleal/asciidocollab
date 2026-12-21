import { Document, DocumentId, ContentId, MimeType, ReadFilePresenceUseCase, UserId } from '../../../src';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { ALICE, DOCUMENT, PROJECT } from './live-world';
import { EDITOR, FILE, presenceWorld, SECOND_FILE, WRITER } from './presence-world';

const BOB = UserId.create('550e8400-e29b-41d4-a716-446655440071');

async function world() {
  const live = await presenceWorld();
  const documents = new InMemoryDocumentRepository();
  const id = '550e8400-e29b-41d4-a716-446655440070';
  await documents.save(new Document(DocumentId.create(id), FILE, ContentId.create(id), DOCUMENT.yjsStateId, MimeType.create('text/asciidoc')));
  return { ...live, read: new ReadFilePresenceUseCase({ ...live, documents }) };
}

describe('ReadFilePresenceUseCase', () => {
  it('lists the agents on a file with the lines they claimed there, and the people with the line they are in', async () => {
    const live = await world();
    await live.show('s1', WRITER, [live.lines(2, 3)]);
    await live.show('s2', { ...EDITOR, files: WRITER.files.slice(1) }, []);
    const until = new Date(live.clock.now().getTime() + 300_000);
    live.gateway.openFor(DOCUMENT, [{ userId: ALICE.userId, cursor: 12 }, { userId: BOB, cursor: null }]);
    expect(await live.read.execute(PROJECT, FILE)).toEqual({
      agents: [{ agentName: 'Writer', onBehalfOf: 'Alice', activity: 'EDITING', claims: [{ lines: { from: 2, to: 3 }, until }] }],
      people: [{ userId: ALICE.userId, line: 3 }, { userId: BOB, line: null }],
    });
  });

  it('shows no claim that lapsed and no session of another project', async () => {
    const live = await world();
    await live.show('s1', WRITER, [live.lines(2, 3)]);
    live.clock.advance(300_000);
    expect(await live.read.execute(PROJECT, FILE)).toMatchObject({ agents: [{ claims: [] }] });
    expect(await live.read.execute(ProjectId.create('550e8400-e29b-41d4-a716-446655440099'), FILE)).toEqual({ agents: [], people: [] });
  });

  it('finds nobody in a file without a live document', async () => {
    const live = await world();
    await live.show('s1', WRITER, []);
    expect(await live.read.execute(PROJECT, SECOND_FILE)).toEqual({ agents: [], people: [] });
  });
});
