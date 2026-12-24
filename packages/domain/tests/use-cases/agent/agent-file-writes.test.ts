import { createHash } from 'node:crypto';
import {
  AgentRefusedError,
  CreateAgentFile,
  DeleteAgentFile,
  FileConflictError,
  FileNodeId,
  FilePath,
  GetAgentPendingAction,
  GitOperationInProgressError,
  MoveAgentFile,
  MAX_EDITABLE_TEXT_BYTES,
  TextTooLargeToEditError,
  UploadTooLargeError,
  ValidationError,
} from '../../../src';
import type { DomainError, Result } from '../../../src';
import {
  AUDIT_AGENT_FILE_CREATED,
  AUDIT_AGENT_FILE_DELETED,
  AUDIT_AGENT_FILE_MOVED,
  AUDIT_FILE_CREATED,
} from '../../../src/audit-actions';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { fileWorld, UPLOAD_LIMIT, type FileWorld } from './agent-file-world';

const REQUEST = { principal: { grantId: GRANT } };
const DAY = '2026-12-10';

async function errorOf<T>(result: Promise<Result<T, DomainError>>): Promise<DomainError> {
  const settled = await result;
  if (settled.success) throw new Error('expected a refusal');
  return settled.error;
}

async function reasonOf<T>(result: Promise<Result<T, DomainError>>): Promise<string> {
  const error = await errorOf(result);
  if (!(error instanceof AgentRefusedError)) throw new Error(`expected a refusal, got ${error.name}`);
  return error.refusal.reason;
}

async function valueOf<T>(result: Promise<Result<T, DomainError>>): Promise<T> {
  const settled = await result;
  if (!settled.success) throw new Error(`expected success, got ${settled.error.name}: ${settled.error.message}`);
  return settled.value;
}

async function actions(world: FileWorld): Promise<string[]> {
  const entries = await world.audit.findAll();
  return entries.map(({ action }) => action);
}

async function entryOf(world: FileWorld, action: string) {
  const entries = await world.audit.findAll();
  return entries.find((entry) => entry.action === action);
}

function agentEvents(world: FileWorld) {
  return world.events.published.flatMap(({ event }) => (event.type === 'agent-file-changed' ? [event] : []));
}

/** Takes the project's switch away while the request is charged, between the two authorizations. */
function revokeWhileCharging(world: FileWorld, change: Parameters<FileWorld['setPolicy']>[0]): FileWorld['files'] {
  return {
    ...world.files,
    consumeQuota: {
      charge: (command, write, applied) =>
        world.files.consumeQuota.charge(
          command,
          async () => {
            await world.setPolicy(change);
            return write();
          },
          applied,
        ),
    },
  };
}

/** Makes the instance require approval while the request is charged, between the two authorizations. */
function requireApprovalWhileCharging(world: FileWorld): FileWorld['files'] {
  return {
    ...world.files,
    consumeQuota: {
      charge: (command, write, applied) =>
        world.files.consumeQuota.charge(
          command,
          async () => {
            await world.settings.setMode('approval_required');
            return write();
          },
          applied,
        ),
    },
  };
}

const create = (world: FileWorld, path: string, content = '= New\n', files = world.files) =>
  new CreateAgentFile(files).execute(REQUEST, { projectId: PROJECT, path, content });

const remove = (world: FileWorld, fileNodeId: FileNodeId, files = world.files) =>
  new DeleteAgentFile(files).execute(REQUEST, { projectId: PROJECT, fileNodeId });

const move = (world: FileWorld, fileNodeId: FileNodeId, newPath: string, files = world.files) =>
  new MoveAgentFile(files).execute(REQUEST, { projectId: PROJECT, fileNodeId, newPath });

const readBack = (world: FileWorld, actionId: Parameters<GetAgentPendingAction['execute']>[1]['actionId']) =>
  new GetAgentPendingAction({ ...world.files, pendingActions: world.pendingActions }).execute(REQUEST, { projectId: PROJECT, actionId });

async function narrowTo(world: FileWorld, pathPatterns: string[]): Promise<void> {
  const grant = await world.grants.findById(GRANT);
  if (grant === null) throw new Error('no grant');
  await world.grants.save(grant.narrow({ pathPatterns }, NOW));
}

describe('CreateAgentFile', () => {
  it('creates the text file through the people’s file creation, recorded as the agent’s', async () => {
    const world = await fileWorld();
    await world.folder('chapters', 700);
    const result = await valueOf(create(world, 'chapters/new.adoc', '= New\n\nText.\n'));
    if (result.kind !== 'applied') throw new Error('expected the file to be created');
    expect(result.value.path).toBe('chapters/new.adoc');
    const stored = await world.stored('chapters/new.adoc');
    expect(stored?.toString()).toBe('= New\n\nText.\n');
    expect(await world.documents.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
    expect(await actions(world)).toEqual([AUDIT_FILE_CREATED, AUDIT_AGENT_FILE_CREATED]);
    const [, entry] = await world.audit.findAll();
    expect(entry.userId?.equals(USER)).toBe(true);
    expect(entry.metadata).toMatchObject({ via: 'agent', grantId: GRANT.value, agentName: 'Writer', path: 'chapters/new.adoc' });
    expect(agentEvents(world)).toEqual([
      { type: 'agent-file-changed', change: 'created', fileNodeId: result.value.fileNodeId.value, grantId: GRANT.value, approved: false },
    ]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(1);
  });

  it('creates at the top of the project, with or without a leading slash', async () => {
    const world = await fileWorld();
    const result = await valueOf(create(world, '/notes.adoc'));
    expect(result.kind === 'applied' && result.value.path).toBe('notes.adoc');
  });

  it.each([['an empty', ''], ['a blank', ' \n\n']])('keeps %s file for approval like any other, saying there is nothing in it', async (_name, content) => {
    const world = await fileWorld();
    const result = await valueOf(create(world, 'notes.adoc', content, requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.effects).toEqual([`Creates notes.adoc (${content.length} bytes)`, '(nothing but blank space)']);
  });

  it('answers a path outside the grant’s paths as it answers a missing folder, creating nothing', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['chapters/**'] } });
    await world.folder('chapters', 700);
    await world.folder('private', 701);
    expect(await reasonOf(create(world, 'private/new.adoc'))).toBe('not_in_grant');
    expect(await reasonOf(create(world, 'chapters/missing/new.adoc'))).toBe('not_in_grant');
    expect(await world.nodeAt('private/new.adoc')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses a picture, a PDF or a page by name, since those are uploaded and checked as bytes', async () => {
    const world = await fileWorld();
    for (const path of ['cover.png', 'book.pdf', 'index.html', 'drawing.svg']) {
      expect(await errorOf(create(world, path))).toBeInstanceOf(ValidationError);
    }
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses a path into git’s own folder, and a folder path', async () => {
    const world = await fileWorld();
    expect(await errorOf(create(world, '.git/config'))).toBeInstanceOf(ValidationError);
    expect(await errorOf(create(world, 'chapters/'))).toBeInstanceOf(ValidationError);
  });

  it('refuses text too large to be edited, which would be stored as a plain file, on every instance', async () => {
    const world = await fileWorld();
    const files = { ...world.files, validation: { check: world.files.validation.check, limitBytes: async () => 2 * MAX_EDITABLE_TEXT_BYTES } };
    const large = 'x'.repeat(MAX_EDITABLE_TEXT_BYTES + 1);
    expect(await errorOf(create(world, 'data.csv', large, files))).toEqual(new TextTooLargeToEditError(MAX_EDITABLE_TEXT_BYTES));
    // Counted in bytes: half as many characters of two bytes each.
    expect(await errorOf(create(world, 'notes.txt', 'é'.repeat(MAX_EDITABLE_TEXT_BYTES / 2 + 1), files))).toBeInstanceOf(TextTooLargeToEditError);
    await world.settings.setMode('approval_required');
    expect(await errorOf(create(world, 'data.csv', large, files))).toBeInstanceOf(TextTooLargeToEditError);
    expect(await world.nodeAt('data.csv')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it.each([
    ['data.csv', MAX_EDITABLE_TEXT_BYTES],
    ['book.adoc', MAX_EDITABLE_TEXT_BYTES + 1],
  ])('creates %s of %i bytes, which can be edited', async (path, length) => {
    const world = await fileWorld();
    const files = { ...world.files, validation: { check: world.files.validation.check, limitBytes: async () => 2 * MAX_EDITABLE_TEXT_BYTES } };
    const result = await valueOf(create(world, path, 'x'.repeat(length), files));
    if (result.kind !== 'applied') throw new Error('expected the file to be created');
    expect(await world.documents.findByFileNodeId(result.value.fileNodeId)).not.toBeNull();
  });

  it('refuses text larger than the upload limit before doing anything', async () => {
    const world = await fileWorld();
    expect(await errorOf(create(world, 'big.adoc', 'x'.repeat(UPLOAD_LIMIT + 1)))).toBeInstanceOf(UploadTooLargeError);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('answers that a file is there already', async () => {
    const world = await fileWorld();
    await world.textFile(PROJECT, 'taken.adoc', 'text', 800);
    expect(await errorOf(create(world, 'taken.adoc'))).toBeInstanceOf(FileConflictError);
  });

  it('refuses when the project does not let agents create files', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: false, allowGitCommits: false, allowPushRequests: false, deleteMove: 'NEVER' } });
    expect(await reasonOf(create(world, 'new.adoc'))).toBe('project_switch');
  });

  it('keeps the file for approval while the instance requires it, creating nothing and leaving the day’s quota alone', async () => {
    const world = await fileWorld();
    await world.settings.setMode('approval_required');
    const result = await valueOf(create(world, 'new.adoc', '= Kept\n'));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.kind).toBe('DIRECT_WRITE');
    expect(action?.payload).toEqual({ form: 'create', path: 'new.adoc', content: '= Kept\n' });
    expect(action?.effects[0]).toContain('new.adoc');
    expect(await world.nodeAt('new.adoc')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses while git changes the project’s files, without using up the day', async () => {
    const world = await fileWorld();
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    expect(await errorOf(create(world, 'new.adoc'))).toBeInstanceOf(GitOperationInProgressError);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('keeps the file for approval, creating nothing, when approval became required right before writing', async () => {
    const world = await fileWorld();
    const result = await valueOf(create(world, 'new.adoc', '= Kept\n', requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'DIRECT_WRITE' });
    expect(await world.nodeAt('new.adoc')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('asks again right before writing, and writes nothing nor uses up the day when access ended in between', async () => {
    const world = await fileWorld();
    const files = revokeWhileCharging(world, { allowNewFiles: false });
    expect(await reasonOf(create(world, 'new.adoc', '= New\n', files))).toBe('project_switch');
    expect(await world.nodeAt('new.adoc')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });
});

describe('DeleteAgentFile', () => {
  it('keeps the delete for approval when the project wants one, changing nothing and leaving the day’s quota alone', async () => {
    const world = await fileWorld();
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const result = await valueOf(remove(world, file));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.kind).toBe('DELETE');
    expect(action?.payload).toEqual({ fileNodeId: file.value, path: 'old.adoc', contentSha256: createHash('sha256').update('text').digest('hex') });
    expect(action?.effects[0]).toContain('old.adoc');
    expect(await world.nodeAt('old.adoc')).toBeDefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('deletes at once through the people’s delete when the project lets agents, telling who has it open', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'WITHOUT_APPROVAL' } });
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const result = await valueOf(remove(world, file));
    expect(result).toEqual({ kind: 'applied', value: { fileNodeId: file } });
    expect(await world.nodeAt('old.adoc')).toBeUndefined();
    expect(await actions(world)).toContain(AUDIT_AGENT_FILE_DELETED);
    const entry = await entryOf(world, AUDIT_AGENT_FILE_DELETED);
    expect(entry?.metadata).toMatchObject({ via: 'agent', path: 'old.adoc' });
    expect(agentEvents(world)).toEqual([{ type: 'agent-file-changed', change: 'deleted', fileNodeId: file.value, grantId: GRANT.value, approved: false }]);
  });

  it('refuses when the project never lets agents delete', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'NEVER' } });
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    expect(await reasonOf(remove(world, file))).toBe('project_switch');
  });

  it('answers a file outside the grant’s paths as it answers a missing one', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['chapters/**'] } });
    const hidden = await world.textFile(PROJECT, 'private.adoc', 'text', 800);
    expect(await reasonOf(remove(world, hidden))).toBe('not_in_grant');
    expect(await reasonOf(remove(world, FileNodeId.create('550e8400-e29b-41d4-a716-446655449999')))).toBe('not_in_grant');
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses while git changes the project’s files', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'WITHOUT_APPROVAL' } });
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    expect(await errorOf(remove(world, file))).toBeInstanceOf(GitOperationInProgressError);
    expect(await world.nodeAt('old.adoc')).toBeDefined();
  });

  it('keeps the delete for approval, deleting nothing, when approval became required right before deleting', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'WITHOUT_APPROVAL' } });
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const result = await valueOf(remove(world, file, requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'DELETE' });
    expect(await world.nodeAt('old.adoc')).toBeDefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('asks again right before deleting', async () => {
    const world = await fileWorld({ policy: { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'WITHOUT_APPROVAL' } });
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    expect(await reasonOf(remove(world, file, revokeWhileCharging(world, { deleteMove: 'NEVER' })))).toBe('project_switch');
    expect(await world.nodeAt('old.adoc')).toBeDefined();
  });
});

describe('MoveAgentFile', () => {
  const WITHOUT = { mode: 'ALLOWED', allowDirectEdits: true, allowNewFiles: true, allowGitCommits: false, allowPushRequests: false, deleteMove: 'WITHOUT_APPROVAL' } as const;
  it('moves into another folder and renames at once', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    await world.folder('chapters', 700);
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const result = await valueOf(move(world, file, 'chapters/one.adoc'));
    expect(result).toEqual({ kind: 'applied', value: { fileNodeId: file, path: 'chapters/one.adoc', referenceWarnings: [] } });
    expect(await world.nodeAt('chapters/one.adoc')).toBeDefined();
    expect(await world.nodeAt('draft.adoc')).toBeUndefined();
    const entry = await entryOf(world, AUDIT_AGENT_FILE_MOVED);
    expect(entry?.metadata).toMatchObject({ via: 'agent', path: 'draft.adoc', newPath: 'chapters/one.adoc' });
    expect(agentEvents(world)).toEqual([{ type: 'agent-file-changed', change: 'moved', fileNodeId: file.value, grantId: GRANT.value, approved: false }]);
  });

  it('names only files the grant reaches when a reference could not be rewritten', async () => {
    const world = await fileWorld({ policy: WITHOUT, grant: { pathPatterns: ['docs/**'] } });
    await world.folder('docs', 700);
    await world.folder('private', 710);
    const file = await world.textFile(PROJECT, 'docs/one.adoc', 'text', 800);
    const references = { 'docs/index.adoc': 'include::one.adoc[]\n', 'private/plan.adoc': 'include::../docs/one.adoc[]\n' };
    for (const [index, [path, text]] of Object.entries(references).entries()) {
      await world.textFile(PROJECT, path, text, 810 + index * 10);
      await world.fileStore.write(PROJECT, FilePath.create(`/${path}`), Buffer.from(text));
    }

    const result = await valueOf(move(world, file, 'docs/one%20.adoc'));

    if (result.kind !== 'applied') throw new Error('expected the move to be applied');
    expect(result.value.referenceWarnings).toEqual([expect.stringMatching(/^docs\/index\.adoc still refers to /)]);
  });

  it.each(['draft.svg', 'draft.html'])('does not turn a file into %s, whose content nobody checked for that', async (name) => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'draft.bin', Buffer.from('<svg/>'), 800);
    const result = await move(world, file, name);
    expect(result.success ? null : result.error).toBeInstanceOf(ValidationError);
    expect(await world.nodeAt('draft.bin')).toBeDefined();
  });

  it('moves and renames in one step, so a file of the old name in the new folder is no obstacle', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    await world.folder('images', 700);
    const file = await world.binaryFile(PROJECT, 'draft.png', Buffer.from('moved'), 800);
    await world.binaryFile(PROJECT, 'images/draft.png', Buffer.from('another'), 810);
    const result = await valueOf(move(world, file, 'images/one.png'));
    expect(result).toMatchObject({ kind: 'applied', value: { path: 'images/one.png' } });
    expect(await world.stored('images/one.png')).toEqual(Buffer.from('moved'));
    expect(await world.stored('images/draft.png')).toEqual(Buffer.from('another'));
  });

  it('keeps the move for approval, moving nothing, when approval became required right before moving', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const result = await valueOf(move(world, file, 'final.adoc', requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'MOVE' });
    expect(await world.nodeAt('draft.adoc')).toBeDefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('renames in place', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const result = await valueOf(move(world, file, 'final.adoc'));
    expect(result.kind === 'applied' && result.value.path).toBe('final.adoc');
  });

  it('keeps the move for approval when the project wants one', async () => {
    const world = await fileWorld();
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const result = await valueOf(move(world, file, 'final.adoc'));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.kind).toBe('MOVE');
    expect(action?.payload).toEqual({ fileNodeId: file.value, path: 'draft.adoc', newPath: 'final.adoc' });
    expect(await world.nodeAt('draft.adoc')).toBeDefined();
  });

  it('answers a destination outside the grant’s paths as a missing file, keeping nothing', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['chapters/**'] } });
    await world.folder('chapters', 700);
    await world.folder('private', 701);
    const file = await world.textFile(PROJECT, 'chapters/draft.adoc', 'text', 800);
    expect(await reasonOf(move(world, file, 'private/draft.adoc'))).toBe('not_in_grant');
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('answers a destination folder that does not exist as a missing file', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    expect(await reasonOf(move(world, file, 'nowhere/draft.adoc'))).toBe('not_in_grant');
  });

  it('answers that a file is at the destination already', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    await world.textFile(PROJECT, 'final.adoc', 'text', 810);
    expect(await errorOf(move(world, file, 'final.adoc'))).toBeInstanceOf(FileConflictError);
  });

  it('refuses a move to the same path', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    expect(await errorOf(move(world, file, 'draft.adoc'))).toBeInstanceOf(ValidationError);
  });

  it('asks again right before moving', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    expect(await reasonOf(move(world, file, 'final.adoc', revokeWhileCharging(world, { deleteMove: 'NEVER' })))).toBe('project_switch');
    expect(await world.nodeAt('draft.adoc')).toBeDefined();
  });
});

describe('an agent reading back its waiting file request', () => {
  it('is not told about a move once where the file goes is outside its paths', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['chapters/**', 'drafts/**'] } });
    await world.folder('chapters', 700);
    await world.folder('drafts', 701);
    const file = await world.textFile(PROJECT, 'chapters/a.adoc', 'text', 800);
    const moved = await valueOf(new MoveAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, newPath: 'drafts/a.adoc' }));
    if (moved.kind !== 'pending') throw new Error('expected a pending action');
    const before = await readBack(world, moved.pendingActionId);
    expect(before.success).toBe(true);
    await narrowTo(world, ['chapters/**']);
    expect(await reasonOf(readBack(world, moved.pendingActionId))).toBe('not_in_grant');
  });

  it('is not told about a new file once its path is outside its paths', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['chapters/**', 'drafts/**'] } });
    await world.folder('drafts', 701);
    await world.settings.setMode('approval_required');
    const created = await valueOf(new CreateAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, path: 'drafts/new.adoc', content: 'x' }));
    if (created.kind !== 'pending') throw new Error('expected a pending action');
    await narrowTo(world, ['chapters/**']);
    expect(await reasonOf(readBack(world, created.pendingActionId))).toBe('not_in_grant');
  });
});
