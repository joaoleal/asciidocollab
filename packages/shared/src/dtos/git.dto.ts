/**
 * @file Wire DTOs for git repository synchronization. These are the shapes every
 * git use case and route speaks: `GitCommandRunner` and the git use cases return
 * them inside `Result<T, E>`, and the API surfaces them to the client. Git-library
 * types (e.g. `simple-git`) MUST stay inside the infrastructure adapter and never
 * cross this boundary.
 */

/**
 * Git hosting provider a project's repository connects to. `bitbucket` is Bitbucket Cloud
 * (bitbucket.org) — its original name, kept so existing connections keep their meaning — and
 * `bitbucket-datacenter` is a self-hosted Bitbucket Data Center instance.
 */
export type GitProvider = 'github' | 'gitlab' | 'bitbucket' | 'bitbucket-datacenter';

/** The providers a repository connection may use. */
export const GIT_PROVIDERS: readonly GitProvider[] = ['github', 'gitlab', 'bitbucket', 'bitbucket-datacenter'];

/**
 * Why a provider is limited or unavailable on this server, set by its administrator:
 * `datacenter_servers_disabled` — users may not name their own Bitbucket Data Center server and no
 * Data Center host is approved, so the provider cannot be used at all;
 * `datacenter_approved_servers_only` — users may not name their own server, but some approved host
 * may be one, so the provider works for those servers only.
 */
export type GitProviderAvailabilityReason = 'datacenter_servers_disabled' | 'datacenter_approved_servers_only';

/** One provider as `GET /api/git/providers` offers it. */
export interface GitProviderAvailabilityDto {
  /** The provider. */
  provider: GitProvider;
  /** Whether a connection to it can work on this server at all. */
  available: boolean;
  /** Why it is limited or unavailable, or null when it is offered without restriction. */
  reason: GitProviderAvailabilityReason | null;
}

/** `GET /api/git/providers` — every provider, in {@link GIT_PROVIDERS} order. */
export interface GitProvidersDto {
  /** One entry per provider. */
  providers: GitProviderAvailabilityDto[];
}

/**
 * Providers whose connection may carry the ACCOUNT username alongside the token. Mirrors the
 * domain's `GitProvider.acceptsAccountUsername`: a Bitbucket Data Center personal HTTP access token
 * must be presented with its owner's username (a project/repository token takes none).
 */
export const GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME: readonly GitProvider[] = ['bitbucket-datacenter'];

/** Longest account username a credential may carry — generous for any provider's username or slug. */
export const GIT_ACCOUNT_USERNAME_MAX_LENGTH = 255;

/**
 * Whether a remote URL names a user or a password in its authority (`https://user:token@host/...`), as
 * some clone buttons copy it. Mirrors the domain's `gitRemoteUrlCarriesCredentials`, which refuses such
 * a URL on the server; the browser uses this copy to say so before anything is sent.
 *
 * @param remoteUrl - The remote URL as typed.
 * @returns True when the URL carries a user name or password.
 */
export function remoteUrlCarriesCredentials(remoteUrl: string): boolean {
  return /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i.test(remoteUrl);
}

/** Narrows an arbitrary string to a {@link GitProvider}. */
export function isGitProvider(value: string): value is GitProvider {
  const providers: readonly string[] = GIT_PROVIDERS;
  return providers.includes(value);
}

/**
 * How a connected repository's current branch compares to its remote. `NEEDS_REAUTH` means the
 * stored credential was rejected by the remote: the repository stays connected but cannot sync
 * until its credential is rotated.
 */
export type GitSyncStatus =
  | 'UP_TO_DATE'
  | 'AHEAD'
  | 'BEHIND'
  | 'DIVERGED'
  | 'CONFLICTED'
  | 'DISCONNECTED'
  | 'NEEDS_REAUTH';

/** The sync states a connected repository may be in. */
export const GIT_SYNC_STATUSES: readonly GitSyncStatus[] = [
  'UP_TO_DATE',
  'AHEAD',
  'BEHIND',
  'DIVERGED',
  'CONFLICTED',
  'DISCONNECTED',
  'NEEDS_REAUTH',
];

/** Narrows an arbitrary string to a {@link GitSyncStatus}. */
export function isGitSyncStatus(value: string): value is GitSyncStatus {
  const statuses: readonly string[] = GIT_SYNC_STATUSES;
  return statuses.includes(value);
}

/**
 * A project's connected git repository. Never carries the credential itself —
 * only `connectedByUserId` and the branch/sync projection a client may render
 * (Security Constitution: the client-facing shape exposes only a token hint,
 * never a credential reference).
 */
export interface GitRepositoryDto {
  /** Unique identifier of the repository link. */
  id: string;
  /** ID of the project this repository is connected to. */
  projectId: string;
  /** The git hosting provider. */
  provider: GitProvider;
  /** The full remote URL of the git repository. */
  remoteUrl: string;
  /** The currently checked-out branch. */
  currentBranch: string;
  /** The remote's default branch, or null if not yet determined. */
  defaultBranch: string | null;
  /** How the current branch compares to its remote counterpart. */
  syncStatus: GitSyncStatus;
  /** ISO 8601 timestamp of the last successful sync, or null if never synced. */
  lastSyncAt: string | null;
  /** ID of the user who connected this repository, or null if unknown. */
  connectedByUserId: string | null;
  /** ISO 8601 timestamp of when the repository link was created. */
  createdAt: string;
}

/** A branch in the connected repository. */
export interface BranchDto {
  /** The branch name. */
  name: string;
  /** Whether this is the currently checked-out branch. */
  isCurrent: boolean;
  /** Whether only the remote has it so far; switching to it creates the project's own copy. */
  isRemoteOnly: boolean;
}

/**
 * What `POST /api/git/remote-branches` answers: the branches a remote advertises to the caller's
 * token, before anything is connected or imported.
 */
export interface RemoteBranchListDto {
  /** The branch the remote's `HEAD` points at, or null when the remote does not say (an empty remote may not). */
  defaultBranch: string | null;
  /** Every branch on the remote, short names, sorted. Empty for a remote with no commits. */
  branches: string[];
}

/**
 * The branches a project can switch to: its local ones, flagged whether each is the one currently
 * checked out, and after them those only the remote has.
 */
export interface BranchListDto {
  /** The currently checked-out branch. */
  current: string;
  /** Every branch, the local ones first. */
  branches: BranchDto[];
}

/**
 * A condition a branch switch must have acknowledged before it is queued. Each doubles as the
 * `409` error code the checkout route answers with while that condition is unacknowledged:
 * `uncommitted_changes` is acknowledged with `stashLocal: true`, `open_files_need_confirm` with
 * `confirmAffectsOpenFiles: true`.
 */
export type BranchSwitchConfirmCode = 'uncommitted_changes' | 'open_files_need_confirm';

/** Every {@link BranchSwitchConfirmCode}, in the order the checkout route evaluates them. */
export const BRANCH_SWITCH_CONFIRM_CODES: readonly BranchSwitchConfirmCode[] = [
  'uncommitted_changes',
  'open_files_need_confirm',
];

/** Narrows an arbitrary value to a {@link BranchSwitchConfirmCode}. */
export function isBranchSwitchConfirmCode(value: unknown): value is BranchSwitchConfirmCode {
  const codes: readonly unknown[] = BRANCH_SWITCH_CONFIRM_CODES;
  return codes.includes(value);
}

/**
 * The `error.details` a checkout route's confirmation-needed `409` carries: EVERY condition still
 * unacknowledged, not only the one named by `error.code`. A caller acknowledging all of them in
 * one retry is never refused for a second condition it was not told about.
 */
export interface BranchSwitchConfirmDetails {
  /** Every unacknowledged condition, in {@link BRANCH_SWITCH_CONFIRM_CODES} order. */
  requiredConfirmations: BranchSwitchConfirmCode[];
}

/**
 * Reads every condition a refused branch switch asks the caller to acknowledge, from the error
 * envelope's `code` and (untrusted) `details`. A refusal whose own code is not a confirmation
 * request yields nothing; otherwise the result always includes that code, adds whichever valid
 * codes `details.requiredConfirmations` lists, and is deduplicated in canonical order.
 *
 * @param code - The refusal's `error.code`.
 * @param details - The refusal's `error.details`, as received off the wire.
 * @returns The conditions to acknowledge; empty when the refusal is not a confirmation request.
 */
export function readBranchSwitchConfirmCodes(
  code: string,
  details: Readonly<Record<string, unknown>> | undefined,
): BranchSwitchConfirmCode[] {
  if (!isBranchSwitchConfirmCode(code)) return [];
  const listed = details?.requiredConfirmations;
  const required = new Set<BranchSwitchConfirmCode>([code]);
  if (Array.isArray(listed)) {
    for (const entry of listed) {
      if (isBranchSwitchConfirmCode(entry)) required.add(entry);
    }
  }
  return BRANCH_SWITCH_CONFIRM_CODES.filter((candidate) => required.has(candidate));
}

/** A single commit in the repository's history. */
export interface CommitDto {
  /** The commit hash. */
  hash: string;
  /** The commit message. */
  message: string;
  /** ID of the authoring user, when the commit's author maps to one; absent for unmapped authors such as imported history. */
  authorUserId?: string;
  /**
   * The author name git recorded (empty when it carries none). Shown for an author who maps to no
   * member, such as a teammate pushing from their own machine or imported history.
   */
  authorName: string;
  /** ISO 8601 timestamp of when the commit was authored. */
  authoredAt: string;
}

/**
 * One page of the repository's (or a single file's) commit history, as `GET
 * /projects/:projectId/git/history` returns it.
 */
export interface GitHistoryPageDto {
  /** The page's commits, most recent first. */
  commits: CommitDto[];
  /**
   * The opaque token to send back as `cursor` for the next page, or null when this page is the
   * last. Clients must not interpret it.
   */
  nextCursor: string | null;
}

/**
 * The kind of change a working-tree modification represents. `renamed` is the
 * canonical label for a move as well as a rename — there is no separate `moved` value.
 */
export type PendingChangeType = 'added' | 'modified' | 'removed' | 'renamed' | 'copied';

/** The change types a pending change may take. */
export const PENDING_CHANGE_TYPES: readonly PendingChangeType[] = [
  'added',
  'modified',
  'removed',
  'renamed',
  'copied',
];

/** Narrows an arbitrary string to a {@link PendingChangeType}. */
export function isPendingChangeType(value: string): value is PendingChangeType {
  const types: readonly string[] = PENDING_CHANGE_TYPES;
  return types.includes(value);
}

/**
 * A single working-tree change, awaiting commit. Which of the four buckets on
 * {@link GitStatusDto} (`staged`/`unstaged`/`untracked`/`conflicted`) a change appears in already
 * encodes its state, so an element carries only what the bucket does not: the path and the kind
 * of change.
 */
export interface PendingChangeDto {
  /** Project-relative path of the changed file. */
  path: string;
  /** For a `renamed` or `copied` change, the path it was renamed or copied from; absent otherwise. */
  previousPath?: string;
  /** The kind of change. */
  changeType: PendingChangeType;
}

/**
 * The paths git ignores in a project's working tree — never committed, listed for information only.
 * A directory ignored as a whole appears once, with a trailing `/`.
 */
export interface IgnoredPathsDto {
  /** Project-relative ignored paths; a whole ignored directory ends in `/`. */
  paths: string[];
  /** True when the listing was capped, so `paths` is not every ignored path. */
  truncated: boolean;
  /** How many ignored entries there are in all — `paths.length` unless the listing was capped. */
  totalCount: number;
}

/**
 * A project's connected repository's working-tree status: the current branch, how it compares to
 * its remote, and every pending change bucketed by where it stands.
 */
export interface GitStatusDto {
  /** The currently checked-out branch. */
  branch: string;
  /** How the current branch compares to its remote counterpart. */
  syncStatus: GitSyncStatus;
  /**
   * The connected hosting provider — tells a client which credential fields apply (for example,
   * whether rotating the token may name an account username). Absent when the server reported a
   * provider this contract does not know.
   */
  provider?: GitProvider;
  /**
   * The Bitbucket Data Center server base URL the connection named, shown read-only when rotating
   * its token. Present only for a provider that names its server and when a credential is stored.
   */
  serverUrl?: string;
  /**
   * Commits the current branch is ahead of its remote counterpart by. A fixed `0` today — the
   * underlying sync computation is qualitative only (see `syncStatus`); a dedicated numeric
   * ahead/behind count is a later capability.
   */
  ahead: number;
  /** Commits the current branch is behind its remote counterpart by. See `ahead`. */
  behind: number;
  /** ISO 8601 timestamp of the last successful sync, or null if never synced. */
  lastSyncAt: string | null;
  /** Changes staged for the next commit. */
  staged: PendingChangeDto[];
  /** Changes to tracked files not yet staged. */
  unstaged: PendingChangeDto[];
  /** Changes to files not yet tracked by git. */
  untracked: PendingChangeDto[];
  /** Changes with unresolved merge conflicts. */
  conflicted: PendingChangeDto[];
  /** The ignored paths — present only when the read asked for them (`?includeIgnored=true`). */
  ignored?: IgnoredPathsDto;
}

/**
 * Why a connected repository is not (or not yet) receiving live updates by provider webhook.
 * `pending` means registration has not happened or not finished; the rest name a refusal.
 */
export type GitLiveUpdatesReason =
  | 'pending'
  | 'webhooks_disabled'
  | 'insufficient_permission'
  | 'provider_rejected'
  | 'provider_unreachable'
  | 'host_not_allowed'
  | 'unsupported_remote'
  | 'credential_missing'
  | 'hook_missing'
  | 'too_many_hooks';

/**
 * Whether a project is connected to a remote repository, and to which. A project that is not
 * connected is a normal answer (`connected: false`), so a client can ask before reading the
 * repository's status, branches or file statuses, which refuse such a project.
 */
export type GitConnectionDto =
  | { readonly connected: false }
  | {
      readonly connected: true;
      /** The hosting provider the connection was made for. */
      readonly provider: GitProvider;
      /** The remote URL, without any user name or password it might carry. */
      readonly remoteUrl: string;
      /** The branch the project is on. */
      readonly currentBranch: string;
      /** The remote's default branch, or null if not yet known. */
      readonly defaultBranch: string | null;
      /** When the connection was made (ISO 8601). */
      readonly connectedAt: string;
    };

/**
 * Whether a registered webhook's deliveries are known to reach the server: none has yet
 * (`awaiting_first`), they do (`arriving`), or a fetch found a remote change no delivery announced
 * (`missed`), so changes in practice arrive by the periodic safety-net fetch.
 */
export type GitLiveUpdatesDelivery = 'awaiting_first' | 'arriving' | 'missed';

/**
 * How remote changes reach a connected project: pushed to it by a provider webhook (`webhook`, with
 * an infrequent safety-net fetch behind it) or discovered by periodic background fetches (`polling`).
 */
export interface GitLiveUpdatesDto {
  /** The mechanism in effect. */
  readonly mode: 'webhook' | 'polling';
  /** Why polling is in effect; null while `mode` is `webhook`. */
  readonly reason: GitLiveUpdatesReason | null;
  /** Whether the webhook's deliveries are known to arrive; null unless `mode` is `webhook`. */
  readonly delivery: GitLiveUpdatesDelivery | null;
  /**
   * The provider's own explanation of why it refused the last registration, stripped of control
   * characters and credentials by the server; null when it gave none.
   */
  readonly failureDetail: string | null;
  /** When a verified delivery last arrived (ISO 8601), or null if none has. */
  readonly lastDeliveryAt: string | null;
  /** The connected repository's provider, so a client can phrase permission advice for it. */
  readonly provider: GitProvider;
}

/** How far the current branch is ahead of / behind its remote counterpart, as of the last fetch. */
export interface BehindAheadDto {
  /** Commits the remote has that the local branch does not. Always 0 while `published` is false. */
  readonly behind: number;
  /**
   * Commits the local branch has that the remote does not. While `published` is false: the commits
   * no remote branch contains — what a first push would publish.
   */
  readonly ahead: number;
  /**
   * False when the remote has no counterpart of the current branch — created here (e.g. "New
   * branch…") and never pushed, or deleted on the remote since; a push would publish it. The API
   * always sends it; it is optional only so existing producers of this shape need not, and an
   * absent value means published.
   */
  readonly published?: boolean;
  /**
   * The repository's stored sync status, as of the last remote fetch. Carried on this frequently
   * polled read so an open tab learns that a background fetch changed it (for example to "Reconnect
   * needed") without polling the heavier status read as well. Absent from older APIs.
   */
  readonly syncStatus?: GitSyncStatus;
  /**
   * When the remote was last fetched (ISO-8601), or null if never. Changes with every successful
   * fetch, so a client can tell a fetch has landed even when the counts did not move. Absent from
   * older APIs.
   */
  readonly lastSyncAt?: string | null;
}

/**
 * A rendered diff for `GET /git/diff`. Rendering (unified-to-side-by-side, syntax highlighting,
 * etc.) is a client concern — the server supplies only the raw unified-diff text.
 */
export interface DiffDto {
  /** The raw unified-diff text. Empty when there is nothing to diff. */
  readonly unified: string;
}

/**
 * One file a commit (or the uncommitted working tree) changed, for `GET /git/changes`. Only the
 * list: the file's two texts are fetched one file at a time from `GET /git/file-diff`, so a commit
 * touching thousands of files never ships thousands of documents up front.
 */
export interface ChangedFileDto {
  /** Repository-relative path of the file after the change. */
  readonly path: string;
  /** Repository-relative path before the change; present only for a renamed or copied file. */
  readonly oldPath?: string;
  /** The kind of change. */
  readonly status: PendingChangeType;
}

/** Every file a commit (or the uncommitted working tree) changed, for `GET /git/changes`. */
export interface ChangedFilesDto {
  /** The changed files, in repository path order. */
  readonly files: ChangedFileDto[];
}

/**
 * Both full texts of one changed file, for `GET /git/file-diff` — what a real diff viewer needs to
 * align, highlight, and collapse the two sides itself, which a unified patch (changed hunks only)
 * cannot give it. A side that does not exist (an added file's old side, a removed file's new
 * side) is an empty string. When `isBinary` or `tooLarge` is set, both texts are empty and the
 * client shows a placeholder instead of a diff.
 */
export interface FileDiffDto {
  /** Repository-relative path of the file after the change. */
  readonly path: string;
  /** Repository-relative path before the change; present only for a renamed or copied file. */
  readonly oldPath?: string;
  /** The kind of change. */
  readonly status: PendingChangeType;
  /** The file's text before the change. */
  readonly oldContent: string;
  /** The file's text after the change. */
  readonly newContent: string;
  /** True when either side is not text, so no line diff can be shown. */
  readonly isBinary: boolean;
  /** True when either side exceeds the server's per-file size cap, so its text was not sent. */
  readonly tooLarge: boolean;
}

/** One uncommitted change that discarding would throw away. */
export interface DiscardableChangeDto extends PendingChangeDto {
  /** True for a file git has never recorded: discarding it deletes the only copy. */
  readonly untracked: boolean;
}

/**
 * Everything a discard (or the restore of one file from an earlier commit) would throw away, for
 * `GET /git/discard-preview`. The list is complete — recent edits are landed first, or the request is
 * refused — and `fingerprint` identifies it: `POST /git/discard` must send it back, and discards
 * nothing when the project no longer matches.
 */
export interface DiscardPreviewDto {
  /** Every change at stake, in path order. */
  readonly changes: DiscardableChangeDto[];
  /** Identifies exactly this list, down to each file's content. */
  readonly fingerprint: string;
}

/**
 * One line of a blamed file's per-line authorship, for `GET /git/blame`. `authorUserId` is
 * absent for a git author email that maps to no platform user (for example, imported history
 * authored outside the platform); `authorName` is always present, so such a line can still say
 * who wrote it. The author's email is deliberately not carried — like {@link CommitDto}, the wire
 * exposes a platform user id or a git display name, never a raw address.
 */
export interface BlameLineDto {
  /** 1-based line number in the blamed file. */
  readonly lineNumber: number;
  /** The full hash of the commit that last modified this line. */
  readonly hash: string;
  /** The subject/summary line of the commit that last modified this line (may be empty). */
  readonly message: string;
  /** The author name git recorded on the line's commit (empty when the commit carries none). */
  readonly authorName: string;
  /** ID of the authoring user, when the line's commit author maps to one; absent for unmapped authors. */
  readonly authorUserId?: string;
  /** ISO 8601 timestamp of when the line's commit was authored. */
  readonly authoredAt: string;
  /** The line's text content. */
  readonly content: string;
}

/** A single file's per-line authorship ("blame"), for `GET /git/blame`. */
export interface BlameDto {
  /** Every line's authorship, in file order. */
  readonly lines: BlameLineDto[];
}

/**
 * Per-file git status used to decorate the project's file tree. A folder carries one only when git
 * ignores it as a whole; its other marks are rolled up from its files.
 */
export type FileGitStatus =
  | 'unchanged'
  | 'modified'
  | 'added'
  | 'renamed'
  | 'untracked'
  | 'removed'
  | 'conflicted'
  | 'ignored';

/** The statuses a file may take in the tree-status projection. */
export const FILE_GIT_STATUSES: readonly FileGitStatus[] = [
  'unchanged',
  'modified',
  'added',
  'renamed',
  'untracked',
  'removed',
  'conflicted',
  'ignored',
];

/** Narrows an arbitrary string to a {@link FileGitStatus}. */
export function isFileGitStatus(value: string): value is FileGitStatus {
  const statuses: readonly string[] = FILE_GIT_STATUSES;
  return statuses.includes(value);
}

/** How a conflicted file's competing changes were, or may be, resolved. */
export type ConflictResolution = 'ours' | 'theirs' | 'merged';

/** The resolutions a conflicted file may be given. */
export const CONFLICT_RESOLUTIONS: readonly ConflictResolution[] = ['ours', 'theirs', 'merged'];

/** Narrows an arbitrary string to a {@link ConflictResolution}. */
export function isConflictResolution(value: string): value is ConflictResolution {
  const resolutions: readonly string[] = CONFLICT_RESOLUTIONS;
  return resolutions.includes(value);
}

/**
 * One conflicting file in the `GET /git/conflicts` list — no content, just enough to drive the
 * conflict list panel (path, whether it's binary, and whether it's already resolved).
 */
export interface ConflictSummaryDto {
  /** Project-relative path of the conflicting file. */
  path: string;
  /** Whether the file is binary (no textual three-way diff is possible). */
  isBinary: boolean;
  /** Whether this file's conflict has already been resolved. */
  resolved: boolean;
}

/**
 * The answer of `GET /git/conflicts`: a pull or branch switch paused on conflicts, with its files, or
 * nothing paused. Having no conflicts is the normal state of a repository, so it is a `200` with
 * `inProgress: false`, not a `404` a browser would log as an error.
 */
export type ConflictListDto = ConflictsInProgressDto | NoConflictsInProgressDto;

/** A project with no operation paused on conflicts. */
export interface NoConflictsInProgressDto {
  /** Nothing is paused. */
  inProgress: false;
  /** Always empty, so a reader can take the files of either answer alike. */
  files: [];
}

/** A project's currently conflicting files, for the conflict list panel. */
export interface ConflictsInProgressDto {
  /** An operation is paused on these conflicts. */
  inProgress: true;
  /** The awaiting operation these conflicts belong to. */
  operationId: string;
  /** Which operation paused (`PULL` or `BRANCH_SWITCH`), so its labels are right from the first render. */
  operationKind: GitOperationKind;
  /** The branch a paused switch is going to (the project stays on its own meanwhile); null for a pull. */
  targetBranch: string | null;
  /** Every conflicting file, in the order they were recorded. */
  files: ConflictSummaryDto[];
}

/**
 * One conflicting file's three-way content, for the `GET /git/conflicts/stages` merge view. A
 * binary conflict carries no text — `base`/`ours`/`theirs` are empty and `isBinary` is `true`, so
 * the client offers only whole-file ours/theirs actions, never the inline text editor. A null
 * `ours`/`theirs` means that side DELETED the file (a modify/delete conflict) — distinct from a
 * binary conflict's empty-string sides — so the client again offers only whole-file actions.
 */
export interface ConflictStagesDto {
  /** The merge-base content, or null when the file had no merge base (an add/add conflict). */
  base: string | null;
  /** This branch's ("ours") content; null when "ours" deleted the file (a modify/delete conflict). Empty for a binary conflict. */
  ours: string | null;
  /** The incoming branch's ("theirs") content; null when "theirs" deleted the file (a modify/delete conflict). Empty for a binary conflict. */
  theirs: string | null;
  /** Whether the file is binary (no textual three-way view). */
  isBinary: boolean;
  /** Identifies exactly these sides; sent back with a merge made from them, so a stale one is refused. */
  version: string;
}

/** The kind of whole-project git action a `GitOperation` performs. */
export type GitOperationKind =
  | 'IMPORT'
  | 'INITIALIZE'
  | 'CONNECT'
  | 'DISCONNECT'
  | 'COMMIT'
  | 'PUSH'
  | 'PULL'
  | 'FETCH'
  | 'BRANCH_CREATE'
  | 'BRANCH_SWITCH'
  | 'RESOLVE'
  | 'DISCARD'
  | 'AMEND'
  | 'UNDO_PULL';

/** The kinds a whole-project git operation may take. */
export const GIT_OPERATION_KINDS: readonly GitOperationKind[] = [
  'IMPORT',
  'INITIALIZE',
  'CONNECT',
  'DISCONNECT',
  'COMMIT',
  'PUSH',
  'PULL',
  'FETCH',
  'BRANCH_CREATE',
  'BRANCH_SWITCH',
  'RESOLVE',
  'DISCARD',
  'AMEND',
  'UNDO_PULL',
];

/** Narrows an arbitrary string to a {@link GitOperationKind}. */
export function isGitOperationKind(value: string): value is GitOperationKind {
  const kinds: readonly string[] = GIT_OPERATION_KINDS;
  return kinds.includes(value);
}

/** The lifecycle state of a `GitOperation` — see the domain entity for the full state machine. */
export type GitOperationState = 'QUEUED' | 'RUNNING' | 'AWAITING_CONFLICT' | 'SUCCEEDED' | 'FAILED' | 'ABORTED';

/** The states a whole-project git operation may be in. */
export const GIT_OPERATION_STATES: readonly GitOperationState[] = [
  'QUEUED',
  'RUNNING',
  'AWAITING_CONFLICT',
  'SUCCEEDED',
  'FAILED',
  'ABORTED',
];

/** Narrows an arbitrary string to a {@link GitOperationState}. */
export function isGitOperationState(value: string): value is GitOperationState {
  const states: readonly string[] = GIT_OPERATION_STATES;
  return states.includes(value);
}

/** One drifted change in a {@link GitDriftSummaryDto}. */
export interface GitDriftAnomalyDto {
  /** Workspace-relative POSIX path (no leading slash); the destination for a rename. */
  path: string;
  /** The reconciler drift kind. */
  kind: string;
  /** Whether the pulled content survived (`false` only for a dropped change). */
  applied: boolean;
}

/**
 * A compact record of the reconcile drift a SUCCEEDED pull hit, surfaced to the user who triggered
 * it (who has no server-log or audit access). Present only on such an operation; null otherwise.
 */
export interface GitDriftSummaryDto {
  /** How many changes hit drift. */
  total: number;
  /** How many were dropped (content discarded) — the ones the user must act on. */
  droppedCount: number;
  /** The affected paths and how each was handled. */
  anomalies: GitDriftAnomalyDto[];
}

/**
 * The polled progress/status of a whole-project `GitOperation` — what a client repeatedly reads
 * back after a `202` to learn how a long-running action (import/pull/push/…) is progressing.
 * Carries no credential or other sensitive material; only the fields a progress UI needs.
 */
export interface GitOperationStatusDto {
  /** Unique identifier of the operation. */
  id: string;
  /** The kind of git action this operation performs. */
  kind: GitOperationKind;
  /** The operation's current lifecycle state. */
  state: GitOperationState;
  /** Progress percentage, 0 to 100. */
  progress: number;
  /** Typed, safe error code recorded on failure, or null while not failed. */
  errorCode: string | null;
  /**
   * For a SUCCEEDED pull whose reconcile hit drift, the summary of what was auto-repaired or dropped;
   * null on every other operation. Lets the client warn the user that a pulled change needs attention.
   */
  driftSummary: GitDriftSummaryDto | null;
}

/**
 * A project's current whole-project git operation, for a project member polling to learn whether
 * ANY member's (or the system's) git activity is in progress — the read-only "git activity" signal
 * derived from the same `GitOperation` row the progress-polling status read uses.
 */
export interface ActiveGitOperationDto {
  /** The project's current active operation (`QUEUED`, `RUNNING`, or `AWAITING_CONFLICT`), or null when none is active. */
  operation: GitOperationStatusDto | null;
}

/**
 * A dry-run preview of what pulling the project's current branch would bring in, without applying
 * anything: the incoming commits and the paths they touch, plus whether any document anywhere in
 * the project currently has an active live editing session. `affectsOpenFiles` is informational
 * only here — this route never blocks on it, unlike the real pull's own `409` gate.
 */
export interface PullPreviewDto {
  /** Commits that would land locally, newest first, if the pull actually ran. */
  readonly incomingCommits: CommitDto[];
  /** Every path those commits touch. */
  readonly changedPaths: string[];
  /** Whether any document in the project currently has an active live editing session. */
  readonly affectsOpenFiles: boolean;
}

/**
 * A dry-run preview of what pushing the project's current branch would send out, without applying
 * anything: the outgoing commits and the paths they touch.
 */
export interface PushPreviewDto {
  /** Commits that would land on the remote, newest first, if the push actually ran. */
  readonly outgoingCommits: CommitDto[];
  /** Every path those commits touch. */
  readonly changedPaths: string[];
}

/**
 * Body of `POST /projects/:projectId/git/reattach`: the repair offered when a connected project has
 * no working tree (status answers `409 needs_reattach`).
 */
export interface GitReattachResultDto {
  /** True when a working tree was created; false when one was already there and nothing was done. */
  reattached: boolean;
  /** The branch the working tree tracks. */
  branch: string;
}
