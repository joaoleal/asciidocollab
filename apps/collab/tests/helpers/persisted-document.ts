import { mkdtemp, rm } from 'node:fs/promises';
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
    findByYjsStateId: async (id) => (id.equals(yjsStateId) ? document : null),
  };
  const fileNodeRepository: FileNodeRepository = {
    findById: async (id) => (id.equals(fileNodeId) ? fileNode : null),
    findByParentId: async () => [],
    findByProjectId: async () => [fileNode],
    save: async () => undefined,
    move: async () => undefined,
    delete: async () => undefined,
    deleteMany: async () => undefined,
  };
  const yjsStateStore = new FilesystemYjsStateStore(storageRoot);
  const fileStore = new FilesystemProjectFileStore(storageRoot);
  const persistence = new PersistenceExtension(yjsStateStore, fileStore, documentRepository, fileNodeRepository, gitActivity, contentWrites);
  const server = new Server({ port: 0, debounce: 5, maxDebounce: 50, extensions: [new UnloadGuardExtension(), persistence, ...extensions] });
  const roomName = `${projectId.value}/${yjsStateId.value}`;

  return {
    server,
    persistence,
    yjsStateStore,
    projectId,
    yjsStateId,
    roomName,
    fileStore,
    /** Re-points the document's file node, as a landed rename does. */
    moveTo(filePath: string) {
      fileNode = nodeAt(filePath);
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
