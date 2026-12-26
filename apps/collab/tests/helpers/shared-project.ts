import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Server } from '@hocuspocus/server';
import type * as Y from 'yjs';
import { PrismaClient } from '@asciidocollab/db';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  FilesystemProjectFileStore,
  FilesystemYjsStateStore,
  PrismaAssetRepository,
  PrismaAuditLogRepository,
  PrismaDocumentRepository,
  PrismaFileNodeRepository,
  PrismaGitContentChangeMonitor,
  PrismaProjectContentWrites,
  PrismaProjectMemberRepository,
  PrismaProjectRepository,
  PrismaUserRepository,
} from '@asciidocollab/infrastructure';
import {
  ContentId,
  CreateFileUseCase,
  DeleteFileUseCase,
  Document,
  DocumentId,
  Email,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  MimeType,
  MoveFileUseCase,
  Project,
  ProjectId,
  ProjectMember,
  ProjectName,
  RenameFileUseCase,
  SettleSetAsideFilesUseCase,
  Role,
  User,
  UserId,
  YjsStateId,
  type ProjectFileStore,
} from '@asciidocollab/domain';
import { startTestContainer, stopTestContainer } from '@asciidocollab/testing';
import { UnloadGuardExtension } from '../../src/extensions/unload-guard';
import { PersistenceExtension } from '../../src/extensions/persistence';

/** The value of a result that has to be a success. */
function unwrap<T>(result: { success: true; value: T } | { success: false; error: Error }): T {
  if (!result.success) throw result.error;
  return result.value;
}

/** A file in the project, and the room its text is edited in. */
export interface SharedFile {
  /** Its node, which keeps its id wherever it goes. */
  readonly id: FileNodeId;
  /** The room. */
  readonly roomName: string;
}

/**
 * One project as the API and the collaboration server share it: a real database, each side with a client
 * of its own, and real files. The API side renames, moves and deletes; the collaboration side is a server
 * people type into, whose write-backs follow within milliseconds.
 */
export async function sharedProject() {
  const database = await startTestContainer();
  const { container } = database;
  const databaseUrl = `postgresql://test:test@${container.getHost()}:${container.getMappedPort(5432)}/test`;
  const connect = (name: string) => new PrismaClient({ adapter: new PrismaPg(`${databaseUrl}?application_name=${name}`) });
  const apiDatabase = connect('api');
  const collabDatabase = connect('collab');
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'shared-project-'));

  const actorId = UserId.create(randomUUID());
  const projectId = ProjectId.create(randomUUID());
  const rootId = FileNodeId.create(randomUUID());
  const nodes = new PrismaFileNodeRepository(apiDatabase);
  const documents = new PrismaDocumentRepository(apiDatabase);
  const members = new PrismaProjectMemberRepository(apiDatabase);
  const auditLog = new PrismaAuditLogRepository(apiDatabase);
  const files = new FilesystemProjectFileStore(storageRoot);
  const states = new FilesystemYjsStateStore(storageRoot);
  await new PrismaUserRepository(apiDatabase).save(new User(actorId, Email.create('ana@example.com'), 'Ana', 'hash', [], null, null, false));
  const projects = new PrismaProjectRepository(apiDatabase);
  await projects.save(new Project(projectId, ProjectName.create('Handbook'), null, [], null));
  await members.addMember(new ProjectMember(projectId, actorId, Role.create('owner')));
  await nodes.save(new FileNode(rootId, projectId, null, 'root', FileNodeType.create('folder'), FilePath.create('/')));

  const persistence = new PersistenceExtension(
    new FilesystemYjsStateStore(storageRoot),
    new FilesystemProjectFileStore(storageRoot),
    new PrismaDocumentRepository(collabDatabase),
    new PrismaFileNodeRepository(collabDatabase),
    new PrismaGitContentChangeMonitor(collabDatabase),
    new PrismaProjectContentWrites(collabDatabase),
  );
  const server = new Server({ port: 0, debounce: 2, maxDebounce: 10, extensions: [new UnloadGuardExtension(), persistence] });

  const pathOf = async (id: FileNodeId) => {
    const node = await nodes.findById(id);
    return node?.path.value ?? null;
  };

  return {
    rootId,
    projectId,
    persistence,
    server,
    files,
    /** Files whose move succeeds but takes the API's database connection with it, before the new path is saved. */
    filesThatLoseTheDatabase(): ProjectFileStore {
      const losing = new FilesystemProjectFileStore(storageRoot);
      let isLost = false;
      const { move } = files;
      losing.move = async (...place) => {
        const moved = await move.apply(files, place);
        if (!isLost) {
          isLost = true;
          await collabDatabase.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'api' AND state = 'idle in transaction'`;
        }
        return moved;
      };
      return losing;
    },
    pathOf,
    /** Adds a folder. */
    async addFolder(parentId: FileNodeId, folderPath: string): Promise<FileNodeId> {
      const id = FileNodeId.create(randomUUID());
      await files.createDirectory(projectId, FilePath.create(folderPath));
      await nodes.save(new FileNode(id, projectId, parentId, folderPath.split('/').at(-1)!, FileNodeType.create('folder'), FilePath.create(folderPath)));
      return id;
    },
    /** Adds a text file nobody has opened yet. */
    async addFile(parentId: FileNodeId, filePath: string, text: string): Promise<SharedFile> {
      const id = FileNodeId.create(randomUUID());
      const stateId = YjsStateId.create(randomUUID());
      unwrap(await files.createExclusive(projectId, FilePath.create(filePath), Buffer.from(text, 'utf8')));
      await nodes.save(new FileNode(id, projectId, parentId, filePath.split('/').at(-1)!, FileNodeType.create('file'), FilePath.create(filePath)));
      await documents.save(new Document(DocumentId.create(randomUUID()), id, ContentId.create(randomUUID()), stateId, MimeType.create('text/asciidoc')));
      return { id, roomName: `${projectId.value}/${stateId.value}` };
    },
    /** Creates a file as the API does. */
    async create(parentId: FileNodeId, name: string, text: string): Promise<FileNodeId> {
      const creating = new CreateFileUseCase(members, nodes, documents, new PrismaAssetRepository(apiDatabase), files, auditLog);
      const created = unwrap(await creating.execute(actorId, projectId, parentId, name, MimeType.create('text/asciidoc'), Buffer.from(text, 'utf8')));
      return created.fileNodeId;
    },
    /** Renames as the API does; `fileStore` replaces its way to the disk. */
    async rename(id: FileNodeId, name: string, fileStore: ProjectFileStore = files) {
      return unwrap(await new RenameFileUseCase(members, nodes, auditLog, fileStore).execute(actorId, id, name, projectId));
    },
    /** Moves as the API does. */
    async move(id: FileNodeId, parentId: FileNodeId) {
      return unwrap(await new MoveFileUseCase(members, nodes, files, auditLog).execute(actorId, projectId, id, parentId));
    },
    /** Deletes as the API does. */
    async remove(id: FileNodeId) {
      return unwrap(await new DeleteFileUseCase(members, nodes, documents, auditLog, files, states).execute(actorId, id, projectId));
    },
    /** Deletes in a process of its own, which dies at the step; answers with what it said of itself, nothing when it died. */
    async removeAndDie(id: FileNodeId, step: string): Promise<string> {
      const script = path.join(process.cwd(), 'tests/helpers/deletion-that-dies.mjs');
      const child = spawn(process.execPath, [script, databaseUrl, storageRoot, projectId.value, actorId.value, id.value, step], {
        env: { ...process.env, NODE_OPTIONS: '' },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let said = '';
      child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString('utf8'); });
      const signal = await new Promise((resolve) => child.once('close', (_code, by) => resolve(by)));
      return signal === 'SIGKILL' ? '' : `${String(signal)} ${said}`;
    },
    /** Does what the API does when it starts again. */
    settle() {
      return new SettleSetAsideFilesUseCase({ fileNodeRepo: nodes, projectRepo: projects, fileStore: files }).execute();
    },
    /** How much is set aside for deletions. */
    async setAside(): Promise<number> {
      const aside = await files.listSetAside();
      return aside.length;
    },
    /**
     * Types a word at a time into a room until told to stop, then closes it.
     *
     * @returns A function that stops, and answers with every word typed.
     */
    async type(file: SharedFile): Promise<() => Promise<string[]>> {
      const session = await server.hocuspocus.openDirectConnection(file.roomName);
      const words: string[] = [];
      let isStopped = false;
      const typing = (async () => {
        while (!isStopped) {
          const word = `word${words.length}`;
          await session.transact((document: Y.Doc) => {
            const text = document.getText('codemirror');
            text.insert(text.length, `${word}\n`);
          });
          words.push(word);
          await new Promise((resolve) => setTimeout(resolve, 3));
        }
      })();
      return async () => {
        isStopped = true;
        await typing;
        await session.disconnect();
        return words;
      };
    },
    /** Opens a room, and answers with the text a person would see in it. */
    async open(file: SharedFile): Promise<string> {
      const session = await server.hocuspocus.openDirectConnection(file.roomName);
      let text = '';
      await session.transact((document: Y.Doc) => {
        text = document.getText('codemirror').toString();
      });
      await session.disconnect();
      return text;
    },
    /** What the file of a node holds on disk, at the path the database has for it. */
    async textOnDisk(id: FileNodeId): Promise<string | null> {
      const at = await pathOf(id);
      const bytes = at === null ? null : await files.read(projectId, FilePath.create(at));
      return bytes?.toString('utf8') ?? null;
    },
    /** What is on disk without a record, and what is recorded but not on disk. */
    async differences(): Promise<{ orphans: string[]; missing: string[] }> {
      const all = await nodes.findByProjectId(projectId);
      const recorded = all.map((node) => node.path.value).filter((nodePath) => nodePath !== '/');
      const entries = await readdir(path.join(storageRoot, projectId.value), { recursive: true });
      const onDisk = entries.map((entry) => `/${entry}`).filter((entry) => !entry.startsWith('/.collab'));
      return {
        orphans: onDisk.filter((entry) => !recorded.includes(entry)).toSorted(),
        missing: recorded.filter((entry) => !onDisk.includes(entry)).toSorted(),
      };
    },
    async cleanup() {
      await server.destroy();
      await Promise.all([apiDatabase.$disconnect(), collabDatabase.$disconnect()]);
      await stopTestContainer(database);
      await rm(storageRoot, { recursive: true, force: true });
    },
  };
}
