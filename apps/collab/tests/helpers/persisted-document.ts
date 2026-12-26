import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import { FilesystemProjectFileStore, FilesystemYjsStateStore } from '@asciidocollab/infrastructure';
import type { DocumentRepository, FileNodeRepository, GitContentChangeMonitor, ProjectContentWrites } from '@asciidocollab/domain';
import {
  ContentId,
  Document,
  DocumentId,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  MimeType,
  ProjectId,
  YjsStateId,
} from '@asciidocollab/domain';
import { UnloadGuardExtension } from '../../src/extensions/unload-guard';
import { PersistenceExtension } from '../../src/extensions/persistence';

/**
 * A collab server wired to the REAL persistence extension over real filesystem stores, holding one
 * document whose file node can be moved — so a test sees exactly what a reopened room loads (the
 * persisted Yjs state, which outranks the file) and what its writeback puts on disk.
 */
export async function persistedDocumentFixture(
  gitActivity?: GitContentChangeMonitor,
  contentWrites?: ProjectContentWrites,
  extensions: Extension[] = [],
) {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'collab-landing-'));
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const yjsStateId = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');
  const fileNodeId = FileNodeId.create('22222222-e29b-41d4-a716-446655440222');
  const rootFolderId = FileNodeId.create('55555555-e29b-41d4-a716-446655440555');
  const document = new Document(
    DocumentId.create('33333333-e29b-41d4-a716-446655440333'),
    fileNodeId,
    ContentId.create('44444444-e29b-41d4-a716-446655440444'),
    yjsStateId,
    MimeType.create('text/asciidoc'),
  );
  const nodeAt = (filePath: string) =>
    new FileNode(fileNodeId, projectId, rootFolderId, filePath.split('/').at(-1)!, FileNodeType.create('file'), FilePath.create(filePath));
  let fileNode = nodeAt('/intro.adoc');
  const rootFolder = new FileNode(rootFolderId, projectId, null, 'root', FileNodeType.create('folder'), FilePath.create('/'));
  let isDeleted = false;
  let isProjectDeleted = false;
  let otherNodes: FileNode[] = [];
  let databaseError: Error | null = null;
  const answer = <T>(value: T): T => {
    if (databaseError) throw databaseError;
    return value;
  };

  const documentRepository: DocumentRepository = {
    findById: async () => document,
    findByFileNodeId: async () => document,
    findByFileNodeIds: async () => [document],
    save: async () => undefined,
    replaceIfContentId: async () => {
      throw new Error('The collaboration server never saves a document from a content id it read');
    },
    delete: async () => undefined,
    deleteMany: async () => undefined,
    findByYjsStateId: async (id) => answer(id.equals(yjsStateId) && !isDeleted ? document : null),
  };
  const fileNodeRepository: FileNodeRepository = {
    findById: async (id) => answer(id.equals(fileNodeId) && !isDeleted ? fileNode : null),
    findByParentId: async () => [],
    findByProjectId: async () => answer(isProjectDeleted ? [] : [rootFolder, ...(isDeleted ? [] : [fileNode]), ...otherNodes]),
    save: async () => undefined,
    add: async () => null,
    whileInPlace: async (id, work) => {
      const node = answer(id.equals(fileNodeId) && !isDeleted ? fileNode : null);
      return node && { value: await work(node.path) };
    },
    relocate: async () => ({ success: true, value: undefined }),
    move: async () => undefined,
    delete: async () => undefined,
    deleteWithFiles: async () => true,
  };
  const yjsStateStore = new FilesystemYjsStateStore(storageRoot);
  const fileStore = new FilesystemProjectFileStore(storageRoot);
  const persistence = new PersistenceExtension(yjsStateStore, fileStore, documentRepository, fileNodeRepository, gitActivity, contentWrites);
  const server = new Server({ port: 0, debounce: 5, maxDebounce: 50, extensions: [new UnloadGuardExtension(), persistence, ...extensions] });
  const roomName = `${projectId.value}/${yjsStateId.value}`;

  return {
    server,
    persistence,
    documentRepository,
    fileNodeRepository,
    yjsStateStore,
    projectId,
    yjsStateId,
    roomName,
    fileStore,
    /** Re-points the document's file node, as a landed rename does. */
    moveTo(filePath: string) {
      fileNode = nodeAt(filePath);
    },
    /** Deletes the file as the API does: its records first, then what is on disk. */
    async deleteDocument() {
      isDeleted = true;
      await fileStore.remove(projectId, fileNode.path);
      await yjsStateStore.delete(projectId, yjsStateId);
    },
    /** Deletes the whole project in the same order. */
    async deleteProject() {
      isDeleted = true;
      isProjectDeleted = true;
      await fileStore.removeProject(projectId);
      await yjsStateStore.deleteAllForProject(projectId);
    },
    /** Builds the deleted project again under the same ids, as the demo is; null leaves the document out of it. */
    async rebuildProject(content: string | null) {
      isProjectDeleted = false;
      if (content === null) return;
      await fileStore.write(projectId, fileNode.path, Buffer.from(content, 'utf8'));
      isDeleted = false;
    },
    /** Puts a new file's bytes at a path that is free, the first half of creating one. */
    async createBytes(filePath: string, content: string) {
      const created = await fileStore.createExclusive(projectId, FilePath.create(filePath), Buffer.from(content, 'utf8'));
      if (!created.success) throw created.error;
    },
    /** Records a new file or folder at a path, the second half of creating one. */
    recordOther(filePath: string, type: 'file' | 'folder' = 'file') {
      const other = FileNodeId.create('66666666-e29b-41d4-a716-446655440666');
      const name = filePath.split('/').at(-1)!;
      otherNodes = [new FileNode(other, projectId, rootFolderId, name, FileNodeType.create(type), FilePath.create(filePath))];
    },
    /** Has every lookup fail from now on, as while the database is away; null brings it back. */
    failLookups(error: Error | null) {
      databaseError = error;
    },
    /** Everything on disk under the storage root, folders included. */
    async onDisk() {
      for (;;) {
        try {
          const entries = await readdir(storageRoot, { recursive: true });
          return entries.toSorted();
        } catch (error) {
          // A folder was removed between its listing and its own; everything is listed again.
          if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
        }
      }
    },
    /** What is on disk of one folder of the project, itself included, as paths within the project. */
    async folderOnDisk(name: string) {
      const entries = await this.onDisk();
      return entries.map((entry) => entry.slice(projectId.value.length + 1)).filter((entry) => entry === name || entry.startsWith(`${name}/`));
    },
    async fileText(filePath: string) {
      const bytes = await fileStore.read(projectId, FilePath.create(filePath));
      return bytes?.toString('utf8') ?? null;
    },
    async persistedText() {
      const state = await yjsStateStore.load(projectId, yjsStateId);
      if (!state) return null;
      const decoded = new Y.Doc();
      Y.applyUpdate(decoded, state);
      const text = decoded.getText('codemirror').toString();
      decoded.destroy();
      return text;
    },
    async cleanup() {
      await server.destroy();
      await rm(storageRoot, { recursive: true, force: true });
    },
  };
}

/** Opens a session on the room, edits it, and closes it again — leaving persisted Yjs state behind. */
export async function editInSession(server: Server, roomName: string, edit: (text: Y.Text) => void): Promise<void> {
  const session = await server.hocuspocus.openDirectConnection(roomName);
  try {
    await session.transact((document) => edit(document.getText('codemirror')));
  } finally {
    await session.disconnect();
  }
}
