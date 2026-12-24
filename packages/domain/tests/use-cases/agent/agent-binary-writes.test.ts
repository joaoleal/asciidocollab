import { createHash } from 'node:crypto';
import {
  AgentRefusedError,
  AgentUploadAsset,
  BaseVersionRequiredError,
  BinaryVersionMismatchError,
  FileNodeId,
  GitOperationInProgressError,
  ReplaceAgentBinary,
  StageAgentAsset,
  StagedAssetId,
  UnsupportedMediaTypeError,
  UploadTooLargeError,
  ValidationError,
} from '../../../src';
import type { DomainError, ProjectAgentPolicyChange, Result } from '../../../src';
import { AUDIT_AGENT_ASSET_STAGED, AUDIT_AGENT_FILE_REPLACED, AUDIT_AGENT_FILE_UPLOADED, AUDIT_FILE_UPLOADED } from '../../../src/audit-actions';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { fileWorld, UPLOAD_LIMIT, type FileWorld } from './agent-file-world';

const REQUEST = { principal: { grantId: GRANT } };
const DAY = '2026-12-10';
const PNG = Buffer.from('a picture');
const NEW_PNG = Buffer.from('another picture');
const WITHOUT: ProjectAgentPolicyChange = {
  mode: 'ALLOWED',
  allowDirectEdits: true,
  allowNewFiles: true,
  allowGitCommits: false,
  allowPushRequests: false,
  deleteMove: 'WITHOUT_APPROVAL',
};

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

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

const upload = (world: FileWorld, path: string, bytes = PNG, mediaType = 'image/png', files = world.files) =>
  new AgentUploadAsset(files).execute(REQUEST, { projectId: PROJECT, path, mediaType, bytes });

const stage = (world: FileWorld, bytes = PNG, mediaType = 'image/png') =>
  new StageAgentAsset(world.files).execute(REQUEST, { projectId: PROJECT, mediaType, bytes });

const replace = (world: FileWorld, fileNodeId: FileNodeId, ifMatch: string | null, bytes = NEW_PNG, mediaType = 'image/png', files = world.files) =>
  new ReplaceAgentBinary(files).execute(REQUEST, { projectId: PROJECT, fileNodeId, ifMatch, mediaType, bytes });

describe('AgentUploadAsset', () => {
  it('uploads through the people’s upload, with its checks, recorded as the agent’s', async () => {
    const world = await fileWorld();
    await world.folder('images', 700);
    const result = await valueOf(upload(world, 'images/cover.png'));
    if (result.kind !== 'applied') throw new Error('expected the upload to land');
    expect(result.value).toEqual({ fileNodeId: result.value.fileNodeId, path: 'images/cover.png', sha256: digest(PNG) });
    expect(await world.stored('images/cover.png')).toEqual(PNG);
    const asset = await world.assets.findById(result.value.fileNodeId);
    expect(asset?.sha256).toBe(digest(PNG));
    expect(world.sniffer.asked).toContain('image/png');
    expect(await actions(world)).toEqual([AUDIT_FILE_UPLOADED, AUDIT_AGENT_FILE_UPLOADED]);
    const [, entry] = await world.audit.findAll();
    expect(entry.metadata).toMatchObject({ via: 'agent', path: 'images/cover.png', mediaType: 'image/png', size: PNG.length });
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(1);
  });

  it('refuses bytes that are not what they are declared as, naming why, and keeps nothing', async () => {
    const world = await fileWorld();
    world.sniffer.refuseType('image/png');
    const error = await errorOf(upload(world, 'cover.png'));
    expect(error).toBeInstanceOf(UnsupportedMediaTypeError);
    expect(await world.nodeAt('cover.png')).toBeUndefined();
  });

  it('refuses an SVG outside the safe subset with the validator’s reason', async () => {
    const world = await fileWorld();
    const error = await errorOf(upload(world, 'drawing.svg', Buffer.from('<svg><script/></svg>'), 'image/svg+xml'));
    expect(error instanceof UnsupportedMediaTypeError && error.reasons).toEqual(['a script element']);
  });

  it('refuses a file over the upload limit before looking into it', async () => {
    const world = await fileWorld();
    expect(await errorOf(upload(world, 'big.png', Buffer.alloc(UPLOAD_LIMIT + 1)))).toBeInstanceOf(UploadTooLargeError);
    expect(world.sniffer.asked).toEqual([]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses a page by name', async () => {
    const world = await fileWorld();
    expect(await errorOf(upload(world, 'index.html', Buffer.from('<p>'), 'text/plain'))).toBeInstanceOf(ValidationError);
  });

  it('refuses text declared as a type a browser runs as a page, and keeps nothing', async () => {
    const world = await fileWorld();
    const page = Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>');
    expect(await errorOf(upload(world, 'notes.txt', page, 'text/xml'))).toBeInstanceOf(UnsupportedMediaTypeError);
    expect(await world.nodeAt('notes.txt')).toBeUndefined();
    expect(await actions(world)).toEqual([]);
  });

  it('keeps text declared as one of the types a document may have', async () => {
    const world = await fileWorld();
    const result = await valueOf(upload(world, 'notes.md', Buffer.from('# Notes\n'), 'text/markdown; charset=utf-8'));
    if (result.kind !== 'applied') throw new Error('expected the upload to land');
    const document = await world.documents.findByFileNodeId(result.value.fileNodeId);
    expect(document?.mimeType.value).toBe('text/markdown');
  });

  it('answers a path outside the grant’s paths as a missing folder', async () => {
    const world = await fileWorld({ grant: { pathPatterns: ['images/**'] } });
    expect(await reasonOf(upload(world, 'cover.png'))).toBe('not_in_grant');
    expect(await reasonOf(upload(world, 'images/missing/cover.png'))).toBe('not_in_grant');
  });

  it('keeps the bytes aside for approval while the instance requires it', async () => {
    const world = await fileWorld();
    await world.settings.setMode('approval_required');
    const result = await valueOf(upload(world, 'cover.png'));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.kind).toBe('DIRECT_WRITE');
    const stagedId = action?.payload.stagedAssetId;
    if (typeof stagedId !== 'string') throw new Error('expected a staged file');
    expect(action?.payload).toEqual({ form: 'upload', path: 'cover.png', stagedAssetId: stagedId });
    const staged = await world.stagedAssets.findById(PROJECT, StagedAssetId.create(stagedId));
    expect(staged?.mimeType).toBe('image/png');
    expect(await world.stagedStore.read(staged?.storageKey ?? '')).toEqual(PNG);
    expect(await world.nodeAt('cover.png')).toBeUndefined();
  });

  it('keeps the bytes aside for approval, uploading nothing, when approval became required right before writing', async () => {
    const world = await fileWorld();
    const result = await valueOf(upload(world, 'cover.png', PNG, 'image/png', requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'DIRECT_WRITE' });
    expect(await world.nodeAt('cover.png')).toBeUndefined();
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses while git changes the project’s files', async () => {
    const world = await fileWorld();
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    expect(await errorOf(upload(world, 'cover.png'))).toBeInstanceOf(GitOperationInProgressError);
  });
});

describe('StageAgentAsset', () => {
  it('keeps checked bytes aside for a day, outside the project', async () => {
    const world = await fileWorld();
    const staged = await valueOf(stage(world));
    expect(staged.sha256).toBe(digest(PNG));
    expect(staged.sizeBytes).toBe(PNG.length);
    expect(staged.expiresAt).toEqual(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
    expect(await world.stagedStore.read(staged.storageKey)).toEqual(PNG);
    expect(await world.fileNodes.findByProjectId(PROJECT)).toHaveLength(1);
    expect(await actions(world)).toEqual([AUDIT_AGENT_ASSET_STAGED]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(1);
  });

  it('runs the same checks as an upload', async () => {
    const world = await fileWorld();
    world.sniffer.refuseType('image/png');
    expect(await errorOf(stage(world))).toBeInstanceOf(UnsupportedMediaTypeError);
    expect(await errorOf(stage(world, Buffer.alloc(UPLOAD_LIMIT + 1), 'image/gif'))).toBeInstanceOf(UploadTooLargeError);
    expect(world.stagedStore.files.size).toBe(0);
  });

  it('needs the review scope', async () => {
    const world = await fileWorld({ grant: { scopes: ['projects:read', 'files:read'] } });
    expect(await reasonOf(stage(world))).toBe('scope');
  });
});

describe('ReplaceAgentBinary', () => {
  it('replaces the bytes at once when the project lets agents delete without approval', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    const result = await valueOf(replace(world, file, `sha256:${digest(PNG)}`));
    expect(result).toEqual({ kind: 'applied', value: { fileNodeId: file, path: 'cover.png', sha256: digest(NEW_PNG) } });
    expect(await world.stored('cover.png')).toEqual(NEW_PNG);
    const asset = await world.assets.findById(file);
    expect(asset?.sha256).toBe(digest(NEW_PNG));
    expect(await actions(world)).toContain(AUDIT_AGENT_FILE_REPLACED);
    const events = world.events.published.flatMap(({ event }) => (event.type === 'agent-file-changed' ? [event] : []));
    expect(events).toEqual([{ type: 'agent-file-changed', change: 'replaced', fileNodeId: file.value, grantId: GRANT.value, approved: false }]);
  });

  it('keeps the new bytes aside for approval when the project wants one', async () => {
    const world = await fileWorld();
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800, digest(PNG));
    const result = await valueOf(replace(world, file, `sha256:${digest(PNG)}`));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    const action = await world.pendingActions.findById(PROJECT, result.pendingActionId);
    expect(action?.kind).toBe('BINARY_REPLACE');
    expect(action?.payload).toMatchObject({ fileNodeId: file.value, path: 'cover.png', baseSha256: digest(PNG) });
    expect(await world.stored('cover.png')).toEqual(PNG);
  });

  it('keeps the new bytes aside for approval, replacing nothing, when approval became required right before writing', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800, digest(PNG));
    const result = await valueOf(replace(world, file, `sha256:${digest(PNG)}`, NEW_PNG, 'image/png', requireApprovalWhileCharging(world)));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'BINARY_REPLACE' });
    expect(await world.stored('cover.png')).toEqual(PNG);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('refuses when the project never lets agents delete', async () => {
    const world = await fileWorld({ policy: { ...WITHOUT, deleteMove: 'NEVER' } });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    expect(await reasonOf(replace(world, file, `sha256:${digest(PNG)}`))).toBe('project_switch');
  });

  it('needs the write scope besides the delete scope', async () => {
    const world = await fileWorld({ policy: WITHOUT, grant: { scopes: ['projects:read', 'files:read', 'files:delete'] } });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    expect(await reasonOf(replace(world, file, `sha256:${digest(PNG)}`))).toBe('scope');
  });

  it('needs the version the agent read, and refuses a stale one with the current version', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    expect(await errorOf(replace(world, file, null))).toBeInstanceOf(BaseVersionRequiredError);
    const stale = await errorOf(replace(world, file, `sha256:${digest(NEW_PNG)}`));
    expect(stale instanceof BinaryVersionMismatchError && stale.currentVersion).toBe(`sha256:${digest(PNG)}`);
    expect(await world.stored('cover.png')).toEqual(PNG);
  });

  it('of two replacements sent against the same version, writes one and answers the other with the version that landed', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    const OTHER_PNG = Buffer.from('a third picture');

    const results = await Promise.all([
      replace(world, file, `sha256:${digest(PNG)}`, NEW_PNG),
      replace(world, file, `sha256:${digest(PNG)}`, OTHER_PNG),
    ]);

    const landed = results[0]?.success === true ? NEW_PNG : OTHER_PNG;
    const refused = results.find((result) => !result.success);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    expect(refused?.success === false && refused.error instanceof BinaryVersionMismatchError && refused.error.currentVersion).toBe(`sha256:${digest(landed)}`);
    const asset = await world.assets.findById(file);
    const recorded = await actions(world);
    expect(await world.stored('cover.png')).toEqual(landed);
    expect(asset?.sha256).toBe(digest(landed));
    expect(recorded.filter((action) => action === AUDIT_AGENT_FILE_REPLACED)).toHaveLength(1);
  });

  it('refuses a text file, which changes through edits', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.textFile(PROJECT, 'one.adoc', 'text', 800);
    expect(await errorOf(replace(world, file, 'sha256:00'))).toBeInstanceOf(ValidationError);
  });

  it('runs the upload checks on the new bytes', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    world.sniffer.refuseBytes(NEW_PNG.toString());
    expect(await errorOf(replace(world, file, `sha256:${digest(PNG)}`))).toBeInstanceOf(UnsupportedMediaTypeError);
  });

  it('answers a file outside the grant’s paths as a missing one', async () => {
    const world = await fileWorld({ policy: WITHOUT, grant: { pathPatterns: ['images/**'] } });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    expect(await reasonOf(replace(world, file, `sha256:${digest(PNG)}`))).toBe('not_in_grant');
    expect(await reasonOf(replace(world, FileNodeId.create('550e8400-e29b-41d4-a716-446655449999'), 'sha256:00'))).toBe('not_in_grant');
  });

  it('refuses while git changes the project’s files', async () => {
    const world = await fileWorld({ policy: WITHOUT });
    const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    expect(await errorOf(replace(world, file, `sha256:${digest(PNG)}`))).toBeInstanceOf(GitOperationInProgressError);
  });
});
