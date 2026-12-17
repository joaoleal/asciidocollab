import {
  GetLineBreakRecoveryUseCase,
  ListLineBreakRecoveriesUseCase,
  MarkLineBreakRecoveryReviewedUseCase,
  RestoreLineBreakTextUseCase,
  type LineBreakRecoveryRepositories,
} from '../../../src/use-cases/content/line-break-recovery';
import type { LineBreakRecovery } from '../../../src/ports/storage/line-break-recovery-store';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryCollaborativeContentWriter } from '../../ports/storage/in-memory-collaborative-content-writer';
import { InMemoryLineBreakRecoveryStore } from '../../ports/storage/in-memory-line-break-recovery-store';
import { ProjectMember } from '../../../src/entities/project-member';
import { FileNode } from '../../../src/entities/file-node';
import { Document } from '../../../src/entities/document';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { Role } from '../../../src/value-objects/identity/role';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { FileNodeNotFoundError } from '../../../src/errors/file-tree/file-node-not-found';
import { LineBreakRecoveryNotFoundError } from '../../../src/errors/content/line-break-recovery-not-found';
import { ContentChangedSinceShownError } from '../../../src/errors/content/content-changed-since-shown';
import { LiveContentUnavailableError } from '../../../src/errors/project/live-content-unavailable';
import { AUDIT_AUTHZ_DENIED, AUDIT_LINE_BREAK_TEXT_RESTORED, AUDIT_LINE_BREAK_TEXT_REVIEWED } from '../../../src/audit-actions';

const editorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const viewerId = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const strangerId = UserId.create('550e8400-e29b-41d4-a716-446655440009');
const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
const otherProjectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440004');
const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');

interface Fixture {
  repos: LineBreakRecoveryRepositories & {
    fileNodeRepo: InMemoryFileNodeRepository;
    documentRepo: InMemoryDocumentRepository;
    recoveryStore: InMemoryLineBreakRecoveryStore;
  };
  audit: InMemoryAuditLogRepository;
  live: InMemoryCollaborativeContentWriter;
}

const recovery = (overrides: Partial<LineBreakRecovery> = {}): LineBreakRecovery => ({
  verdict: 'may-be-affected',
  recordedAt: new Date('2026-12-17T10:00:00Z'),
  asSaved: 'saved\n',
  firstOpened: 'first\n',
  repaired: null,
  replaced: null,
  reviewedAt: null,
  ...overrides,
});

async function addFile(fixture: Fixture, index: number, path: string, project = projectId) {
  const fileNodeId = FileNodeId.create(`aa0e8400-e29b-41d4-a716-44665544000${index}`);
  const yjsStateId = YjsStateId.create(`dd0e8400-e29b-41d4-a716-44665544000${index}`);
  await fixture.repos.fileNodeRepo.save(
    new FileNode(fileNodeId, project, rootId, path.slice(1), FileNodeType.create('file'), FilePath.create(path)),
  );
  await fixture.repos.documentRepo.save(
    new Document(
      DocumentId.create(`bb0e8400-e29b-41d4-a716-44665544000${index}`),
      fileNodeId,
      ContentId.create(`cc0e8400-e29b-41d4-a716-44665544000${index}`),
      yjsStateId,
      MimeType.create('text/asciidoc'),
    ),
  );
  return { fileNodeId, yjsStateId };
}

/** One field of the copy kept of a document. */
async function kept<K extends keyof LineBreakRecovery>(fixture: Fixture, yjsStateId: YjsStateId, field: K) {
  const copy = await fixture.repos.recoveryStore.load(projectId, yjsStateId);
  return copy?.[field];
}

/** The actions recorded in the project's audit log, in order. */
async function auditedActions(fixture: Fixture): Promise<string[]> {
  const entries = await fixture.audit.findByProjectId(projectId);
  return entries.map((entry) => entry.action);
}

async function setup(): Promise<Fixture> {
  const projectMemberRepo = new InMemoryProjectMemberRepository();
  await projectMemberRepo.addMember(new ProjectMember(projectId, editorId, Role.create('editor')));
  await projectMemberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer')));
  return {
    repos: {
      projectMemberRepo,
      fileNodeRepo: new InMemoryFileNodeRepository(),
      documentRepo: new InMemoryDocumentRepository(),
      recoveryStore: new InMemoryLineBreakRecoveryStore(),
    },
    audit: new InMemoryAuditLogRepository(),
    live: new InMemoryCollaborativeContentWriter(),
  };
}

describe('listing the files corrected for misplaced line breaks', () => {
  it('names every file nobody has said is right, by path, for any member', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    const appendix = await addFile(fixture, 2, '/appendix.adoc');
    const checked = await addFile(fixture, 3, '/checked.adoc');
    await fixture.repos.recoveryStore.save(projectId, guide.yjsStateId, recovery({ verdict: 'repaired' }));
    await fixture.repos.recoveryStore.save(projectId, appendix.yjsStateId, recovery());
    await fixture.repos.recoveryStore.save(projectId, checked.yjsStateId, recovery({ reviewedAt: new Date() }));

    const result = await new ListLineBreakRecoveriesUseCase(fixture.repos).execute(viewerId, projectId);

    expect(result).toEqual({
      success: true,
      value: [
        { fileNodeId: appendix.fileNodeId.value, path: '/appendix.adoc', verdict: 'may-be-affected', recordedAt: expect.any(Date) },
        { fileNodeId: guide.fileNodeId.value, path: '/guide.adoc', verdict: 'repaired', recordedAt: expect.any(Date) },
      ],
    });
  });

  it('leaves out a file that was deleted since', async () => {
    const fixture = await setup();
    await fixture.repos.recoveryStore.save(projectId, YjsStateId.create('dd0e8400-e29b-41d4-a716-446655440008'), recovery());

    const result = await new ListLineBreakRecoveriesUseCase(fixture.repos).execute(editorId, projectId);

    expect(result).toEqual({ success: true, value: [] });
  });

  it('leaves out a document that belongs to another project', async () => {
    const fixture = await setup();
    const foreign = await addFile(fixture, 4, '/foreign.adoc', otherProjectId);
    await fixture.repos.recoveryStore.save(projectId, foreign.yjsStateId, recovery());

    const result = await new ListLineBreakRecoveriesUseCase(fixture.repos).execute(editorId, projectId);

    expect(result).toEqual({ success: true, value: [] });
  });

  it('refuses somebody who is not a member', async () => {
    const fixture = await setup();
    const result = await new ListLineBreakRecoveriesUseCase(fixture.repos).execute(strangerId, projectId);
    expect(result.success === false && result.error).toBeInstanceOf(PermissionDeniedError);
  });
});

describe('reading the copy kept of one file', () => {
  it('gives a member the copy', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    await fixture.repos.recoveryStore.save(projectId, guide.yjsStateId, recovery());

    const result = await new GetLineBreakRecoveryUseCase(fixture.repos).execute(viewerId, projectId, guide.fileNodeId);

    expect(result).toEqual({ success: true, value: recovery() });
  });

  it('says so for a file that was never corrected', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    const result = await new GetLineBreakRecoveryUseCase(fixture.repos).execute(viewerId, projectId, guide.fileNodeId);
    expect(result.success === false && result.error).toBeInstanceOf(LineBreakRecoveryNotFoundError);
  });

  it('says so for a file of another project', async () => {
    const fixture = await setup();
    const foreign = await addFile(fixture, 4, '/foreign.adoc', otherProjectId);
    const result = await new GetLineBreakRecoveryUseCase(fixture.repos).execute(viewerId, projectId, foreign.fileNodeId);
    expect(result.success === false && result.error).toBeInstanceOf(FileNodeNotFoundError);
  });

  it('refuses somebody who is not a member', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    const result = await new GetLineBreakRecoveryUseCase(fixture.repos).execute(strangerId, projectId, guide.fileNodeId);
    expect(result.success === false && result.error).toBeInstanceOf(PermissionDeniedError);
  });
});

async function corrected() {
  const fixture = await setup();
  const guide = await addFile(fixture, 1, '/guide.adoc');
  await fixture.repos.recoveryStore.save(projectId, guide.yjsStateId, recovery());
  fixture.live.typeAtEnd(projectId, guide.yjsStateId, 'current\r\n', '');
  const restore = new RestoreLineBreakTextUseCase(fixture.repos, fixture.live, fixture.live, fixture.audit);
  return { fixture, guide, restore };
}

describe('restoring a text from the comparison', () => {
  it('puts the chosen text into the file and keeps the one it replaced', async () => {
    const { fixture, guide, restore } = await corrected();

    const result = await restore.execute(editorId, projectId, guide.fileNodeId, { text: 'first\n', shownCurrent: 'current\n' });

    expect(result).toEqual({ success: true, value: undefined });
    expect(fixture.live.contentFor(projectId, guide.yjsStateId)).toBe('first\n');
    expect(await fixture.repos.recoveryStore.load(projectId, guide.yjsStateId)).toEqual(recovery({ replaced: 'current\n' }));
    expect(await auditedActions(fixture)).toEqual([AUDIT_LINE_BREAK_TEXT_RESTORED]);
  });

  it('refuses, changing nothing, when the file changed after the comparison was shown', async () => {
    const { fixture, guide, restore } = await corrected();

    const result = await restore.execute(editorId, projectId, guide.fileNodeId, { text: 'first\n', shownCurrent: 'older\n' });

    expect(result.success === false && result.error).toBeInstanceOf(ContentChangedSinceShownError);
    expect(fixture.live.contentFor(projectId, guide.yjsStateId)).toBe('current\r\n');
    expect(await fixture.repos.recoveryStore.load(projectId, guide.yjsStateId)).toEqual(recovery());
  });

  it('refuses a viewer, and records the refusal', async () => {
    const { fixture, guide, restore } = await corrected();

    const result = await restore.execute(viewerId, projectId, guide.fileNodeId, { text: 'first\n', shownCurrent: 'current\n' });

    expect(result.success === false && result.error).toBeInstanceOf(PermissionDeniedError);
    expect(fixture.live.contentFor(projectId, guide.yjsStateId)).toBe('current\r\n');
    expect(await auditedActions(fixture)).toEqual([AUDIT_AUTHZ_DENIED]);
  });

  it('says so when the collaboration server cannot be reached', async () => {
    const { fixture, guide, restore } = await corrected();
    fixture.live.failNextRead(new Error('unreachable'));

    const result = await restore.execute(editorId, projectId, guide.fileNodeId, { text: 'first\n', shownCurrent: 'current\n' });

    expect(result.success === false && result.error).toBeInstanceOf(LiveContentUnavailableError);
  });

  it('says so when the text could not be delivered, with the replaced text already kept', async () => {
    const { fixture, guide, restore } = await corrected();
    fixture.live.failNext(new Error('unreachable'));

    const result = await restore.execute(editorId, projectId, guide.fileNodeId, { text: 'first\n', shownCurrent: 'current\n' });

    expect(result.success === false && result.error).toBeInstanceOf(LiveContentUnavailableError);
    expect(await kept(fixture, guide.yjsStateId, 'replaced')).toBe('current\n');
  });

  it('refuses for a file that was never corrected', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    const restore = new RestoreLineBreakTextUseCase(fixture.repos, fixture.live, fixture.live, fixture.audit);

    const result = await restore.execute(editorId, projectId, guide.fileNodeId, { text: 'x', shownCurrent: 'y' });

    expect(result.success === false && result.error).toBeInstanceOf(LineBreakRecoveryNotFoundError);
  });
});

describe('saying a corrected file is right', () => {
  it('stops listing the file and keeps its copy', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    await fixture.repos.recoveryStore.save(projectId, guide.yjsStateId, recovery());

    const result = await new MarkLineBreakRecoveryReviewedUseCase(fixture.repos, fixture.audit).execute(editorId, projectId, guide.fileNodeId);

    expect(result).toEqual({ success: true, value: undefined });
    expect(await kept(fixture, guide.yjsStateId, 'reviewedAt')).toBeInstanceOf(Date);
    expect(await new ListLineBreakRecoveriesUseCase(fixture.repos).execute(editorId, projectId)).toEqual({ success: true, value: [] });
    expect(await auditedActions(fixture)).toEqual([AUDIT_LINE_BREAK_TEXT_REVIEWED]);
  });

  it('refuses a viewer', async () => {
    const fixture = await setup();
    const guide = await addFile(fixture, 1, '/guide.adoc');
    await fixture.repos.recoveryStore.save(projectId, guide.yjsStateId, recovery());

    const result = await new MarkLineBreakRecoveryReviewedUseCase(fixture.repos, fixture.audit).execute(viewerId, projectId, guide.fileNodeId);

    expect(result.success === false && result.error).toBeInstanceOf(PermissionDeniedError);
    expect(await kept(fixture, guide.yjsStateId, 'reviewedAt')).toBeNull();
  });
});
