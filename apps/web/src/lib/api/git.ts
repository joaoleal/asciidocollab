/**
 * Git repository import API client: starts importing a remote repository into a brand-new project,
 * and polls the long-running operation that clone runs as.
 */
import { apiRequest } from '@/lib/api/transport';
import type {
  ActiveGitOperationDto,
  BehindAheadDto,
  GitLiveUpdatesDto,
  BlameDto,
  BranchDto,
  BranchListDto,
  RemoteBranchListDto,
  ChangedFilesDto,
  CommitDto,
  GitHistoryPageDto,
  GitProvidersDto,
  ConflictListDto,
  ConflictResolution,
  ConflictStagesDto,
  DiscardPreviewDto,
  FileDiffDto,
  FileGitStatus,
  GitOperationStatusDto,
  GitProvider,
  GitRepositoryDto,
  GitStatusDto,
  GitReattachResultDto,
  PullPreviewDto,
  PushPreviewDto,
} from '@asciidocollab/shared';

/** Appends the defined entries of `parameters` to a query string (empty when none apply). */
/**
 * Turns a file path into the repository-relative form the git endpoints name files by. The editor
 * and file tree key every file by its leading-slash tree path (`/guide.adoc`), while git resolves a
 * leading slash against the filesystem root and fails, so a tree path handed straight through would
 * never match a tracked file. Paths already relative pass through unchanged.
 */
function toRepositoryRelativePath(path: string): string {
  return path.replace(/^\/+/, '');
}

function toQueryString(parameters: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

/** Request body for `POST /api/git/import`. */
export interface ImportRepositoryInput {
  /** The git hosting provider the remote lives on. */
  provider: GitProvider;
  /** The remote repository's URL. */
  remoteUrl: string;
  /**
   * The plaintext access token to authenticate with. Sent once in this request body; this client
   * never stores, logs, or otherwise retains it.
   */
  token: string;
  /** The branch to import. Left out entirely when not given, so the server falls back to the remote's default. */
  branch?: string;
  /**
   * The account username for providers whose token authenticates as a named user (a Bitbucket Data
   * Center personal HTTP access token). Left out when not given; providers that take none ignore it.
   */
  accountUsername?: string;
}

/** What starting an import hands back: the operation to poll and the project it will populate. */
export interface ImportRepositoryResult {
  /** Identifier of the newly queued import operation. */
  operationId: string;
  /** Identifier of the new project the import will populate once it succeeds. */
  projectId: string;
}

/**
 * Starts importing a remote git repository as a brand-new project, owned by the caller. Resolves
 * as soon as the server has queued the import (`202`) — the returned identifiers are for polling
 * {@link getGitOperation}, not a sign the clone itself has finished.
 */
export async function importRepository(input: ImportRepositoryInput): Promise<ImportRepositoryResult> {
  return apiRequest('/api/git/import', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Reads the current state of a git operation (import, pull, push, …) belonging to a project.
 * Callers poll this on an interval until {@link isGitOperationTerminal} says to stop.
 */
export async function getGitOperation(projectId: string, operationId: string): Promise<GitOperationStatusDto> {
  return apiRequest(`/api/projects/${projectId}/git/operations/${operationId}`);
}

/** Response shape of `GET /api/projects/:projectId/git/tree-status`. */
export interface GitTreeStatus {
  /** Per-file git status, keyed by file node id. Files with no entry are unchanged. */
  statusByFileNodeId: Record<string, FileGitStatus>;
}

/**
 * Reads each file's current git status (modified, staged, untracked, …) for the project's file tree,
 * keyed by file node id. Callers treat a not-connected / 404 refusal (a project with no git repo) as
 * an empty map rather than an error — see {@link useGitTreeStatus}.
 */
export async function getGitTreeStatus(projectId: string): Promise<GitTreeStatus> {
  return apiRequest(`/api/projects/${projectId}/git/tree-status`);
}

/** Optional extras a {@link getGitStatus} read can ask for. */
export interface GetGitStatusOptions {
  /** Also list the paths git ignores (`GitStatusDto.ignored`). Costs the server a second tree walk. */
  includeIgnored?: boolean;
}

/**
 * Reads the project's connected repository's working-tree status: the current branch, its sync
 * state, and every pending change bucketed by staged/unstaged/untracked/conflicted. The commit
 * dialog lists staged ∪ unstaged ∪ untracked as what a commit would include, and asks for the
 * ignored paths separately, only when its "Ignored files" section is opened.
 *
 * @param projectId - The project whose repository to read.
 * @param options - `includeIgnored` also lists the ignored paths.
 * @returns The bucketed status.
 * @throws {ApiError} When the server refuses the read.
 */
export async function getGitStatus(projectId: string, options: GetGitStatusOptions = {}): Promise<GitStatusDto> {
  const query = options.includeIgnored === true ? '?includeIgnored=true' : '';
  return apiRequest(`/api/projects/${projectId}/git/status${query}`);
}

/**
 * Commits the project's pending changes with the given message — all of them, or only `paths` when
 * the user picked some. Named `commitChanges` (rather than `commit`) to stay unambiguous next to
 * unrelated React/git terminology.
 *
 * @param projectId - The project to commit in.
 * @param message - What the commit records as its description.
 * @param paths - The only paths to commit; omit to commit every pending change.
 * @returns The recorded commit.
 * @throws {ApiError} When the server refuses the commit.
 */
export async function commitChanges(
  projectId: string,
  message: string,
  paths?: readonly string[],
): Promise<{ commit: CommitDto }> {
  return apiRequest(`/api/projects/${projectId}/git/commit`, {
    method: 'POST',
    body: JSON.stringify(paths === undefined ? { message } : { message, paths }),
  });
}

/**
 * Reads how far the project's connected repository's current branch stands from its remote —
 * ahead/behind commit counts, as of the last time the remote-tracking ref was updated (not a live
 * network fetch). The status bar uses this for its real counts; `GitStatusDto.ahead`/`.behind` are a
 * fixed-`0` placeholder and must not be used for this.
 */
export async function getBehindAhead(projectId: string): Promise<BehindAheadDto> {
  return apiRequest(`/api/projects/${projectId}/git/behind-ahead`);
}

/**
 * Reads how remote changes reach the project: by provider webhook, or by background polling and
 * why. A stored-state read — it never contacts the provider.
 */
export async function getGitLiveUpdates(projectId: string): Promise<GitLiveUpdatesDto> {
  return apiRequest(`/api/projects/${projectId}/git/live-updates`);
}

/** What starting a pull hands back: the operation to poll. */
export interface StartPullResult {
  /** Identifier of the newly queued pull operation. */
  operationId: string;
  /** Identifier of the project the pull applies to. */
  projectId: string;
}

/**
 * Starts pulling the connected repository's remote changes into the project. Resolves as soon as the
 * server has queued the pull (`202`) — the returned identifier is for polling {@link getGitOperation},
 * not a sign the pull itself has finished. Refused with a `409 open_files_need_confirm` when files are
 * open in live editing sessions and `confirmAffectsOpenFiles` was not passed as `true`.
 */
export async function startPull(
  projectId: string,
  options?: { confirmAffectsOpenFiles?: boolean },
): Promise<StartPullResult> {
  return apiRequest(`/api/projects/${projectId}/git/pull`, {
    method: 'POST',
    body: JSON.stringify(options?.confirmAffectsOpenFiles ? { confirmAffectsOpenFiles: true } : {}),
  });
}

/** What starting a push hands back: the operation to poll. */
export interface StartPushResult {
  /** Identifier of the newly queued push operation. */
  operationId: string;
  /** Identifier of the project the push applies to. */
  projectId: string;
}

/**
 * Starts pushing the connected repository's committed history to its remote. Resolves as soon as
 * the server has queued the push (`202`) — the returned identifier is for polling
 * {@link getGitOperation}, not a sign the push itself has finished. Unlike {@link startPull}, this
 * never refuses with a synchronous confirm-needed status: a non-fast-forward or credential failure
 * surfaces only later, through the polled operation's `FAILED` state and `errorCode`.
 */
export async function startPush(projectId: string): Promise<StartPushResult> {
  return apiRequest(`/api/projects/${projectId}/git/push`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** What asking for a remote refresh hands back: the queued fetch operation to poll. */
export interface StartRemoteRefreshResult {
  /** Identifier of the newly queued fetch operation. */
  operationId: string;
  /** Identifier of the project the fetch applies to. */
  projectId: string;
}

/**
 * Asks the server to check the remote for new commits now ("Check for updates"), instead of waiting
 * for the git worker's next background refresh. Resolves once the refs-only fetch is queued (`202`)
 * — poll {@link getGitOperation} with the returned identifier to learn when the ahead/behind counts
 * have been recomputed. A fetch already running (a background refresh or another member's check), or
 * one that finished seconds ago, is joined rather than refused — the identifier is then that fetch's.
 * Refuses with `409 git_operation_in_progress` only while a different kind of operation holds the
 * project.
 */
export async function startRemoteRefresh(projectId: string): Promise<StartRemoteRefreshResult> {
  return apiRequest(`/api/projects/${projectId}/git/fetch`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/**
 * Reads the project's current whole-project git operation, if any — the collaboration-facing "git
 * activity" signal: any member's or the system's `QUEUED`/`RUNNING`/`AWAITING_CONFLICT` operation,
 * not just one the caller started. Callers poll this on an interval — see the `useGitActivity` hook.
 */
export async function getActiveGitOperation(projectId: string): Promise<ActiveGitOperationDto> {
  return apiRequest(`/api/projects/${projectId}/git/active-operation`);
}

/**
 * Reads the project's connected repository's local branches and which one is currently checked
 * out. Any project member may read this (unlike creating or switching, which require editor tier).
 */
export async function getBranches(projectId: string): Promise<BranchListDto> {
  return apiRequest(`/api/projects/${projectId}/git/branches`);
}

/** What creating a branch hands back. A freshly created branch is never the checked-out one. */
export interface CreateBranchResult {
  /** The newly created branch. */
  branch: BranchDto;
}

/**
 * Creates a new branch from the project's current branch tip. Synchronous, unlike checkout/pull —
 * creating a branch does not touch the working tree, so there is no operation to poll.
 */
export async function createBranch(projectId: string, name: string): Promise<CreateBranchResult> {
  return apiRequest(`/api/projects/${projectId}/git/branches`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

/** The two synchronous refusals `checkoutBranch` can be retried past, once the caller confirms. */
export type { BranchSwitchConfirmCode } from '@asciidocollab/shared';

/** Request body for {@link checkoutBranch}. */
export interface CheckoutBranchInput {
  /** The branch to switch to. */
  name: string;
  /** Acknowledges that files open in live editing sessions may be affected by the switch. */
  confirmAffectsOpenFiles?: boolean;
  /** Acknowledges that uncommitted local changes should ride across the switch (stashed and reapplied). */
  stashLocal?: boolean;
}

/** What starting a branch switch hands back: the operation to poll. */
export interface CheckoutBranchResult {
  /** Identifier of the newly queued branch-switch operation. */
  operationId: string;
  /** Identifier of the project the switch applies to. */
  projectId: string;
}

/**
 * Starts switching the connected repository's checked-out branch. Resolves as soon as the server
 * has queued the switch (`202`) — the returned identifier is for polling {@link getGitOperation},
 * not a sign the switch itself has finished. Refused with `409` while a condition is still
 * unacknowledged — pending working-tree changes need `stashLocal`, files open in live editing
 * sessions need `confirmAffectsOpenFiles`. The refusal's `ApiError.details.requiredConfirmations`
 * lists EVERY unacknowledged condition (read it with `readBranchSwitchConfirmCodes`), so one
 * retry acknowledging all of them is never refused for a condition the caller was not told about.
 */
export async function checkoutBranch(
  projectId: string,
  input: CheckoutBranchInput,
): Promise<CheckoutBranchResult> {
  const body: { name: string; confirmAffectsOpenFiles?: boolean; stashLocal?: boolean } = { name: input.name };
  if (input.confirmAffectsOpenFiles) body.confirmAffectsOpenFiles = true;
  if (input.stashLocal) body.stashLocal = true;
  return apiRequest(`/api/projects/${projectId}/git/checkout`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** The `GitOperationStatusDto` states that mean polling should stop. */
const TERMINAL_STATES: ReadonlySet<GitOperationStatusDto['state']> = new Set([
  'SUCCEEDED',
  'FAILED',
  'ABORTED',
]);

/** Whether a git operation has reached a terminal state (won't change on further polling). */
export function isGitOperationTerminal(state: GitOperationStatusDto['state']): boolean {
  return TERMINAL_STATES.has(state);
}

/**
 * Reads the project's currently conflicting files, for the conflict resolution panel — the awaiting
 * operation's `operationId` plus one summary per conflicting file (path, whether it's binary, and
 * whether it has already been resolved). A project with no conflicts awaiting resolution refuses
 * with `404`; see {@link useConflicts} for how that resolves to "not in conflict" rather than an error.
 */
export async function getConflicts(projectId: string): Promise<ConflictListDto> {
  return apiRequest(`/api/projects/${projectId}/git/conflicts`);
}

/**
 * Reads one conflicting file's three-way content — the merge-base, "ours", and "theirs" versions —
 * for the inline merge editor. The path travels in the query string, because the server refuses a URL
 * segment over 100 characters.
 */
export async function getConflictStages(projectId: string, path: string): Promise<ConflictStagesDto> {
  return apiRequest(`/api/projects/${projectId}/git/conflicts/stages?path=${encodeURIComponent(path)}`);
}

/** Request body for {@link resolveConflict}. */
export interface ResolveConflictInput {
  /** How this file's conflict is being resolved. */
  resolution: ConflictResolution;
  /** The final merged text. Required (and only sent) when `resolution` is `'merged'`. */
  mergedContent?: string;
  /** The version of the sides the merge was made from, so that the server refuses it once they changed. */
  stagesVersion?: string;
}

/**
 * Resolves one conflicting file: keep "ours", take "theirs", or apply the caller's merged text.
 * `mergedContent` is included in the request body only when `resolution` is `'merged'` — sending it for
 * `'ours'`/`'theirs'` would suggest content neither of those resolutions uses.
 */
export async function resolveConflict(
  projectId: string,
  path: string,
  input: ResolveConflictInput,
): Promise<{ resolved: true }> {
  const body: ResolveConflictInput =
    input.resolution === 'merged' ? { resolution: input.resolution, mergedContent: input.mergedContent, stagesVersion: input.stagesVersion } : { resolution: input.resolution };
  return apiRequest(`/api/projects/${projectId}/git/conflicts/resolve`, {
    method: 'POST',
    body: JSON.stringify({ path, ...body }),
  });
}

/** What completing a paused pull hands back: the operation to poll. */
export interface CompletePullResult {
  /** Identifier of the newly queued completion operation. */
  operationId: string;
}

/**
 * Completes a pull that paused on conflicts, once every conflicting file has been resolved.
 * Resolves as soon as the server has queued the completion (`202`) — the returned identifier is for
 * polling {@link getGitOperation}, not a sign completion itself has finished. Refused with
 * `409 unresolved_conflicts` when a file is still unresolved.
 */
export async function completePull(projectId: string): Promise<CompletePullResult> {
  return apiRequest(`/api/projects/${projectId}/git/pull/complete`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** What undoing hands back: the operation that was undone. */
export interface UndoPullResult {
  /** Identifier of the undone operation. */
  operationId: string;
}

/**
 * Abandons a pull or branch switch that paused on conflicts, or takes back the last one that
 * completed. Refused with `409 nothing_to_undo` when there is neither, and with
 * `409 changed_since_operation` — nothing undone, the work at stake in the error's `details` — when
 * undoing would lose something done since, or `operationId` is no longer the latest operation.
 *
 * @param projectId - The project to change.
 * @param operationId - The pull or switch the user means, when known, so that nobody else's is undone.
 * @returns The undone operation.
 */
export async function undoPull(projectId: string, operationId?: string): Promise<UndoPullResult> {
  return apiRequest(`/api/projects/${projectId}/git/undo-pull`, {
    method: 'POST',
    body: JSON.stringify(operationId === undefined ? {} : { operationId }),
  });
}

/**
 * Re-attaches a connected project whose git working tree is missing — the repair for a status read
 * refused with `409 needs_reattach`. The server uses the stored credential and leaves every project
 * file as it is; a project whose working tree is present is left alone (`reattached: false`).
 */
export async function reattachRepository(projectId: string): Promise<GitReattachResultDto> {
  return apiRequest(`/api/projects/${projectId}/git/reattach`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** Request body shared by {@link connectRepository} and {@link initializeRepository}. */
export interface RepositoryConnectionInput {
  /** The git hosting provider the remote lives on. */
  provider: GitProvider;
  /** The remote repository's URL. */
  remoteUrl: string;
  /**
   * The plaintext access token to authenticate with. Sent once in this request body; this client
   * never stores, logs, or otherwise retains it.
   */
  token: string;
  /**
   * The branch to check out (connect) or initialize on (initialize). Omitted when not given, so the
   * server falls back to its own default.
   */
  branch?: string;
  /**
   * The account username for providers whose token authenticates as a named user (a Bitbucket Data
   * Center personal HTTP access token). Left out when not given; providers that take none ignore it.
   */
  accountUsername?: string;
}

/** What a successful connect hands back: the newly connected repository. */
export interface ConnectRepositoryResult {
  /** The project's now-connected repository. */
  repository: GitRepositoryDto;
}

/**
 * Links the project to an EXISTING remote branch, running a connectivity/authentication preflight
 * synchronously — this resolves only once that preflight and the link (a working tree attached to
 * the branch, the project's files left as they are) have succeeded (`201`), unlike
 * {@link initializeRepository}. Nothing is pushed: whatever differs from the branch shows as changes
 * to commit and push.
 */
export async function connectRepository(
  projectId: string,
  input: RepositoryConnectionInput,
): Promise<ConnectRepositoryResult> {
  const body: RepositoryConnectionInput = {
    provider: input.provider,
    remoteUrl: input.remoteUrl,
    token: input.token,
  };
  if (input.branch) body.branch = input.branch;
  if (input.accountUsername) body.accountUsername = input.accountUsername;
  return apiRequest(`/api/projects/${projectId}/git/connect`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Reads which providers currently have the guided OAuth authorization-code + PKCE connect flow
 * available (an operator has registered that provider's OAuth app). A provider absent from this
 * list still supports manual PAT connect — this only gates the "Connect with <provider>" button.
 */
export async function getOAuthProviders(): Promise<{ providers: GitProvider[] }> {
  return apiRequest('/api/git/oauth/providers');
}

/**
 * Reads which git hosting providers this server lets a connection use, and why one is not — so a form
 * can offer only the providers that can work before anything is typed. Bitbucket Data Center is the
 * one that can be turned off: its server is named by the remote URL, and an administrator may refuse
 * servers named that way.
 *
 * @returns Every provider with its availability and, when unavailable or restricted, the reason.
 */
export async function getGitProviders(): Promise<GitProvidersDto> {
  return apiRequest('/api/git/providers');
}

/** Body accepted by {@link startGitOAuth}. */
export interface StartGitOAuthInput {
  /** The remote repository's URL to connect once the OAuth flow completes. */
  remoteUrl: string;
  /** The branch to check out initially. Omitted when not given, so the server falls back to its own default. */
  branch?: string;
}

/** What starting the guided OAuth connect flow hands back. */
export interface StartGitOAuthResult {
  /** The provider's authorize URL to send the browser to next (a full-page redirect, not a fetch). */
  authorizeUrl: string;
}

/**
 * Starts the guided OAuth authorization-code + PKCE connect flow for the given provider: the
 * server mints an encrypted `state` and returns the provider's authorize URL. The caller is
 * expected to navigate the browser there next (`window.location.href = result.authorizeUrl`) —
 * this function itself only performs the initiating request.
 */
export async function startGitOAuth(
  projectId: string,
  provider: GitProvider,
  input: StartGitOAuthInput,
): Promise<StartGitOAuthResult> {
  const body: { remoteUrl: string; branch?: string } = { remoteUrl: input.remoteUrl };
  if (input.branch) body.branch = input.branch;
  return apiRequest(`/api/projects/${projectId}/git/oauth/${provider}/start`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** What starting an initialize hands back: the operation to poll and the project it applies to. */
export interface InitializeRepositoryResult {
  /** Identifier of the newly queued initialize operation. */
  operationId: string;
  /** Identifier of the project the initialize applies to. */
  projectId: string;
}

/**
 * Starts turning the project's current files into the initial commit of a brand-new remote: an
 * expected-empty remote is committed to and pushed. Resolves as soon as the server has queued the
 * initialize (`202`) — the returned identifiers are for polling {@link getGitOperation}, not a sign
 * the init/commit/push itself has finished.
 */
export async function initializeRepository(
  projectId: string,
  input: RepositoryConnectionInput,
): Promise<InitializeRepositoryResult> {
  const body: RepositoryConnectionInput = {
    provider: input.provider,
    remoteUrl: input.remoteUrl,
    token: input.token,
  };
  if (input.branch) body.branch = input.branch;
  if (input.accountUsername) body.accountUsername = input.accountUsername;
  return apiRequest(`/api/projects/${projectId}/git/initialize`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Unlinks the project from its connected remote: deletes the stored credential and the repository
 * link, leaving the project's current files untouched. Synchronous — there is no operation to poll.
 */
export async function disconnectRepository(projectId: string): Promise<{ ok: true }> {
  return apiRequest(`/api/projects/${projectId}/git/disconnect`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** Request body for {@link listRemoteBranches}. */
export interface ListRemoteBranchesInput {
  /** The provider selected in the form, which decides the username git authenticates with. */
  provider: GitProvider;
  /** The remote repository's URL, as typed into the form. */
  remoteUrl: string;
  /**
   * The access token typed alongside it. Sent only in this request body — never in a URL — and never
   * stored, logged, or otherwise retained by this client.
   */
  token: string;
  /**
   * The account username for providers whose token authenticates as a named user (a Bitbucket Data
   * Center personal HTTP access token). Left out when not given; providers that take none ignore it.
   */
  accountUsername?: string;
}

/**
 * Lists a remote's branches and default branch with a token the user has typed but not yet
 * submitted, so a connect/import/initialize form can offer the real branches and report a bad token
 * early. Refusals carry the same typed codes as connect (`authentication_failed`,
 * `remote_access_denied`, `remote_repository_not_found`, `remote_host_not_allowed`, …).
 *
 * @param input - The provider, remote URL, token and optional account username to list it with.
 * @param signal - Aborts the lookup once the inputs it was made for have changed.
 * @returns The remote's default branch (null when it does not say) and its branches.
 */
export async function listRemoteBranches(input: ListRemoteBranchesInput, signal?: AbortSignal): Promise<RemoteBranchListDto> {
  return apiRequest('/api/git/remote-branches', {
    method: 'POST',
    body: JSON.stringify({
      provider: input.provider,
      remoteUrl: input.remoteUrl,
      token: input.token,
      ...(input.accountUsername ? { accountUsername: input.accountUsername } : {}),
    }),
    ...(signal ? { signal } : {}),
  });
}

/** Request body for {@link rotateGitCredential}. */
export interface RotateGitCredentialInput {
  /**
   * The new plaintext access token. Sent once in this request body; this client never stores, logs,
   * or otherwise retains it.
   */
  token: string;
  /**
   * The account username for providers whose token authenticates as a named user (a Bitbucket Data
   * Center personal HTTP access token). Left out when not given; providers that take none ignore it.
   */
  accountUsername?: string;
}

/** What a successful credential rotation hands back. */
export interface RotateGitCredentialResult {
  /** A display-safe hint derived from the new token (e.g. its last few characters), or null. */
  tokenHint: string | null;
}

/**
 * Rotates the access credential stored for the project's already-connected remote. Synchronous, and
 * requires an existing connection — refused with `404 repository_not_connected` otherwise. The
 * server checks the new token against the remote first and refuses one that does not work
 * (`authentication_failed`, `remote_access_denied`, `repository_unreachable`, …), leaving the
 * current credential in place.
 */
export async function rotateGitCredential(
  projectId: string,
  input: RotateGitCredentialInput,
): Promise<RotateGitCredentialResult> {
  return apiRequest(`/api/projects/${projectId}/git/credential`, {
    method: 'PUT',
    body: JSON.stringify({
      token: input.token,
      ...(input.accountUsername ? { accountUsername: input.accountUsername } : {}),
    }),
  });
}

/** The body the git-ignore-patterns endpoints answer with. */
interface GitIgnorePatternsResponse {
  data: {
    /** The saved pattern lines, newline-separated, or null when none are saved. */
    gitIgnorePatterns: string | null;
  };
}

/**
 * Reads the ignore patterns the project's owner added to the project's `.gitignore`. Owner-only.
 *
 * @param projectId - The project whose patterns to read.
 * @returns The saved lines, newline-separated, or null when there are none.
 * @throws {ApiError} When the server refuses the read (403 for anyone but the owner, 404 for no project).
 */
export async function getGitIgnorePatterns(projectId: string): Promise<string | null> {
  const response = await apiRequest<GitIgnorePatternsResponse>(`/api/projects/${projectId}/git-ignore-patterns`);
  return response.data.gitIgnorePatterns;
}

/**
 * Replaces the project's added ignore patterns. The git worker writes them into the project's
 * `.gitignore` the next time it reads the project's status. Owner-only.
 *
 * @param projectId - The project whose patterns to replace.
 * @param patterns - One pattern per line, or null to remove them all.
 * @returns The lines as the server stored them (trimmed; null when nothing is left).
 * @throws {ApiError} When the server refuses the write (400 when the text is too long).
 */
export async function saveGitIgnorePatterns(projectId: string, patterns: string | null): Promise<string | null> {
  const response = await apiRequest<GitIgnorePatternsResponse>(`/api/projects/${projectId}/git-ignore-patterns`, {
    method: 'PUT',
    body: JSON.stringify({ gitIgnorePatterns: patterns }),
  });
  return response.data.gitIgnorePatterns;
}

/** Options selecting which page of {@link getHistory} to read and how to narrow it. */
export interface GetHistoryOptions {
  /** Project-relative path to scope the history to a single file's commits. Omitted for whole-repository history. */
  path?: string;
  /** Page size. Omitted to use the server's default; the server caps it. */
  limit?: number;
  /** The previous page's `nextCursor`, to read the page after it. Omitted for the first page. */
  cursor?: string;
  /** Keeps only commits whose message contains this text (case-insensitive). */
  message?: string;
  /** Keeps only commits whose author name or email contains this text (case-insensitive). */
  author?: string;
}

/**
 * Reads one page of the connected repository's commit history, most recent first — optionally
 * scoped to one file's commits and narrowed by message/author text. Follow `nextCursor` (sending the
 * same path and filters) for the next page; it is null on the last. Query parameters are sent only
 * when given.
 */
export async function getHistory(projectId: string, options?: GetHistoryOptions): Promise<GitHistoryPageDto> {
  const path = options?.path === undefined ? undefined : toRepositoryRelativePath(options.path);
  const query = toQueryString({
    path,
    limit: options?.limit,
    cursor: options?.cursor,
    message: options?.message,
    author: options?.author,
  });
  return apiRequest(`/api/projects/${projectId}/git/history${query}`);
}

/** Which change {@link listChangedFiles} lists. */
export interface ListChangedFilesOptions {
  /** The commit whose changes to list. Omitted for the uncommitted working tree. */
  commit?: string;
}

/**
 * Lists the files one commit changed (against its first parent), or, with no commit, the files the
 * uncommitted working tree changed. Only paths and change kinds — each file's texts come from
 * {@link getFileDiff} when it is opened.
 */
export async function listChangedFiles(projectId: string, options?: ListChangedFilesOptions): Promise<ChangedFilesDto> {
  return apiRequest(`/api/projects/${projectId}/git/changes${toQueryString({ commit: options?.commit })}`);
}

/** Which file {@link getFileDiff} reads, and across which change. */
export interface GetFileDiffOptions {
  /** The file after the change (tree or repository-relative form). */
  path: string;
  /** The file before the change, for a rename or copy. */
  oldPath?: string;
  /** The commit whose change to read. Omitted for the uncommitted working tree. */
  commit?: string;
}

/**
 * Reads both full texts of one changed file, for a two-document diff viewer. Paths are sent
 * repository-relative, so the editor's own tree path can be passed as-is.
 */
export async function getFileDiff(projectId: string, options: GetFileDiffOptions): Promise<FileDiffDto> {
  const query = toQueryString({
    path: toRepositoryRelativePath(options.path),
    oldPath: options.oldPath === undefined ? undefined : toRepositoryRelativePath(options.oldPath),
    commit: options.commit,
  });
  return apiRequest(`/api/projects/${projectId}/git/file-diff${query}`);
}

/** Options narrowing {@link getBlame} to a specific ref. */
export interface GetBlameOptions {
  /** The commit/branch to blame at. Omitted to blame the checked-out working tree. */
  ref?: string;
}

/**
 * Reads one file's per-line authorship ("blame"). Rendering the returned lines as a gutter is
 * left entirely to the caller — this client only fetches the data. `path` is always sent, made
 * repository-relative first so the editor's own tree path (`/guide.adoc`) can be passed as-is;
 * `ref` is sent only when given.
 */
export async function getBlame(projectId: string, path: string, options?: GetBlameOptions): Promise<BlameDto> {
  const query = toQueryString({ path: toRepositoryRelativePath(path), ref: options?.ref });
  return apiRequest(`/api/projects/${projectId}/git/blame${query}`);
}

/** The single-file restore a preview or discard is about, instead of the whole working tree. */
export interface RestoreTarget {
  /** The file to restore. */
  path: string;
  /** The commit its content comes from. */
  commit: string;
}

/**
 * Lists everything a discard would throw away right now, with the fingerprint {@link discardChanges}
 * must send back. The server lands recent edits first, so the list is complete — or refuses with
 * `409 changes_not_settled` while changes are still being written. With `restore`, lists only the
 * uncommitted changes that restoring that one file would overwrite.
 *
 * @param projectId - The project to read.
 * @param restore - The single-file restore being considered, if any.
 * @returns The changes at stake and their fingerprint.
 */
export async function previewDiscard(projectId: string, restore?: RestoreTarget): Promise<DiscardPreviewDto> {
  const query = toQueryString({ path: restore?.path, commit: restore?.commit });
  return apiRequest(`/api/projects/${projectId}/git/discard-preview${query}`);
}

/** What {@link discardChanges} throws away: the reviewed changes, or one file's in favour of a commit's version. */
export type DiscardChangesInput = {
  /** The fingerprint of the preview the user reviewed; a mismatch discards nothing. */
  fingerprint: string;
} & ({ paths: string[] } | RestoreTarget);

/**
 * Discards uncommitted changes to a set of paths, or restores one file from a commit. Refused with
 * `409 changes_outdated`, discarding nothing, when the project no longer matches the fingerprint.
 *
 * @param projectId - The project to change.
 * @param input - What was reviewed, and its fingerprint.
 * @returns An acknowledgement once the changes are gone.
 */
export async function discardChanges(projectId: string, input: DiscardChangesInput): Promise<{ ok: true }> {
  return apiRequest(`/api/projects/${projectId}/git/discard`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * Amends the most recent commit, replacing its message when one is given. Refused with `409
 * commit_already_pushed` once that commit has already been pushed to the remote.
 */
export async function amendCommit(projectId: string, input?: { message?: string }): Promise<{ commit: CommitDto }> {
  const body: { message?: string } = {};
  if (input?.message !== undefined) body.message = input.message;
  return apiRequest(`/api/projects/${projectId}/git/amend`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Options narrowing {@link getPullPreview}/{@link getPushPreview} to a specific branch. */
export interface GetGitPreviewOptions {
  /** The branch to preview against. Omitted to use the server's default (the checked-out branch). */
  branch?: string;
}

/**
 * Reads a dry-run preview of what pulling the connected repository's remote would bring in, without
 * applying anything: the incoming commits, every path they touch, and whether any of that would
 * affect a file currently open in a live editing session. Performs a live network fetch server-side,
 * so this is gated the same as starting a real pull.
 */
export async function getPullPreview(projectId: string, options?: GetGitPreviewOptions): Promise<PullPreviewDto> {
  const query = toQueryString({ branch: options?.branch });
  return apiRequest(`/api/projects/${projectId}/git/preview/pull${query}`);
}

/**
 * Reads a dry-run preview of what pushing the current branch would send to the remote, without
 * applying anything: the outgoing commits and every path they touch. Purely local (no network
 * fetch), unlike {@link getPullPreview}.
 */
export async function getPushPreview(projectId: string, options?: GetGitPreviewOptions): Promise<PushPreviewDto> {
  const query = toQueryString({ branch: options?.branch });
  return apiRequest(`/api/projects/${projectId}/git/preview/push${query}`);
}
