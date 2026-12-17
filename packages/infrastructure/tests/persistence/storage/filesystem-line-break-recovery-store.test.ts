import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProjectId, YjsStateId, type LineBreakRecovery } from '@asciidocollab/domain';
import { FilesystemLineBreakRecoveryStore } from '../../../src/persistence/storage/filesystem-line-break-recovery-store';

const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440001');
const otherProjectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440005');
const first = YjsStateId.create('660e8400-e29b-41d4-a716-446655440002');
const second = YjsStateId.create('660e8400-e29b-41d4-a716-446655440003');

const copy: LineBreakRecovery = {
  verdict: 'may-be-affected',
  recordedAt: new Date('2026-12-17T10:00:00.000Z'),
  asSaved: 'as saved\n',
  firstOpened: 'first\n',
  repaired: null,
  replaced: null,
  reviewedAt: null,
};

describe('FilesystemLineBreakRecoveryStore', () => {
  let storageRoot: string;
  let store: FilesystemLineBreakRecoveryStore;
  const directory = () => path.join(storageRoot, projectId.value, '.collab', 'line-breaks');

  beforeEach(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), 'asciidocollab-line-breaks-test-'));
    store = new FilesystemLineBreakRecoveryStore(storageRoot);
  });

  afterEach(async () => {
    await rm(storageRoot, { recursive: true, force: true });
  });

  it('has nothing for a document that was never corrected', async () => {
    expect(await store.load(projectId, first)).toBeNull();
    expect(await store.list(projectId)).toEqual([]);
  });

  it('gives back what it kept, dates included, and replaces an earlier copy', async () => {
    await store.save(projectId, first, copy);
    const reviewed = { ...copy, verdict: 'repaired', repaired: 'repaired\n', replaced: 'before\n', reviewedAt: new Date('2026-12-18T09:00:00.000Z') } satisfies LineBreakRecovery;
    await store.save(projectId, first, reviewed);

    expect(await store.load(projectId, first)).toEqual(reviewed);
  });

  it('keeps the copies under the project\'s .collab directory, and leaves no partial file behind', async () => {
    await store.save(projectId, first, copy);
    expect(await readdir(directory())).toEqual([`${first.value}.json`]);
  });

  it('lists the copies of one project only', async () => {
    await store.save(projectId, first, copy);
    await store.save(projectId, second, { ...copy, verdict: 'repaired' });
    await store.save(otherProjectId, first, copy);

    const listed = await store.list(projectId);

    expect(listed.map((entry) => [entry.yjsStateId.value, entry.recovery.verdict]).toSorted()).toEqual([
      [first.value, 'may-be-affected'],
      [second.value, 'repaired'],
    ]);
  });

  it('skips a partial file a crash left behind', async () => {
    await store.save(projectId, first, copy);
    await writeFile(path.join(directory(), `.${second.value}.abc.partial`), '{"verd');

    const listed = await store.list(projectId);
    expect(listed.map((entry) => entry.yjsStateId.value)).toEqual([first.value]);
  });

  it('refuses a file that is not a kept copy, rather than reporting none', async () => {
    await mkdir(directory(), { recursive: true });
    await writeFile(path.join(directory(), `${first.value}.json`), '{"verdict":"fine"}');

    await expect(store.load(projectId, first)).rejects.toThrow('Not a kept copy');
  });
});
