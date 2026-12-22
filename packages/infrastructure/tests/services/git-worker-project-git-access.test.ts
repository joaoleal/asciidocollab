import {
  CommitHookRejectedError,
  GitCommandFailedError,
  GitOperationInProgressError,
  NothingStagedError,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  RepositoryNotConnectedError,
  UnresolvedConflictsError,
  UserId,
} from '@asciidocollab/domain';
import { GitWorkerProjectGitAccess } from '../../src/services/git-worker-project-git-access';
import { HttpGitWorkerClient } from '../../src/services/http-git-worker-client';

const PROJECT = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
const ACTOR = UserId.create('770e8400-e29b-41d4-a716-446655440004');
const AT = '2026-12-10T10:00:00.000Z';

/** The real client over a fetch double that answers every request with `envelope` and records each body sent. */
function worker(envelope: unknown): { client: HttpGitWorkerClient; calls: unknown[] } {
  const calls: unknown[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return Response.json(envelope, { status: 200 });
  };
  return { client: new HttpGitWorkerClient({ baseUrl: 'http://127.0.0.1:4010', fetch }), calls };
}

const ids = { projectId: PROJECT.value, actorId: ACTOR.value };

describe('GitWorkerProjectGitAccess', () => {
  it('reads the status as the person, with each change where it stands', async () => {
    const { client, calls } = worker({
      ok: true,
      data: {
        currentBranch: 'main',
        syncStatus: 'AHEAD',
        provider: 'github',
        defaultBranch: 'main',
        lastKnownRemoteHead: null,
        lastSyncAt: null,
        changes: [
          { path: 'a.adoc', changeType: 'modified', state: 'unstaged' },
          { path: 'b.adoc', previousPath: 'c.adoc', changeType: 'renamed', state: 'staged' },
        ],
      },
    });
    const status = await new GitWorkerProjectGitAccess(client).status(PROJECT, ACTOR);
    expect(status).toEqual({
      success: true,
      value: {
        branch: 'main',
        syncStatus: 'AHEAD',
        changes: [
          { path: 'a.adoc', previousPath: null, changeType: 'modified', state: 'unstaged' },
          { path: 'b.adoc', previousPath: 'c.adoc', changeType: 'renamed', state: 'staged' },
        ],
      },
    });
    expect(calls).toEqual([ids]);
  });

  it('reads a page of history, with dates, passing only what was asked', async () => {
    const { client, calls } = worker({ ok: true, data: { commits: [{ hash: 'h1', message: 'm', authorName: 'Ana', authoredAt: AT }], nextCursor: 'n' } });
    const access = new GitWorkerProjectGitAccess(client);
    const page = await access.history(PROJECT, ACTOR, { path: null, limit: 20, cursor: null });
    expect(page).toEqual({ success: true, value: { commits: [{ hash: 'h1', message: 'm', authorName: 'Ana', authoredAt: new Date(AT) }], next: 'n' } });
    await access.history(PROJECT, ACTOR, { path: 'a.adoc', limit: 5, cursor: 'n' });
    expect(calls).toEqual([
      { ...ids, limit: 20 },
      { ...ids, limit: 5, path: 'a.adoc', cursor: 'n' },
    ]);
  });

  it('lists the files a commit changed, with where a moved one came from', async () => {
    const { client, calls } = worker({ ok: true, data: { files: [{ path: 'a.adoc', status: 'modified' }, { path: 'b.adoc', oldPath: 'c.adoc', status: 'renamed' }] } });
    const files = await new GitWorkerProjectGitAccess(client).changedFiles(PROJECT, ACTOR, 'h1');
    expect(files).toEqual({ success: true, value: [{ path: 'a.adoc', previousPath: null }, { path: 'b.adoc', previousPath: 'c.adoc' }] });
    expect(calls).toEqual([{ ...ids, commit: 'h1' }]);
  });

  it('reads a difference, between two commits or of the working tree', async () => {
    const { client, calls } = worker({ ok: true, data: { unified: 'diff --git a/a b/a\n' } });
    const access = new GitWorkerProjectGitAccess(client);
    expect(await access.diff(PROJECT, ACTOR, { path: 'a', from: 'h1', to: 'h2' })).toEqual({ success: true, value: 'diff --git a/a b/a\n' });
    await access.diff(PROJECT, ACTOR, { path: null, from: null, to: null });
    expect(calls).toEqual([
      { ...ids, path: 'a', from: 'h1', to: 'h2' },
      ids,
    ]);
  });

  it('lists what a push would send', async () => {
    const { client } = worker({ ok: true, data: { outgoingCommits: [{ hash: 'h1', message: 'm', authorName: 'Ana', authoredAt: AT }], changedPaths: ['a.adoc'] } });
    expect(await new GitWorkerProjectGitAccess(client).outgoing(PROJECT, ACTOR)).toEqual({
      success: true,
      value: { commits: [{ hash: 'h1', message: 'm', authorName: 'Ana', authoredAt: new Date(AT) }], paths: ['a.adoc'] },
    });
  });

  it('commits only the named paths, as the person', async () => {
    const { client, calls } = worker({ ok: true, data: { commit: { hash: 'h9', message: 'Fix', authorName: 'Ana', authoredAt: AT } } });
    const made = await new GitWorkerProjectGitAccess(client).commit(PROJECT, ACTOR, { message: 'Fix', paths: ['a.adoc'] });
    expect(made).toEqual({ success: true, value: { hash: 'h9', message: 'Fix', authorName: 'Ana', authoredAt: new Date(AT) } });
    expect(calls).toEqual([{ ...ids, message: 'Fix', paths: ['a.adoc'] }]);
  });

  it.each([
    ['GitOperationInProgressError', GitOperationInProgressError],
    ['RepositoryNotConnectedError', RepositoryNotConnectedError],
    ['ProjectNotFoundError', ProjectNotFoundError],
    ['InsufficientRoleError', PermissionDeniedError],
    ['NothingStagedError', NothingStagedError],
    ['UnresolvedConflictsError', UnresolvedConflictsError],
    ['SomethingNewError', GitCommandFailedError],
  ])('answers the worker’s %s as a domain error', async (name, type) => {
    const { client } = worker({ ok: false, error: name });
    const status = await new GitWorkerProjectGitAccess(client).status(PROJECT, ACTOR);
    expect(status.success ? null : status.error).toBeInstanceOf(type);
  });

  it('keeps the hook’s first line when a hook refuses a commit', async () => {
    const { client } = worker({ ok: false, error: 'CommitHookRejectedError', hookMessage: 'Missing ticket id' });
    const made = await new GitWorkerProjectGitAccess(client).commit(PROJECT, ACTOR, { message: 'Fix', paths: ['a.adoc'] });
    const error = made.success ? null : made.error;
    expect(error).toBeInstanceOf(CommitHookRejectedError);
    expect(error instanceof CommitHookRejectedError ? error.hookMessage : null).toBe('Missing ticket id');
  });
});
