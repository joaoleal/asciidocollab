import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  CompleteMergeUseCase,
  ContentId,
  Document,
  DocumentId,
  DiscardChangesUseCase,
  FileNode,
  FileNodeId,
  FileNodeType,
  FilePath,
  GitChangeReconciler,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  LandingUnfinishedError,
  MimeType,
  PreviewDiscardUseCase,
  ProjectId,
  ProjectMember,
  PullChangesUseCase,
  ResolveConflictsUseCase,
  Role,
  SwitchBranchUseCase,
  UndoPullUseCase,
  UserId,
  YjsStateId,
} from '@asciidocollab/domain';
import type {
  ConflictResolution,
  ConflictStageStore,
  DomainError,
  FileChangeReconciler,
  GitFetchResult,
  GitReconcileAnomaly,
  GitOperationId,
  GitOperationKind,
  Result,
} from '@asciidocollab/domain';
import { FilesystemProjectFileStore } from '@asciidocollab/infrastructure';
import { createResumedActionHandler } from '../../src/dispatch/resumed-action-handler.js';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { FilesystemConflictStageStore } from '../../src/git/filesystem-conflict-stage-store.js';
import { commitAuthorRepositories } from './commit-author.js';
import { InMemoryAssetRepository } from './in-memory-asset-repository.js';
import { InMemoryAuditLogRepository } from './in-memory-audit-log-repository.js';
import { InMemoryCollaborationSessionRepository } from './in-memory-collaboration-session-repository.js';
import { InMemoryDocumentRepository } from './in-memory-document-repository.js';
import { InMemoryFileNodeRepository } from './in-memory-file-node-repository.js';
import { InMemoryGitOperationRepository } from './in-memory-git-operation-repository.js';
import { InMemoryGitRepositoryRepository } from './in-memory-git-repository-repository.js';
import { InMemoryProjectMemberRepository } from './in-memory-project-member-repository.js';
import { createTemporaryStorageRootWithProject } from './temporary-git-repo.js';
import { createTestTemporaryDirectory } from './temporary-directory.js';

const execFile = promisify(execFileCallback);

/** The only member of the project. */
export const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');

/** Setup-only `git`, with signing forced off. */
export async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', ['-c', 'commit.gpgsign=false', ...arguments_], { cwd });
  return stdout;
}

/** The runner with the one networked step answered from the remote-tracking ref a test prepared. */
class PreparedRemoteRunner extends RealGitCommandRunner {
  constructor(
    private readonly cwd: string,
    storageRoot: string,
    store: ConflictStageStore,
  ) {
    super(storageRoot, [], undefined, store);
  }

  override async fetch(): Promise<Result<GitFetchResult, never>> {
    const remoteHead = await git(this.cwd, ['rev-parse', 'refs/remotes/origin/main']);
    return { success: true, value: { remoteHead: remoteHead.trim() } };
  }
}

/** Every content file below `directory` with its text, keyed by its project-relative path. */
async function readFiles(directory: string, prefix = ''): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (prefix === '' && entry.name === '.git') continue;
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) Object.assign(files, await readFiles(path.join(directory, entry.name), `${relative}/`));
    else files[relative] = await readFile(path.join(directory, entry.name), 'utf8');
  }
  return files;
}

/**
 * One project as the application holds it: file nodes and documents on one side, the git working tree
 * on the other, joined by the real reconciler, the real file store and the real git runner.
 */
export class LiveProject {
  readonly files = new InMemoryFileNodeRepository();
  readonly documents = new InMemoryDocumentRepository();
  readonly assets = new InMemoryAssetRepository();
  readonly sessions = new InMemoryCollaborationSessionRepository();
  readonly operations = new InMemoryGitOperationRepository();
  readonly repositories = new InMemoryGitRepositoryRepository();
  readonly members = new InMemoryProjectMemberRepository();
  readonly audit = new InMemoryAuditLogRepository();
  /** What the collaboration server holds per document, by the document's live-state id. */
  readonly liveText = new Map<string, string>();
  /** Set to make landing pending edits fail. */
  flushFailure: Error | null = null;
  /** Runs when pending edits are asked for: where a test types into an open document. */
  onFlush: () => Promise<void> = async () => undefined;
  runner: RealGitCommandRunner;
  store: ConflictStageStore;

  private constructor(
    readonly projectId: ProjectId,
    readonly storageRoot: string,
    readonly cwd: string,
    readonly storeRoot: string,
  ) {
    this.store = new FilesystemConflictStageStore(storeRoot);
    this.runner = new PreparedRemoteRunner(cwd, storageRoot, this.store);
  }

  /** Starts over with a fresh store and runner on the same disk, as a restarted worker does. */
  restart(wrapStore: (store: ConflictStageStore) => ConflictStageStore = (store) => store): void {
    this.store = wrapStore(new FilesystemConflictStageStore(this.storeRoot));
    this.runner = new PreparedRemoteRunner(this.cwd, this.storageRoot, this.store);
  }

  /** Creates the project on `main` with `files` committed. */
  static async create(files: Record<string, string>): Promise<LiveProject> {
    const projectId = ProjectId.create(randomUUID());
    const storageRoot = await createTemporaryStorageRootWithProject(projectId.value);
    const storeRoot = await createTestTemporaryDirectory('git-worker-test-conflict-store-');
    const project = new LiveProject(projectId, storageRoot, path.join(storageRoot, projectId.value), storeRoot);
    await project.members.addMember(new ProjectMember(projectId, ACTOR_ID, Role.create('editor')));
    await project.repositories.save(
      new GitRepository(
        GitRepositoryId.create(randomUUID()),
        projectId,
        GitProvider.create('github'),
        'https://github.com/example/handbook.git',
        projectId.value,
      ),
    );
    await project.files.save(
      new FileNode(FileNodeId.create(randomUUID()), projectId, null, 'root', FileNodeType.create('folder'), FilePath.create('/')),
    );
    for (const [file, content] of Object.entries(files)) await project.write(file, content);
    await project.commit('base');
    return project;
  }

  /** Commits everything in the working tree. */
  async commit(message: string): Promise<void> {
    await git(this.cwd, ['add', '-A']);
    await git(this.cwd, ['commit', '-q', '-m', message]);
  }

  /** Builds a commit on top of `main` in a separate worktree, so the project itself stays untouched. */
  async commitElsewhere(branch: string, edit: (cwd: string) => Promise<void>): Promise<void> {
    const tree = await createTestTemporaryDirectory('git-worker-test-wt-');
    await git(this.cwd, ['worktree', 'add', '-q', '-b', branch, tree, 'main']);
    await edit(tree);
    await git(tree, ['add', '-A']);
    await git(tree, ['commit', '-q', '-m', `${branch} work`]);
    await git(this.cwd, ['worktree', 'remove', '--force', tree]);
  }

  /** Puts the commit of `branch` on the remote instead of in a local branch. */
  async moveToRemote(branch: string): Promise<void> {
    await git(this.cwd, ['update-ref', 'refs/remotes/origin/main', branch]);
    await git(this.cwd, ['branch', '-q', '-D', branch]);
  }

  /** Saves a file the way the application does: its node and document, and its text in the working tree. */
  async write(file: string, content: string): Promise<void> {
    await mkdir(path.dirname(path.join(this.cwd, file)), { recursive: true });
    await writeFile(path.join(this.cwd, file), content);
    if (await this.nodeAt(file)) return;
    const nodes = await this.files.findByProjectId(this.projectId);
    let parent = nodes.find((node) => node.path.value === '/');
    const folders = file.split('/').slice(0, -1);
    for (const [index, name] of folders.entries()) {
      const folderPath = `/${folders.slice(0, index + 1).join('/')}`;
      let folder = nodes.find((node) => node.path.value === folderPath);
      if (!folder) {
        folder = new FileNode(
          FileNodeId.create(randomUUID()), this.projectId, parent?.id ?? null, name, FileNodeType.create('folder'), FilePath.create(folderPath),
        );
        await this.files.save(folder);
      }
      parent = folder;
    }
    const id = FileNodeId.create(randomUUID());
    await this.files.save(
      new FileNode(id, this.projectId, parent?.id ?? null, path.basename(file), FileNodeType.create('file'), FilePath.create(`/${file}`)),
    );
    await this.documents.save(
      new Document(
        DocumentId.create(randomUUID()), id, ContentId.create(randomUUID()), YjsStateId.create(randomUUID()), MimeType.create('text/asciidoc'),
      ),
    );
  }

  /** Deletes a file the way the application does. */
  async remove(file: string): Promise<void> {
    const node = await this.nodeAt(file);
    if (!node) throw new Error(`no file node at ${file}`);
    const document = await this.documents.findByFileNodeId(node.id);
    if (document) await this.documents.delete(document.id);
    await this.files.delete(node.id);
    await rm(path.join(this.cwd, file));
  }

  /** Opens a file's document, holding what is saved. Returns a way to type at its end and to read it. */
  async open(file: string) {
    const node = await this.nodeAt(file);
    const document = node && (await this.documents.findByFileNodeId(node.id));
    if (!document) throw new Error(`no document at ${file}`);
    const room = document.yjsStateId.value;
    this.liveText.set(room, await readFile(path.join(this.cwd, file), 'utf8'));
    return {
      type: (typed: string) => {
        this.liveText.set(room, `${this.liveText.get(room) ?? ''}${typed}`);
      },
      text: () => this.liveText.get(room),
    };
  }

  /** The file node at a project-relative path. */
  async nodeAt(file: string): Promise<FileNode | undefined> {
    const nodes = await this.files.findByProjectId(this.projectId);
    return nodes.find((node) => node.path.value === `/${file}`);
  }

  /** The paths the file tree shows, in order. */
  async shownFiles(): Promise<string[]> {
    const nodes = await this.files.findByProjectId(this.projectId);
    return nodes.filter((node) => node.type.value === 'file').map((node) => node.path.value.slice(1)).toSorted();
  }

  /** Every file in the working tree with its text. */
  contents(): Promise<Record<string, string>> {
    return readFiles(this.cwd);
  }

  /** Everything about the project a person could tell apart. */
  async state() {
    const branch = await git(this.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const head = await git(this.cwd, ['rev-parse', 'HEAD']);
    const repository = await this.repositories.findByProjectId(this.projectId);
    return {
      branch: branch.trim(),
      head: head.trim(),
      shownBranch: repository?.currentBranch,
      status: await git(this.cwd, ['status', '--porcelain', '--untracked-files=all']),
      contents: await this.contents(),
      shownFiles: await this.shownFiles(),
    };
  }

  /** Runs before every single change to the file tree and documents: where a test makes the database go away. */
  onChange: () => void = () => undefined;

  /** A repository or store whose changes a test can make fail. */
  private failing<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (_, name) => {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== 'function') return member;
        return async (...call: unknown[]): Promise<unknown> => {
          if (['save', 'delete', 'write', 'replaceContent'].includes(String(name))) this.onChange();
          return Reflect.apply(member, target, call);
        };
      },
    });
  }

  private readonly writeLive = {
    // What was typed at the end of the text git worked from stays, as the collaboration server keeps it.
    replaceContent: async (_projectId: ProjectId, yjsStateId: YjsStateId, content: string, base?: string) => {
      const live = this.liveText.get(yjsStateId.value);
      if (live === content) return { success: true as const, value: undefined };
      const typed = base !== undefined && live?.startsWith(base) ? live.slice(base.length) : '';
      this.liveText.set(yjsStateId.value, content + typed);
      return { success: true as const, value: undefined };
    },
  };

  private readonly readLive = {
    readContent: async (_projectId: ProjectId, yjsStateId: YjsStateId) => ({
      success: true as const,
      value: this.liveText.get(yjsStateId.value) ?? null,
    }),
  };

  /** Runs when a finished operation is about to be landed in the file tree and documents. */
  onLanding: () => Promise<void> = async () => undefined;

  /** What every landing so far reported as not lining up with the file tree, in order. */
  readonly landedAnomalies: GitReconcileAnomaly[] = [];

  private reconciler(): FileChangeReconciler {
    const reconciler = this.realReconciler();
    return {
      apply: async (...change) => {
        await this.onLanding();
        const landed = await reconciler.apply(...change);
        if (landed.success) this.landedAnomalies.push(...landed.value.anomalies);
        return landed;
      },
    };
  }

  private realReconciler(): GitChangeReconciler {
    return new GitChangeReconciler(
      this.failing(this.files),
      this.failing(this.documents),
      this.failing(this.assets),
      this.failing(new FilesystemProjectFileStore(this.storageRoot)),
      this.sessions,
      this.failing(this.writeLive),
      this.readLive,
    );
  }

  /** Starts an operation as the worker's queue does: queued, then claimed. */
  async claim(kind: GitOperationKind, branch?: string): Promise<GitOperationId> {
    const { id } = await this.operations.enqueue({ projectId: this.projectId, kind, triggeredByUserId: ACTOR_ID, branch });
    await this.operations.claimNextQueued(30_000);
    return id;
  }

  /** Runs a claimed branch switch and records where it ended, as the worker's run loop does. */
  async runSwitch(operationId: GitOperationId, targetBranch: string): Promise<string> {
    const useCase = new SwitchBranchUseCase(
      this.members, this.audit, this.repositories, this.operations, this.runner, this.files, this.documents, this.readLive, this.sessions, this.reconciler(),
    );
    return this.finish(
      operationId,
      () => useCase.execute({ actorId: ACTOR_ID, projectId: this.projectId, operationId, targetBranch, stashLocal: true }),
    );
  }

  /** Runs a claimed pull and records where it ended, as the worker's run loop does. */
  async runPull(operationId: GitOperationId): Promise<string> {
    const { userRepository, editorPreferencesRepository } = commitAuthorRepositories();
    const useCase = new PullChangesUseCase(
      this.members, this.audit, this.repositories, this.operations, this.runner, this.files, this.documents, this.readLive, this.sessions, this.reconciler(),
      userRepository, editorPreferencesRepository,
    );
    return this.finish(
      operationId,
      () => useCase.execute({ actorId: ACTOR_ID, projectId: this.projectId, operationId, token: 'token' }),
    );
  }

  private async finish(
    operationId: GitOperationId,
    execute: () => Promise<Result<{ readonly status: string }, DomainError>>,
  ): Promise<string> {
    let result: Result<{ readonly status: string }, DomainError>;
    try {
      result = await execute();
    } catch (error) {
      await this.operations.transition(operationId, 'FAILED', { errorCode: 'GIT_OPERATION_HANDLER_FAILED' });
      throw error;
    }
    if (!result.success) {
      // Left running, to be claimed again.
      if (result.error instanceof LandingUnfinishedError) return result.error.name;
      await this.operations.transition(operationId, 'FAILED', { errorCode: result.error.name });
      return result.error.name;
    }
    await this.operations.transition(operationId, result.value.status === 'awaiting_conflict' ? 'AWAITING_CONFLICT' : 'SUCCEEDED');
    return result.value.status;
  }

  /** Records a choice for one conflicting file. */
  async resolve(file: string, resolution: ConflictResolution, mergedContent?: string): Promise<void> {
    const useCase = new ResolveConflictsUseCase(this.members, this.audit, this.operations, this.store);
    const resolved = await useCase.execute({ actorId: ACTOR_ID, projectId: this.projectId, path: file, resolution, mergedContent });
    if (!resolved.success) throw resolved.error;
  }

  private readonly flusher = {
    flushPendingWritebacks: async (): Promise<Result<void, Error>> => {
      if (this.flushFailure) return { success: false, error: this.flushFailure };
      await this.onFlush();
      return { success: true, value: undefined };
    },
  };

  /** Completes the paused operation. */
  complete() {
    const { userRepository, editorPreferencesRepository } = commitAuthorRepositories();
    return new CompleteMergeUseCase(
      this.members, this.audit, this.repositories, this.operations, this.runner, this.reconciler(), userRepository, editorPreferencesRepository, this.flusher,
    ).execute({ actorId: ACTOR_ID, projectId: this.projectId });
  }

  private undoUseCase(): UndoPullUseCase {
    return new UndoPullUseCase(
      this.members, this.audit, this.repositories, this.operations, this.runner, this.store, this.reconciler(), this.flusher,
    );
  }

  /** Undoes the latest operation, or abandons the paused one. */
  undo() {
    return this.undoUseCase().execute({ actorId: ACTOR_ID, projectId: this.projectId });
  }

  private discardUseCase(): DiscardChangesUseCase {
    return new DiscardChangesUseCase(
      this.members, this.audit, this.repositories, this.operations, this.runner, this.store, this.reconciler(), this.flusher,
    );
  }

  /** Discards every uncommitted change, as reviewed right before. */
  async discardEverything() {
    const previewed = await new PreviewDiscardUseCase(
      this.members, this.audit, this.repositories, this.runner, this.flusher,
    ).execute({ actorId: ACTOR_ID, projectId: this.projectId });
    if (!previewed.success) throw previewed.error;
    const { changes, fingerprint } = previewed.value;
    const paths = changes.map((change) => change.path);
    return this.discardUseCase().execute({ actorId: ACTOR_ID, projectId: this.projectId, paths, fingerprint });
  }

  /** Has the worker claim the operation that was left running, and finish it. Returns how it ended. */
  async pickUp(): Promise<string> {
    const operation = await this.operations.findActiveOperation(this.projectId);
    if (operation === null) return 'nothing was left running';
    if (operation.kind === 'PULL') return this.runPull(operation.id);
    if (operation.kind === 'BRANCH_SWITCH') return this.runSwitch(operation.id, operation.branch ?? '');
    const handle = createResumedActionHandler(operation.kind === 'DISCARD' ? this.discardUseCase() : this.undoUseCase());
    const outcome = await handle(operation);
    if (outcome.kind === 'succeeded') await this.operations.transition(operation.id, 'SUCCEEDED');
    if (outcome.kind === 'failed') await this.operations.transition(operation.id, 'FAILED', outcome);
    return outcome.kind;
  }

  /** The files still waiting for a choice. */
  async unresolved(): Promise<string[]> {
    const operation = await this.operations.findActiveOperation(this.projectId);
    if (!operation) return [];
    const conflicts = await this.operations.listConflicts(operation.id);
    return conflicts.filter((conflict) => !conflict.resolved).map((conflict) => conflict.path).toSorted();
  }
}
