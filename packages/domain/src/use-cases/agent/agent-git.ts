import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { ValidationError } from '../../errors/common/validation-error';
import type { DomainError } from '../../errors/domain-error';
import { NothingStagedError } from '../../errors/git/nothing-staged';
import { RepositoryNotConnectedError } from '../../errors/git/repository-not-connected';
import type { ProjectGitAccess, ProjectGitChange, ProjectGitChangedFile, ProjectGitCommit } from '../../ports/git/project-git-access';
import type { AgentAuthorizationAllowed } from '../../services/agent-authorizer';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { AUDIT_AGENT_COMMITTED, AUDIT_AGENT_PUSH_REQUESTED } from '../../audit-actions';
import { recordAuditSuccess } from '../audit-recording';
import { agentNameOf } from './agent-edit-support';
import { commitPayload, readCommitRequest } from './agent-file-payload';
import {
  authorizeFileWrite,
  chargedWrite,
  keepForApproval,
  namedPath,
  type AgentFileDependencies,
  type AgentFileWriteResult,
  type FileWriteQuestion,
  type HoldForApproval,
} from './agent-file-support';
import { reportActivity, settleRead, type AgentReadRequest } from './agent-read-support';
import { agentAuditOrigin } from './agent-review-support';
import type { ApprovedAction, ExecutionFailure, PendingActionExecutor } from './decide-pending-action';
import { authorizeAgain } from './file-action-executors';

/** Most commits one page of an agent's history read holds: each costs a second question to git. */
export const AGENT_GIT_LOG_PAGE_MAX = 50;

/** Longest commit message an agent may write, in characters. */
export const AGENT_COMMIT_MESSAGE_MAX = 10_000;

/** Most files one commit of an agent may name. */
export const AGENT_COMMIT_FILES_MAX = 1000;

/** The stores and services an agent's git requests touch. */
export interface AgentGitDependencies extends AgentFileDependencies {
  /** The project's repository, through the process that runs git. */
  readonly git: ProjectGitAccess;
}

/** The project an agent asks about. */
export interface AgentGitProjectInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
}

/** The uncommitted changes an agent may see. */
export interface AgentGitStatus {
  /** The branch checked out. */
  readonly branch: string;
  /** How it stands against its remote. */
  readonly syncStatus: string;
  /** The changes inside the grant's paths. */
  readonly changes: readonly ProjectGitChange[];
}

/** A commit as an agent sees it: only the files inside its paths. */
export interface AgentGitCommit extends ProjectGitCommit {
  /** The files it changed inside the grant's paths. */
  readonly files: readonly string[];
}

/** One page of history as an agent sees it. */
export interface AgentGitLogPage {
  /** The commits that touched the grant's paths, newest first. */
  readonly commits: readonly AgentGitCommit[];
  /** Reads the next page, or null on the last. */
  readonly next: string | null;
}

/** Which page of history an agent asks for. */
export interface AgentGitLogInput extends AgentGitProjectInput {
  /** Only commits that touched this path, or null. */
  readonly path: string | null;
  /** The page size asked for; at most {@link AGENT_GIT_LOG_PAGE_MAX} are read. */
  readonly limit: number;
  /** The `next` of the previous page, or null. */
  readonly cursor: string | null;
}

/** Which difference an agent asks for. */
export interface AgentGitDiffInput extends AgentGitProjectInput {
  /** Only this path, or null for every file the agent may see. */
  readonly path: string | null;
  /** The earlier commit, given with `to`; both null for the uncommitted changes. */
  readonly from: string | null;
  /** The later commit. */
  readonly to: string | null;
}

/** A difference as an agent sees it. */
export interface AgentGitDiff {
  /** The files it covers, inside the grant's paths. */
  readonly files: readonly string[];
  /** Their unified diff. */
  readonly unified: string;
}

/** A commit an agent asks to make. */
export interface CommitForAgentInput extends AgentGitProjectInput {
  /** The commit message. */
  readonly message: string;
  /** The project paths whose changes it takes. */
  readonly files: readonly string[];
}

/** A push an agent asked for, waiting for a person. */
export interface RequestedPush {
  /** What waits for the decision. */
  readonly pendingActionId: PendingActionId;
}

/** Leaves the request origin out when there is none. */
function originOf({ context }: AgentReadRequest): Pick<AgentReadRequest, 'context'> {
  return context === undefined ? {} : { context };
}

/**
 * Asks whether the agent may read the project's git, on the given paths.
 *
 * @param dependencies - The authorizer.
 * @param request - The grant and request origin.
 * @param projectId - The project whose repository is read.
 * @param paths - The paths the read names; empty for none.
 * @returns The allowed decision, or the refusal.
 * @throws {Error} Only on a storage failure.
 */
async function authorizeGitRead(
  dependencies: Pick<AgentGitDependencies, 'authorizer'>,
  request: AgentReadRequest,
  projectId: ProjectId,
  paths: readonly string[],
): Promise<Result<AgentAuthorizationAllowed, AgentRefusedError>> {
  const decision = await dependencies.authorizer.evaluate(request.principal, projectId, 'git.read', paths, { scope: 'git:read', ...originOf(request) });
  return decision.allowed ? { success: true, value: decision } : { success: false, error: new AgentRefusedError(decision.refusal) };
}

/** Tells whether a path lies inside the grant's paths. */
function granted(grant: AgentGrant, path: string): boolean {
  return pathAllowedByPatterns(grant.pathPatterns, path);
}

/** Tells whether a file and the path it came from both lie inside the grant's paths. */
function visible(grant: AgentGrant, { path, previousPath }: Pick<ProjectGitChangedFile, 'path' | 'previousPath'>): boolean {
  return granted(grant, path) && (previousPath === null || granted(grant, previousPath));
}

/** Reads a path the request named, refusing a malformed one. */
function requestedPath(raw: string | null): Result<string | null, ValidationError> {
  if (raw === null) return { success: true, value: null };
  const named = namedPath(raw);
  return named.success ? { success: true, value: named.value.relative } : named;
}

/** Reads the working tree's standing for an agent, only the changes inside its paths. */
export class ReadAgentGitStatus {
  /**
   * @param dependencies - The authorizer, the repository and what settling a read touches.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Reads the status.
   *
   * @param request - The grant and request origin.
   * @param input - The project.
   * @returns The status, a refusal, or why git could not answer.
   * @throws {Error} Only on a storage failure or when git cannot be reached.
   */
  async execute(request: AgentReadRequest, input: AgentGitProjectInput): Promise<Result<AgentGitStatus, DomainError>> {
    const { projectId } = input;
    const allowed = await authorizeGitRead(this.dependencies, request, projectId, []);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const status = await this.dependencies.git.status(projectId, grant.userId);
    if (!status.success) return status;
    const changes = status.value.changes.filter((change) => visible(grant, change));
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'git.status', details: { count: changes.length } });
    return { success: true, value: { branch: status.value.branch, syncStatus: status.value.syncStatus, changes } };
  }
}

/** Reads the history for an agent: the commits that touched its paths, with only those files. */
export class ReadAgentGitLog {
  /**
   * @param dependencies - The authorizer, the repository and what settling a read touches.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Reads one page. A commit that moved a file in from outside the grant's paths is left out, since it would
   * name that path.
   *
   * @param request - The grant and request origin.
   * @param input - The project, the path and the page.
   * @returns The page, a refusal (a path outside the grant is not found), or why git could not answer.
   * @throws {Error} Only on a storage failure or when git cannot be reached.
   */
  async execute(request: AgentReadRequest, input: AgentGitLogInput): Promise<Result<AgentGitLogPage, DomainError>> {
    const { projectId } = input;
    const path = requestedPath(input.path);
    if (!path.success) return path;
    const allowed = await authorizeGitRead(this.dependencies, request, projectId, path.value === null ? [] : [path.value]);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const limit = Math.max(1, Math.min(input.limit, AGENT_GIT_LOG_PAGE_MAX));
    const page = await this.dependencies.git.history(projectId, grant.userId, { path: path.value, limit, cursor: input.cursor });
    if (!page.success) return page;
    const commits: AgentGitCommit[] = [];
    for (const commit of page.value.commits) {
      const changed = await this.dependencies.git.changedFiles(projectId, grant.userId, commit.hash);
      if (!changed.success) return changed;
      const files = changed.value.filter((file) => granted(grant, file.path));
      if (files.length > 0 && files.every((file) => visible(grant, file))) commits.push({ ...commit, files: files.map((file) => file.path) });
    }
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'git.log', details: { count: commits.length } });
    return { success: true, value: { commits, next: page.value.next } };
  }
}

/** One file's part of a unified diff, with every path it names. */
interface DiffSection {
  /** The file's path after the change. */
  readonly path: string;
  /** Every path the part names, before and after. */
  readonly paths: readonly string[];
  /** The text of the part. */
  readonly text: string;
}

/** How a part's first line starts. */
const HEADER_START = 'diff --git ';

/** C escapes git writes inside a quoted path, by the letter after the backslash. */
const C_ESCAPES: ReadonlyMap<string, number> = new Map([
  ['a', 0x07], ['b', 0x08], ['t', 0x09], ['n', 0x0A], ['v', 0x0B], ['f', 0x0C], ['r', 0x0D], ['"', 0x22], ['\\', 0x5C],
]);

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** A path read from the start of a text, and the text after it. */
interface ReadPath {
  /** The path, unquoted. */
  readonly path: string;
  /** What follows the path on the line. */
  readonly rest: string;
}

/**
 * Reads a path git quoted: `"…"` with C escapes, an octal escape standing for one byte of the UTF-8 name.
 *
 * @param text - Text starting with the opening quote.
 * @returns The path and what follows the closing quote, or null when the quoting or the bytes are not valid.
 */
function readQuotedPath(text: string): ReadPath | null {
  const bytes: number[] = [];
  let at = 1;
  while (at < text.length && text[at] !== '"') {
    if (text[at] !== '\\') {
      const point = text.codePointAt(at) ?? 0;
      const char = String.fromCodePoint(point);
      bytes.push(...utf8.encode(char));
      at += char.length;
      continue;
    }
    const next = text[at + 1] ?? '';
    const octal = /^[0-3][0-7]{2}/.exec(text.slice(at + 1, at + 4))?.[0];
    const escaped = C_ESCAPES.get(next);
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      at += 4;
    } else if (escaped === undefined) {
      return null;
    } else {
      bytes.push(escaped);
      at += 2;
    }
  }
  if (at >= text.length) return null;
  try {
    return { path: strictUtf8.decode(new Uint8Array(bytes)), rest: text.slice(at + 1) };
  } catch {
    return null;
  }
}

/**
 * Reads a path as git prints it after `---`, `+++`, `rename from` and the like: quoted with C escapes when the
 * name has a control character, a quote, a backslash or (unless `core.quotePath` is off) a non-ASCII byte, and
 * otherwise plain, ended by a tab when the name has a space. A plain path never holds a tab, which git would
 * have quoted.
 *
 * @param value - What follows the line's marker.
 * @param prefix - The prefix git puts before the path (`a/` or `b/`), or `''` for none.
 * @returns The path without its prefix, `/dev/null` as given, or null when it cannot be read.
 */
function readLinePath(value: string, prefix: string): string | null {
  let path: string;
  if (value.startsWith('"')) {
    const quoted = readQuotedPath(value);
    if (quoted === null || !(quoted.rest === '' || quoted.rest.startsWith('\t'))) return null;
    path = quoted.path;
  } else {
    path = value.split('\t', 1)[0] ?? '';
    if (path === '/dev/null') return path;
  }
  return path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : null;
}

/**
 * Reads the path of a part's first line when git quoted both of its paths, as `"a/x" "b/x"`.
 *
 * @param rest - The line after `diff --git `.
 * @returns The path after the change, or null.
 */
function quotedHeaderPath(rest: string): string | null {
  const before = rest.startsWith('"') ? readQuotedPath(rest) : null;
  if (before === null || !before.rest.startsWith(' "')) return null;
  const after = readQuotedPath(before.rest.slice(1));
  if (after?.rest !== '' || !after.path.startsWith('b/') || !before.path.startsWith('a/')) return null;
  return before.path.slice(2) === after.path.slice(2) ? after.path.slice(2) : null;
}

/**
 * Reads the path of a part's first line when both paths in it are the same, as `a/x b/x` or quoted.
 *
 * @param header - The first line.
 * @returns The path, or null.
 */
function headerPath(header: string): string | null {
  if (!header.startsWith(HEADER_START)) return null;
  const rest = header.slice(HEADER_START.length);
  if (rest.startsWith('"')) return quotedHeaderPath(rest);
  if (!rest.startsWith('a/')) return null;
  const plain = rest.slice(2);
  const length = (plain.length - ' b/'.length) / 2;
  if (!Number.isInteger(length) || length <= 0) return null;
  const before = plain.slice(0, length);
  return plain.slice(length, length + 3) === ' b/' && plain.slice(length + 3) === before ? before : null;
}

/** The markers of lines that name a path: the prefix git puts before it, and whether it is the path after the change. */
const PATH_MARKERS: readonly { readonly marker: string; readonly prefix: string; readonly after: boolean }[] = [
  { marker: '--- ', prefix: 'a/', after: false },
  { marker: '+++ ', prefix: 'b/', after: true },
  { marker: 'rename from ', prefix: '', after: false },
  { marker: 'rename to ', prefix: '', after: true },
  { marker: 'copy from ', prefix: '', after: false },
  { marker: 'copy to ', prefix: '', after: true },
];

/**
 * Reads the paths one part of a unified diff names, unquoting the ones git quoted and dropping the tab git
 * ends a name with a space with. A path that cannot be read cannot be matched against the grant, so the part
 * counts as unreadable and is left out.
 *
 * @param text - The part, starting with its `diff --git` line.
 * @returns The part, or null when its paths cannot be read.
 */
function diffSection(text: string): DiffSection | null {
  const lines = text.split('\n');
  const paths: string[] = [];
  let path: string | null = null;
  for (const line of lines.slice(1)) {
    if (line.startsWith('@@')) break;
    const named = PATH_MARKERS.find(({ marker }) => line.startsWith(marker));
    if (named === undefined) continue;
    const read = readLinePath(line.slice(named.marker.length), named.prefix);
    if (read === null) return null;
    if (read === '/dev/null') continue;
    paths.push(read);
    if (named.after) path = read;
  }
  if (paths.length === 0) {
    const header = headerPath(lines[0] ?? '');
    if (header === null) return null;
    paths.push(header);
  }
  return { path: path ?? paths[0] ?? '', paths, text };
}

/**
 * Splits a unified diff into the parts of its files. A part starts after a line feed only: a changed line
 * may hold any other line break, and what follows that is still the file's text.
 *
 * @param unified - The whole diff.
 * @returns Each file's part, or null for a part whose paths cannot be read.
 */
function diffSections(unified: string): (DiffSection | null)[] {
  const starts = [...unified.matchAll(/(?<=^|\n)diff --git /g)].map(({ index }) => index);
  return starts.map((start, index) => diffSection(unified.slice(start, starts[index + 1] ?? unified.length)));
}

/** Reads a difference for an agent: only the files inside its paths. */
export class ReadAgentGitDiff {
  /**
   * @param dependencies - The authorizer, the repository, the read limit and what settling a read touches.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Reads the difference.
   *
   * @param request - The grant and request origin.
   * @param input - The project, the path and the commits.
   * @returns The difference, a refusal (a path outside the grant is not found, one larger than a read
   *   may return is `limit`), or why git could not answer.
   * @throws {Error} Only on a storage failure or when git cannot be reached.
   */
  async execute(request: AgentReadRequest, input: AgentGitDiffInput): Promise<Result<AgentGitDiff, DomainError>> {
    const { projectId } = input;
    const path = requestedPath(input.path);
    if (!path.success) return path;
    const allowed = await authorizeGitRead(this.dependencies, request, projectId, path.value === null ? [] : [path.value]);
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const diff = await this.dependencies.git.diff(projectId, grant.userId, { path: path.value, from: input.from, to: input.to });
    if (!diff.success) return diff;
    const kept = diffSections(diff.value).filter(
      (section): section is DiffSection => section !== null && section.paths.every((named) => granted(grant, named)),
    );
    const unified = kept.map(({ text }) => text).join('');
    const { readMaxBytes } = await this.dependencies.settings.defaults();
    if (Buffer.byteLength(unified, 'utf8') > readMaxBytes) {
      return { success: false, error: new AgentRefusedError(AgentRefusal.create('limit', 'The difference is larger than one read may return; ask for one file.')) };
    }
    const files = kept.map((section) => section.path);
    await settleRead(this.dependencies, request, grant, { projectId, file: null, operation: 'git.diff', details: { files: files.length } });
    return { success: true, value: { files, unified } };
  }
}

/** Says in words for the approver why git did not make a commit. */
function commitFailureOf(error: DomainError): string {
  if (error instanceof RepositoryNotConnectedError) return 'The project has no git repository any more. Nothing was committed.';
  if (error instanceof NothingStagedError) return 'Those files have nothing to commit any more.';
  return 'Git did not make the commit. Nothing was committed.';
}

/** A commit git made for an agent. */
interface MadeCommit {
  /** The project. */
  readonly projectId: ProjectId;
  /** The commit. */
  readonly made: ProjectGitCommit;
  /** The files it took. */
  readonly files: readonly string[];
}

/**
 * Records an agent's commit and counts the agent as active in the project.
 *
 * @param dependencies - The audit log and what reporting activity needs.
 * @param grant - The grant, as the last authorization read it.
 * @param commit - The commit made, in which project, with which files.
 * @param approval - The approval it ran under, or null.
 * @param context - The request origin.
 * @throws {Error} Only on a storage failure.
 */
async function settleCommit(
  dependencies: AgentGitDependencies,
  grant: AgentGrant,
  commit: MadeCommit,
  approval: { readonly actionId: PendingActionId; readonly approvedById: string } | null,
  context: AgentReadRequest['context'],
): Promise<void> {
  const { projectId, made, files } = commit;
  await recordAuditSuccess(
    dependencies.auditLog,
    {
      actorId: grant.userId,
      projectId,
      action: AUDIT_AGENT_COMMITTED,
      resourceType: 'Project',
      resourceId: projectId.value,
      metadata: {
        ...agentAuditOrigin(grant, await agentNameOf(dependencies.clients, grant)),
        hash: made.hash,
        files: [...files],
        ...(approval === null ? {} : { pendingActionId: approval.actionId.value, approvedById: approval.approvedById }),
      },
      context,
    },
    dependencies.logger,
  );
  await reportActivity(dependencies, grant, projectId, null);
}

/** The first line of a commit message. */
function subjectOf(message: string): string {
  return message.split('\n', 1)[0] ?? '';
}

/**
 * Lists the paths a commit of the named files touches: the files, and for each pending rename among them
 * the path it was renamed from, whose deletion the people's commit records with it.
 *
 * @param git - The repository's status.
 * @param projectId - Whose repository git is asked about.
 * @param actor - As whom git is asked.
 * @param files - The files the commit names.
 * @returns Every path the commit touches, the named files first; or why git could not answer.
 * @throws {Error} Only when the process that runs git cannot be reached.
 */
async function committedPaths(
  git: Pick<ProjectGitAccess, 'status'>,
  projectId: ProjectId,
  actor: AgentGrant['userId'],
  files: readonly string[],
): Promise<Result<readonly string[], DomainError>> {
  const status = await git.status(projectId, actor);
  if (!status.success) return status;
  const paths = [...files];
  for (const { path, previousPath, changeType } of status.value.changes) {
    if (changeType === 'renamed' && previousPath !== null && files.includes(path) && !paths.includes(previousPath)) paths.push(previousPath);
  }
  return { success: true, value: paths };
}

/** Commits pending changes for an agent, through the people's commit, as the agent's user. */
export class CommitForAgent {
  /**
   * @param dependencies - The authorizer, the quota, the pending actions and the repository.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Commits the files, or keeps the commit for approval while the instance requires it.
   *
   * @param request - The grant and request origin.
   * @param input - The project, the message and the files.
   * @returns The commit or the waiting action; a refusal (a file outside the grant is not found); or why git
   *   did not commit.
   * @throws {Error} Only on a storage failure or when git cannot be reached.
   */
  async execute(request: AgentReadRequest, input: CommitForAgentInput): Promise<Result<AgentFileWriteResult<ProjectGitCommit>, DomainError>> {
    const { projectId, message } = input;
    if (message.trim() === '' || message.length > AGENT_COMMIT_MESSAGE_MAX) {
      return { success: false, error: new ValidationError('The commit message is empty or too long') };
    }
    const files: string[] = [];
    for (const raw of input.files) {
      const named = namedPath(raw);
      if (!named.success) return named;
      if (!files.includes(named.value.relative)) files.push(named.value.relative);
    }
    if (files.length === 0 || files.length > AGENT_COMMIT_FILES_MAX) {
      return { success: false, error: new ValidationError(`A commit names between 1 and ${AGENT_COMMIT_FILES_MAX} files`) };
    }
    const named: FileWriteQuestion = { capability: 'git.commit', scope: 'git:commit', paths: files };
    const allowedNamed = await authorizeFileWrite(this.dependencies, request, projectId, named);
    if (!allowedNamed.success) return allowedNamed;
    // A rename is committed with the deletion of the file it came from, which must be inside the grant too.
    const touched = await committedPaths(this.dependencies.git, projectId, allowedNamed.value.grant.userId, files);
    if (!touched.success) return touched;
    const question: FileWriteQuestion = { ...named, paths: touched.value };
    const allowed = touched.value.length === files.length ? allowedNamed : await authorizeFileWrite(this.dependencies, request, projectId, question);
    if (!allowed.success) return allowed;
    const count = files.length === 1 ? '1 file' : `${files.length} files`;
    const hold: HoldForApproval = (decision) =>
      keepForApproval(this.dependencies, request, decision, {
        projectId,
        kind: 'DIRECT_WRITE',
        payload: commitPayload({ message, files }),
        effects: [`Commits ${count}: ${subjectOf(message)}`, ...files],
      });
    if (allowed.value.needsApproval) return hold(allowed.value);
    // No guard around it: a commit writes none of the files, and git's commit waits for every write announced there.
    return chargedWrite(this.dependencies, request, projectId, question, allowed.value.grant, hold, async ({ grant }) => {
      const made = await this.dependencies.git.commit(projectId, grant.userId, { message, paths: files });
      if (!made.success) return made;
      await settleCommit(this.dependencies, grant, { projectId, made: made.value, files }, null, request.context);
      return { success: true, value: { kind: 'applied', value: made.value } };
    });
  }
}

/** Makes an approved commit of an agent, checked again as it runs. */
export class CommitExecutor implements PendingActionExecutor {
  /**
   * @param dependencies - The authorizer and the repository.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Tells that a commit writes none of the project's files.
   *
   * @returns Always false.
   */
  writesProjectFiles(): boolean {
    return false;
  }

  /** @inheritdoc */
  async run(approved: ApprovedAction): Promise<ExecutionFailure> {
    const { action, approvedById } = approved;
    const request = readCommitRequest(action.payload);
    if (request === null) return 'The request cannot be read any more.';
    const named = await authorizeAgain(this.dependencies, approved, { capability: 'git.commit', scope: 'git:commit', paths: request.files });
    if (!named.success) return named.error;
    // A rename that appeared since is committed with the deletion of the file it came from: inside the grant too.
    const touched = await committedPaths(this.dependencies.git, action.projectId, named.value.grant.userId, request.files);
    if (!touched.success) return commitFailureOf(touched.error);
    const allowed = touched.value.length === request.files.length
      ? named
      : await authorizeAgain(this.dependencies, approved, { capability: 'git.commit', scope: 'git:commit', paths: touched.value });
    if (!allowed.success) return allowed.error;
    const { grant } = allowed.value;
    const made = await this.dependencies.git.commit(action.projectId, grant.userId, { message: request.message, paths: request.files });
    if (!made.success) return commitFailureOf(made.error);
    const approval = { actionId: action.id, approvedById: approvedById.value };
    await settleCommit(this.dependencies, grant, { projectId: action.projectId, made: made.value, files: request.files }, approval, approved.context);
    return null;
  }
}

/** Asks for a push of the project's commits, which always waits for a person who enters their password again. */
export class RequestPushForAgent {
  /**
   * @param dependencies - The authorizer, the quota, the pending actions and the repository.
   */
  constructor(private readonly dependencies: AgentGitDependencies) {}

  /**
   * Keeps the push for approval, listing every commit it would send.
   *
   * @param request - The grant and request origin.
   * @param input - The project.
   * @returns The waiting action; a refusal; that there is nothing to push; or why git could not answer.
   * @throws {Error} Only on a storage failure or when git cannot be reached.
   */
  async execute(request: AgentReadRequest, input: AgentGitProjectInput): Promise<Result<RequestedPush, DomainError>> {
    const { projectId } = input;
    const allowed = await authorizeFileWrite(this.dependencies, request, projectId, { capability: 'git.push_request', scope: 'git:commit', paths: [] });
    if (!allowed.success) return allowed;
    const { grant } = allowed.value;
    const status = await this.dependencies.git.status(projectId, grant.userId);
    if (!status.success) return status;
    const outgoing = await this.dependencies.git.outgoing(projectId, grant.userId);
    if (!outgoing.success) return outgoing;
    const { commits } = outgoing.value;
    if (commits.length === 0) return { success: false, error: new ValidationError('There is nothing to push') };
    const { branch } = status.value;
    const count = commits.length === 1 ? '1 commit' : `${commits.length} commits`;
    const kept = await keepForApproval(this.dependencies, request, allowed.value, {
      projectId,
      kind: 'PUSH',
      payload: { branch, commits: commits.map(({ hash }) => hash) },
      effects: [`Pushes ${count} of ${branch} to the remote`, ...commits.map(({ hash, message }) => `${hash.slice(0, 7)} ${subjectOf(message)}`)],
    });
    if (!kept.success) return kept;
    const { pendingActionId } = kept.value;
    await recordAuditSuccess(
      this.dependencies.auditLog,
      {
        actorId: grant.userId,
        projectId,
        action: AUDIT_AGENT_PUSH_REQUESTED,
        resourceType: 'Project',
        resourceId: projectId.value,
        metadata: {
          ...agentAuditOrigin(grant, await agentNameOf(this.dependencies.clients, grant)),
          pendingActionId: pendingActionId.value,
          commits: commits.length,
        },
        context: request.context,
      },
      this.dependencies.logger,
    );
    return { success: true, value: { pendingActionId } };
  }
}
