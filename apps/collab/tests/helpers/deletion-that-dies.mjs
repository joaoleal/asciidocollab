/**
 * Deletes a node as the API does, in a process of its own that kills itself at a given step. Run by
 * `shared-project.ts` with the built packages.
 */
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@asciidocollab/db';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  FilesystemProjectFileStore,
  FilesystemYjsStateStore,
  PrismaAuditLogRepository,
  PrismaDocumentRepository,
  PrismaFileNodeRepository,
  PrismaProjectMemberRepository,
} from '@asciidocollab/infrastructure';
import { DeleteFileUseCase, FileNodeId, ProjectId, UserId } from '@asciidocollab/domain';

const [databaseUrl, storageRoot, projectId, actorId, nodeId, step] = process.argv.slice(2);

/** Ends the process as a crash does when this is the step it is to die at. */
async function dieAt(here) {
  if (step !== here) return;
  process.kill(process.pid, 'SIGKILL');
  await new Promise(() => {});
}

const database = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const files = new FilesystemProjectFileStore(storageRoot);
const setAside = files.setAside.bind(files);
files.setAside = async (...place) => {
  await dieAt('before the files are set aside');
  const aside = await setAside(...place);
  await dieAt('before the deletion is saved');
  return {
    ...aside,
    discard: async () => {
      await dieAt('before the files are removed');
      if (step === 'while the files are removed') {
        const directory = path.join(storageRoot, projectId, '.collab', 'deleted');
        const [first] = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
        await rm(path.join(first.parentPath, first.name));
        await dieAt(step);
      }
      await aside.discard();
    },
  };
};
const deleting = new DeleteFileUseCase(
  new PrismaProjectMemberRepository(database),
  new PrismaFileNodeRepository(database),
  new PrismaDocumentRepository(database),
  new PrismaAuditLogRepository(database),
  files,
  new FilesystemYjsStateStore(storageRoot),
);
await deleting.execute(UserId.create(actorId), FileNodeId.create(nodeId), ProjectId.create(projectId));
process.stderr.write(`The deletion ended before it could die: ${step}\n`);
process.exit(1);
