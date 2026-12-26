import {
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  Project,
  ProjectId,
  ProjectMember,
  ProjectName,
  ProjectRenderConfig,
  ProjectRenderConfigId,
  Role,
  UserId,
} from '@asciidocollab/domain';
import type {
  AuditLogRepository,
  CollaborativeContentEditor,
  CollaborativeContentReader,
  DocumentRepository,
  FileNodeRepository,
  ProjectFileStore,
  ProjectMemberRepository,
  ProjectRenderConfigRepository,
  ProjectRepository,
} from '@asciidocollab/domain';
import { agentPathChanges } from '../../src/di/agent-path-changes';

const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440002');
const actor = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const rootId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440003');
const mainId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440004');
const chapterId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440005');
const imagesId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440006');
const pictureId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440007');

/** A member of the port these use cases never call; reaching it fails the test. */
async function notReached(): Promise<never> {
  throw new Error('not reached by a move or a rename');
}

/**
 * A project whose main file includes the chapter only when the project's render options make it a
 * book, held in maps behind the ports a move and a rename reach.
 */
function bookOnlyWorld() {
  const nodes = new Map<string, FileNode>();
  const bytes = new Map<string, Buffer>();
  const node = (id: FileNodeId, parent: FileNodeId | null, name: string, type: 'file' | 'folder', path: string) =>
    nodes.set(id.value, new FileNode(id, projectId, parent, name, FileNodeType.create(type), FilePath.create(path)));
  node(rootId, null, 'Root', 'folder', '/');
  node(mainId, rootId, 'main.adoc', 'file', '/main.adoc');
  node(chapterId, rootId, 'chapter.adoc', 'file', '/chapter.adoc');
  node(imagesId, rootId, 'img', 'folder', '/img');
  node(pictureId, imagesId, 'a.png', 'file', '/img/a.png');
  bytes.set('/img/a.png', Buffer.from('png'));
  bytes.set('/main.adoc', Buffer.from('= Main\n:imagesdir: img\n\nifeval::["{doctype}" == "book"]\ninclude::chapter.adoc[]\nendif::[]\n'));
  bytes.set('/chapter.adoc', Buffer.from('image::a.png[]\n'));

  const project = new Project(projectId, ProjectName.create('Book'), null, [], rootId);
  project.setMainFile(mainId);
  const member = new ProjectMember(projectId, actor, Role.create('editor'));
  const renderConfig = new ProjectRenderConfig(ProjectRenderConfigId.create('550e8400-e29b-41d4-a716-446655440008'), projectId, { doctype: 'book' });

  const members: ProjectMemberRepository = {
    findByProjectId: notReached,
    findByUserId: notReached,
    findByCompositeKey: async (_project, user) => (user.value === actor.value ? member : null),
    addMember: notReached,
    removeMember: notReached,
    updateRole: notReached,
    findSoleOwnerProjects: notReached,
  };
  const fileNodes: FileNodeRepository = {
    findById: async (id) => nodes.get(id.value) ?? null,
    findByParentId: async (parent) => [...nodes.values()].filter((each) => each.parentId?.value === parent.value),
    findByProjectId: async () => [...nodes.values()],
    save: notReached,
    add: notReached,
    // Only a file is moved here, and nothing is below one.
    relocate: async (saved, _previousPath, moveFiles) => {
      const moved = await moveFiles([saved.path]);
      nodes.set(saved.id.value, saved);
      return moved;
    },
    whileInPlace: async (id, work) => {
      const node = nodes.get(id.value);
      return node ? { value: await work(node.path) } : null;
    },
    move: notReached,
    delete: notReached,
    deleteWithFiles: notReached,
  };
  const fileStore: ProjectFileStore = {
    read: async (_project, path) => bytes.get(path.value) ?? null,
    write: async (_project, path, content) => {
      bytes.set(path.value, content);
    },
    stage: notReached,
    createExclusive: notReached,
    remove: notReached,
    move: async (_project, from, to) => {
      const content = bytes.get(from.value);
      if (content !== undefined) {
        bytes.delete(from.value);
        bytes.set(to.value, content);
      }
      return { success: true, value: undefined };
    },
    mergeDirectory: notReached,
    setAside: notReached,
    listSetAside: notReached,
    createDirectory: notReached,
    removeEmptyDirectory: notReached,
    removeDirectory: notReached,
    removeProject: notReached,
    readStream: notReached,
  };
  const auditLogs: AuditLogRepository = {
    save: async () => undefined,
    findByProjectId: notReached,
    findByUserId: notReached,
    findAll: notReached,
    findWithFilters: notReached,
    findDistinctActionTypes: notReached,
  };
  const documents: DocumentRepository = {
    findById: notReached,
    findByFileNodeId: async () => null,
    findByFileNodeIds: async () => [],
    save: notReached,
    replaceIfContentId: notReached,
    delete: notReached,
    deleteMany: notReached,
    findByYjsStateId: notReached,
  };
  const projects: ProjectRepository = {
    findById: async (id) => (id.value === projectId.value ? project : null),
    findByMemberId: notReached,
    save: notReached,
    archive: notReached,
    restore: notReached,
    delete: notReached,
  };
  const renderConfigs: ProjectRenderConfigRepository = {
    findByProjectId: async (id) => (id.value === projectId.value ? renderConfig : null),
    save: notReached,
  };
  const contentEditor: CollaborativeContentEditor & CollaborativeContentReader = {
    applyEdits: notReached,
    readContent: notReached,
  };

  const useCases = agentPathChanges({
    members, fileNodes, fileStore, auditLogs, documents, contentEditor, projects, renderConfigs, logger: { warn: jest.fn() },
  });
  const chapter = () => bytes.get('/chapter.adoc')?.toString('utf8');
  return { useCases, chapter };
}

describe('agentPathChanges', () => {
  it('rewrites an image in a file the main file includes only under a project render option, on an agent rename', async () => {
    const { useCases, chapter } = bookOnlyWorld();

    const renamed = await useCases.rename.execute(actor, pictureId, 'b.png', projectId);

    expect(renamed).toMatchObject({ success: true, value: { referenceWarnings: [] } });
    expect(chapter()).toBe('image::b.png[]\n');
  });

  it('rewrites an image in a file the main file includes only under a project render option, on an agent move', async () => {
    const { useCases, chapter } = bookOnlyWorld();

    const moved = await useCases.move.execute(actor, projectId, pictureId, rootId);

    expect(moved).toMatchObject({ success: true, value: { referenceWarnings: [] } });
    expect(chapter()).toBe('image::../a.png[]\n');
  });
});
