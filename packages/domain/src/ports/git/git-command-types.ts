import { ProjectId } from '../../value-objects/ids/project-id';
import { GitOperationId } from '../../value-objects/ids/git-operation-id';
import { GitCommandFailedError } from '../../errors/git/git-command-failed';
import { RepositoryUnreachableError } from '../../errors/git/repository-unreachable';
import { AuthenticationFailedError } from '../../errors/git/authentication-failed';
import { RemoteAlreadyInitializedError } from '../../errors/git/remote-already-initialized';
import { NonFastForwardError } from '../../errors/git/non-fast-forward';
import { BranchExistsOnRemoteError } from '../../errors/git/branch-exists-on-remote';
import { CommitAlreadyPushedError } from '../../errors/git/commit-already-pushed';
import { ConflictResolution } from '../../types/conflict-resolution';

/**
 * The kind of working-tree change a pending change represents. `renamed` is the
 * canonical label for a move as well as a rename — there is no separate `moved` value.
 */
export type GitPendingChangeType = 'added' | 'modified' | 'removed' | 'renamed' | 'copied';

/**
 * Where a pending change currently stands in the working tree/index. `conflicted` names a
 * change left unresolved by a merge or rebase; no use case in this package produces it yet — it
 * exists now so a later merge/pull story can populate it without another type change.
 */
export type GitPendingChangeState = 'staged' | 'unstaged' | 'untracked' | 'conflicted';

/**
 * A single working-tree change, awaiting commit, and where it currently stands
 * (`state`) — staged for the next commit, an unstaged edit to a tracked file, a brand-new
 * file never `git add`-ed, or left conflicted by an unresolved merge.
 */
export interface GitPendingChange {
  /** Project-relative path of the changed file. */
  readonly path: string;
  /**
   * For a `renamed` or `copied` change, the project-relative path the file was renamed or copied
   * FROM (`path` is where it now lives). Absent for every other kind of change.
   */
  readonly previousPath?: string;
  /** The kind of change. */
  readonly changeType: GitPendingChangeType;
  /** Where this change currently stands in the working tree/index. */
  readonly state: GitPendingChangeState;
}

/** A project's working tree: its current branch and its uncommitted changes. */
export interface GitWorkingTreeStatus {
  /** The currently checked-out branch. */
  readonly currentBranch: string;
  /** Every pending (uncommitted) change, staged or not. */
  readonly changes: readonly GitPendingChange[];
  /**
   * The paths git ignores (never committed), present only when the read asked for them with
   * {@link GitStatusOptions.includeIgnored} — listing them costs a second walk of the working tree.
   */
  readonly ignored?: GitIgnoredListing;
}

/**
 * The working tree's ignored paths. A directory ignored as a whole is listed once, with a trailing
 * `/`, rather than file by file, so a large ignored build or dependency folder stays one entry.
 */
export interface GitIgnoredListing {
  /** Project-relative ignored paths, in git's own order; a whole ignored directory ends in `/`. */
  readonly paths: readonly string[];
  /** True when the listing was cut off at the adapter's cap, so `paths` is not the complete set. */
  readonly truncated: boolean;
  /** How many ignored entries there are in all, listed or not — so a capped listing can say how many it left out. */
  readonly totalCount: number;
}

/** Optional extras a {@link GitReadPort.getStatus} read can be asked to include. */
export interface GitStatusOptions {
  /** Also list the ignored paths (see {@link GitWorkingTreeStatus.ignored}). Off by default. */
  readonly includeIgnored?: boolean;
}

/** Input for {@link GitCommandRunner.checkRemoteAccess}. */
export interface GitRemoteAccessCheck {
  /** The remote's URL, exactly as the caller supplied it. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this check, never persisted. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
}

/**
 * What {@link GitReadPort.listRemoteBranches} reports about a remote: its branch names and the one
 * its `HEAD` points at. A remote with no commits at all reports no branches; its `defaultBranch` is
 * whatever unborn branch the host advertises for `HEAD`, or null when it advertises none.
 */
export interface GitRemoteBranchListing {
  /** The branch the remote's `HEAD` points at, or null when the remote does not say. */
  readonly defaultBranch: string | null;
  /** Every branch on the remote (short names, without `refs/heads/`), sorted. */
  readonly branches: readonly string[];
}

/** Input for {@link GitCommandRunner.clone}. */
export interface GitCloneInput {
  /**
   * The project this clone materializes. The runner adopts the fully-validated clone as this
   * project's own working tree (`.git` and all), so every later git operation runs against a real
   * repository at the cloned HEAD.
   */
  readonly projectId: ProjectId;
  /** The remote's URL, exactly as the caller supplied it. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
  /** The branch to check out, or the remote's default branch when omitted. */
  readonly branch?: string;
}

/**
 * One file a clone produced: its path (workspace-relative, POSIX separators, no leading slash —
 * e.g. `chapters/intro.adoc`) and its bytes, exactly as the remote's default (or requested) branch
 * has them. `.git/` and LFS plumbing (`.gitattributes`) are resolved by the runner — an LFS pointer
 * is smudged to the real object's bytes before this entry is produced, so a caller never has to
 * recognize or special-case a pointer file — but nothing here excludes internal platform paths
 * (e.g. `.collab/`); doing that is the caller's responsibility, the same way it decides everything
 * else about how the bytes become a project.
 */
export interface ClonedFileEntry {
  /** Workspace-relative path, POSIX separators, no leading slash. */
  readonly path: string;
  /** The file's bytes, already resolved past any LFS pointer. */
  readonly content: Buffer;
  /** Best-effort MIME type for the file, as the runner determined it. */
  readonly mimeType: string;
}

/**
 * What a repository can hold that is not a file a project can: a submodule (a pointer to a commit of
 * another repository) and a symbolic link. Git keeps them; the project's file tree leaves them out.
 */
export type GitSkippedEntryKind = 'submodule' | 'symbolic_link';

/** One entry of a repository the project's file tree leaves out, and why. */
export interface GitSkippedEntry {
  /** Workspace-relative path, POSIX separators, no leading slash. */
  readonly path: string;
  /** What the entry is. */
  readonly entry: GitSkippedEntryKind;
}

/** What a completed clone produced: every tracked file, and the remote state it was cloned at. */
export interface ClonedRepository {
  /** The remote's default branch (what its `HEAD` points to). */
  readonly defaultBranch: string;
  /** The commit hash of the branch that was cloned, as observed at clone time. */
  readonly headCommit: string;
  /** Every tracked file the clone produced. Directories are implicit in each entry's path. */
  readonly entries: readonly ClonedFileEntry[];
  /** The submodules and symbolic links the clone holds, which are not among `entries`. */
  readonly skipped: readonly GitSkippedEntry[];
}

/** The identity a commit is attributed to. */
export interface GitCommitAuthor {
  /** The author's display name, written into the commit's author/committer field. */
  readonly name: string;
  /** The author's email address, written into the commit's author/committer field. */
  readonly email: string;
}

/**
 * A single file whose live collaborative content must overwrite its working-tree copy before the
 * commit is taken. `path` is the workspace-relative POSIX path with NO leading slash (e.g.
 * `chapters/intro.adoc`); `content` is the current live UTF-8 text captured from the file's
 * collaborative room.
 */
export interface GitCommitFlushEntry {
  /** Workspace-relative POSIX path, no leading slash, of the file to overwrite then re-stage. */
  readonly path: string;
  /** The live UTF-8 text to write to that file before committing. */
  readonly content: string;
}

/** Everything {@link GitCommandRunner.commit} needs to record one commit. */
export interface GitCommitInput {
  /** The commit message. The caller guarantees it is non-empty. */
  readonly message: string;
  /** The identity to attribute the commit to (the triggering user). */
  readonly author: GitCommitAuthor;
  /**
   * The staged files whose live collaborative text must replace their working-tree copy before the
   * commit, so the commit captures what collaborators currently see rather than the older bytes the
   * index already holds. Only staged files with live content appear here; a staged file with no
   * live session, and every unstaged file, is absent — the adapter must not touch those.
   */
  readonly flush: readonly GitCommitFlushEntry[];
  /**
   * When present, commit ONLY these workspace-relative paths (a partial commit): any other change
   * already in the index stays staged, uncommitted. Absent means commit the whole index. Every path
   * listed must already be known to git (tracked or staged), and a rename lists both its old and its
   * new path so the commit records the move rather than only one half of it.
   */
  readonly paths?: readonly string[];
}

/**
 * The project's staging area (the git index) exactly as it stood at one moment, captured so a
 * commit that stages files and then fails can put the index back as if it had never been touched.
 * Opaque to the domain: only the runner that captured it reads it.
 */
export interface GitIndexSnapshot {
  /** The index file's bytes, or null when the repository had no index yet (nothing ever staged). */
  readonly bytes: Uint8Array | null;
}

/** What a completed commit produced. */
export interface GitCommitResult {
  /** The new commit's hash. */
  readonly hash: string;
  /** The commit message, as recorded. */
  readonly message: string;
  /** When the commit was authored. */
  readonly authoredAt: Date;
}

/**
 * What an amend records. Like a commit, but `message` is optional — absent means keep the amended
 *  commit's existing message. `flush` carries the live text of any staged open documents, same as commit.
 */
export interface GitAmendInput {
  /** The replacement commit message, or the amended commit's existing message when omitted. */
  readonly message?: string;
  /** The identity to attribute the amended commit to. */
  readonly author: GitCommitAuthor;
  /** The staged files whose live collaborative text must replace their working-tree copy before the amend, same contract as {@link GitCommitInput.flush}. */
  readonly flush: readonly GitCommitFlushEntry[];
}

/** Amend can be refused because the target commit is already published (peer of GitCommandFailedError). */
export type GitAmendError = GitCommandFailedError | CommitAlreadyPushedError;

/** Everything {@link GitCommandRunner.push} needs to push a branch to its remote. */
export interface GitPushInput {
  /** The remote's URL, exactly as stored on the project's `GitRepository` link. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted or logged. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
  /** The local branch to push (and the remote branch it pushes to, by the same name). */
  readonly branch: string;
}

/** What a completed push produced. */
export interface GitPushResult {
  /** The commit now at the tip of the remote branch, after the push landed. */
  readonly headCommit: string;
}

/** Every typed way {@link GitCommandRunner.push} can fail. */
export type GitPushError =
  | GitCommandFailedError
  | NonFastForwardError
  | BranchExistsOnRemoteError
  | RepositoryUnreachableError
  | AuthenticationFailedError;

/** Everything {@link GitCommandRunner.initializeAndPublish} needs to publish an existing project onto a fresh, empty remote. */
export interface GitInitializeInput {
  /** The remote's URL to publish onto. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted or logged. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
  /** The branch to publish under. Defaults to the project's current branch (or `'main'`) when omitted. */
  readonly branch?: string;
  /** The identity to attribute the initial commit to (the user who asked to publish). */
  readonly author: GitCommitAuthor;
}

/** What a completed {@link GitCommandRunner.initializeAndPublish} call produced. */
export interface GitInitializeOutcome {
  /** The hash of the commit now at the tip of the pushed branch. */
  readonly headCommit: string;
  /** The branch the project was published under. */
  readonly defaultBranch: string;
}

/** Every typed way {@link GitCommandRunner.initializeAndPublish} can fail. */
export type GitInitializeError =
  | RemoteAlreadyInitializedError
  | RepositoryUnreachableError
  | AuthenticationFailedError
  | GitCommandFailedError;

/**
 * Everything {@link GitCommandRunner.attachToRemote} needs to give an existing project a working tree
 * tracking a branch of an existing remote.
 */
export interface GitAttachInput {
  /** The remote's URL to attach to. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted or logged. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection's repository lives on (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider.
   */
  readonly serverUrl?: string | null;
  /**
   * The branch the working tree tracks. Created on the next push when the remote does not have it
   * yet. Omitted to track the remote's own default branch (`main` for a remote with none).
   */
  readonly branch?: string;
}

/** What a completed {@link GitCommandRunner.attachToRemote} call produced. */
export interface GitAttachOutcome {
  /** The branch the working tree now tracks. */
  readonly branch: string;
  /** The remote branch's tip the working tree was attached at, or null when the remote does not have the branch. */
  readonly remoteHead: string | null;
}

/** Every typed way {@link GitCommandRunner.attachToRemote} can fail. */
export type GitAttachError = RepositoryUnreachableError | AuthenticationFailedError | GitCommandFailedError;

/** Everything {@link GitCommandRunner.fetch} needs to update a project's remote-tracking ref. */
export interface GitFetchInput {
  /** The remote's URL, exactly as stored on the project's `GitRepository` link. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted or logged. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
  /** The remote branch whose tracking ref to update. */
  readonly branch: string;
}

/** What a completed fetch produced. */
export interface GitFetchResult {
  /** The tip of `origin/<branch>` after the fetch, i.e. the remote-tracking ref's new commit. */
  readonly remoteHead: string;
}

/**
 * What a background status-refresh fetch ({@link GitCommandRunner.fetchIfPublished}) observed. Unlike
 * {@link GitFetchResult}, the remote is allowed not to have the branch at all.
 */
export interface GitPublishedFetchResult {
  /**
   * The tip of `origin/<branch>` after the fetch, or null when the remote has no such branch — a
   * local branch that was never pushed, or one deleted on the remote since.
   */
  readonly remoteHead: string | null;
}

/** How far a local branch stands from its already-fetched remote-tracking ref. */
export interface GitBehindAhead {
  /**
   * The number of commits the remote-tracking ref has that the local branch does not. Always `0`
   * for an unpublished branch: there is no remote counterpart to be behind.
   */
  readonly behind: number;
  /**
   * The number of commits the local branch has that the remote-tracking ref does not. For an
   * unpublished branch, the commits no remote-tracking ref contains — what a first push would upload.
   */
  readonly ahead: number;
  /**
   * Whether the remote has a counterpart of this branch (a remote-tracking ref exists). False for a
   * branch created locally and never pushed, which a push would publish.
   */
  readonly published: boolean;
}

/**
 * One commit as read from a project's git history: the raw author identity is an email — mapping it
 *  to a platform user is a domain concern, not the runner's. Newest-first ordering is the adapter's contract.
 */
export interface GitLogEntry {
  /** The full commit hash. */
  readonly hash: string;
  /** The commit's subject/message. */
  readonly message: string;
  /** The commit author's email, exactly as recorded in git (may map to no platform user). */
  readonly authorEmail: string;
  /** The commit author's name, exactly as recorded in git (empty when it carries none). */
  readonly authorName: string;
  /** When the commit was authored. */
  readonly authoredAt: Date;
}

/**
 * What one `GitReadPort.log` page read is narrowed by. Every field but `limit` is optional; the
 * adapter passes caller-influenced values only in forms git cannot read as an option.
 */
export interface GitLogOptions {
  /** Restricts the history to the commits that touched this single repository-relative file. */
  readonly path?: string;
  /** The most commits to return in this read. */
  readonly limit: number;
  /**
   * The full hash of the commit to walk back from. Absent on a first page, where the adapter
   * resolves `HEAD` itself and reports the hash it used as {@link GitLogPage.anchor}.
   */
  readonly anchor?: string;
  /** How many matching commits to pass over before the first one returned. */
  readonly skip?: number;
  /** Keeps only commits whose message contains this text, compared literally and case-insensitively. */
  readonly messageFilter?: string;
  /** Keeps only commits whose author name or email contains this text, compared literally and case-insensitively. */
  readonly authorFilter?: string;
}

/** One page of a project's history, as read by `GitReadPort.log`. */
export interface GitLogPage {
  /** The matching commits, newest first. */
  readonly entries: readonly GitLogEntry[];
  /**
   * The full hash of the commit this walk started from — the requested anchor, or the `HEAD` the
   * adapter resolved for a first page. Null only for a repository with no commits yet.
   */
  readonly anchor: string | null;
}

/**
 * One line of a file's blame: which commit last touched it, by whom (the raw git author name and email — mapping
 *  the email to a platform user is a domain concern, not the runner's), when, and the line's text.
 */
export interface GitBlameLine {
  /** 1-based line number in the blamed file. */
  readonly lineNumber: number;
  /** The full hash of the commit that last modified this line. */
  readonly hash: string;
  /** The subject/summary line of that commit (may be empty). */
  readonly message: string;
  /** The author name recorded on that commit, as git stores it (empty when the commit carries none). */
  readonly authorName: string;
  /** The author email recorded on that commit (may map to no platform user). */
  readonly authorEmail: string;
  /** When that commit was authored. */
  readonly authoredAt: Date;
  /** The line's text content. */
  readonly content: string;
}

/** Input for {@link GitCommandRunner.previewPull}. */
export interface GitPreviewPullInput {
  /** The remote's URL, exactly as stored on the project's `GitRepository` link. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Used only for this call, never persisted or logged. */
  readonly token: string;
  /**
   * The username to present with the token on git's HTTP Basic challenge — the provider's
   * documented token username, or an account username (see `GitProvider.credentialUsername`).
   * Not a secret, but never logged.
   */
  readonly username: string;
  /**
   * The Bitbucket Data Center server base URL the connection named (see
   * `GitProvider.serverUrlFor`), or null/omitted for every other provider. The runner may reach a
   * user-chosen server under it (a host the administrator never allowlisted, even on a private
   * network) only after it proves to be Bitbucket — and only for a remote under this base.
   */
  readonly serverUrl?: string | null;
  /** The branch to preview incoming changes for. */
  readonly branch: string;
}

/** What a completed {@link GitCommandRunner.previewPull} call produced: what a pull would bring in, without applying it. */
export interface GitPreviewPullResult {
  /** Commits that would land locally, newest first, if the pull actually ran. */
  readonly incoming: readonly GitLogEntry[];
  /** Every path those commits touch. */
  readonly changedPaths: readonly string[];
}

/** Input for {@link GitCommandRunner.previewPush}. */
export interface GitPreviewPushInput {
  /** The branch to preview outgoing changes for. */
  readonly branch: string;
}

/** What a completed {@link GitCommandRunner.previewPush} call produced: what a push would send out, without applying it. */
export interface GitPreviewPushResult {
  /** Commits that would land on the remote, newest first, if the push actually ran. */
  readonly outgoing: readonly GitLogEntry[];
  /** Every path those commits touch. */
  readonly changedPaths: readonly string[];
}

/**
 * What to diff. `from`+`to` → between two commits; neither → uncommitted working changes vs HEAD.
 *  `path` scopes to one project-relative file (whole tree when absent). `currentContent`, only meaningful
 *  in the uncommitted mode, overrides that single file's working-tree content with the live editor content
 *  so an open file diffs its live text rather than its stale on-disk copy.
 */
export interface GitDiffInput {
  /** The project-relative file to scope the diff to (the whole tree when omitted). */
  readonly path?: string;
  /** The earlier commit to diff from (commit-vs-commit mode only). */
  readonly from?: string;
  /** The later commit to diff to (commit-vs-commit mode only). */
  readonly to?: string;
  /** Overrides `path`'s working-tree content with this live text (uncommitted mode only). */
  readonly currentContent?: { readonly path: string; readonly content: string };
}

/** A rendered diff. Rendering is a client concern: the runner supplies only the raw unified-diff text. */
export interface GitDiffResult {
  /** The raw unified-diff text. */
  readonly unified: string;
}

/**
 * What {@link GitCommandRunner.listChangedFiles} lists: one commit against its first parent (a root
 * commit against the empty tree), or — with no `commit` — the uncommitted working tree against HEAD,
 * untracked files included.
 */
export interface GitListChangedFilesInput {
  /** The full hash of the commit to list. Omitted for the uncommitted working tree. */
  readonly commit?: string;
}

/** One file a commit or the working tree changed. */
export interface GitChangedFile {
  /** Repository-relative path after the change. */
  readonly path: string;
  /** Repository-relative path before the change; set only for a rename or copy. */
  readonly oldPath?: string;
  /** The kind of change. */
  readonly changeType: GitPendingChangeType;
}

/**
 * One side of a changed file, as {@link GitCommandRunner.readFileVersions} found it. Content is
 * carried only for a text file within the size cap; the other kinds tell the caller why not.
 */
export type GitFileVersion =
  | { readonly kind: 'absent' }
  | { readonly kind: 'text'; readonly content: string }
  | { readonly kind: 'binary' }
  | { readonly kind: 'tooLarge' };

/** Which file's two sides {@link GitCommandRunner.readFileVersions} reads, and from where. */
export interface GitReadFileVersionsInput {
  /**
   * The full hash of the commit whose change to read (old side: its first parent, or nothing for a
   * root commit). Omitted for the uncommitted working tree (old side: HEAD; new side: the file on
   * disk).
   */
  readonly commit?: string;
  /** Repository-relative path of the file after the change. */
  readonly path: string;
  /** Repository-relative path before the change, for a rename or copy. Defaults to `path`. */
  readonly oldPath?: string;
  /** A side larger than this many bytes is reported as `tooLarge` instead of being read. */
  readonly maxBytes: number;
}

/** Both sides of one changed file. */
export interface GitFileVersions {
  /** The file before the change. */
  readonly old: GitFileVersion;
  /** The file after the change. */
  readonly new: GitFileVersion;
}

/** Everything {@link GitCommandRunner.merge} needs to merge a fetched remote-tracking ref into a branch. */
export interface GitMergeInput {
  /** The local branch to merge the remote-tracking ref into. */
  readonly branch: string;
  /**
   * Live collaborative text written to the working tree and `git add`-ed BEFORE the merge runs,
   * forming the local side of the three-way merge. Same contract and adapter ordering as
   * {@link GitCommitInput.flush}.
   */
  readonly flush: readonly GitCommitFlushEntry[];
  /**
   * The queued operation this merge is running. Keys the pre-operation undo snapshot the adapter
   * records (on both a clean and a conflicted outcome), and the three-way conflict stages it
   * captures before aborting a conflicted merge.
   */
  readonly operationId: GitOperationId;
  /** The identity to attribute a merge commit to (the pulling user), when the merge needs one. */
  readonly author: GitCommitAuthor;
}

/**
 * One file a clean merge changed. Carries the merged bytes (mirroring {@link ClonedFileEntry})
 * because the git worktree root differs from the domain's `ProjectFileStore` root — the domain
 * cannot read the merged bytes off disk itself.
 *
 * `base` is the content the file had when git set to work, for text that people edit together: anything
 * an open document holds beyond it was typed since, and landing the change must keep that. It is left
 * out for every other file, and where there was no such file.
 *
 * A `skipped` change is a submodule or symbolic link the landing brought, which the project's file tree
 * can not hold: where a file of the tree stood at that path, the file has left the tree; git keeps the
 * entry on disk.
 */
export type GitMergeFileChange =
  | { readonly type: 'added'; readonly path: string; readonly content: Buffer; readonly mimeType: string }
  | {
      readonly type: 'modified';
      readonly path: string;
      readonly content: Buffer;
      readonly mimeType: string;
      readonly base?: Buffer;
    }
  | { readonly type: 'removed'; readonly path: string; readonly base?: Buffer }
  | {
      readonly type: 'renamed';
      readonly fromPath: string;
      readonly toPath: string;
      readonly content: Buffer;
      readonly mimeType: string;
      readonly base?: Buffer;
    }
  | { readonly type: 'skipped'; readonly path: string; readonly entry: GitSkippedEntryKind };

/** One file left conflicted by a merge. */
export interface GitMergeConflictPath {
  /** Workspace-relative POSIX path, no leading slash, of the conflicted file. */
  readonly path: string;
  /** Whether the conflicted file is binary (and so cannot be shown as a textual diff/conflict marker). */
  readonly isBinary: boolean;
}

/**
 * The outcome of a {@link GitCommandRunner.merge} call. A conflict is an EXPECTED outcome of a
 * merge, not a failure — it is represented here as the `conflicted` variant, never as a
 * `Result` error. "Already up to date" is represented as `{ status: 'merged', changes: [] }`;
 * there is no separate variant for it.
 */
export type GitMergeOutcome =
  | { readonly status: 'merged'; readonly headCommit: string; readonly changes: readonly GitMergeFileChange[] }
  | { readonly status: 'conflicted'; readonly conflicts: readonly GitMergeConflictPath[] };

/** Everything {@link GitCommandRunner.checkout} needs to switch a project's working tree to another local branch. */
export interface GitCheckoutInput {
  /** The local branch to switch the working tree to. */
  readonly branch: string;
  /**
   * Live collaborative text written to the working tree and `git add`-ed BEFORE the switch,
   * materializing current live edits as uncommitted working-tree state. Same contract and adapter
   * ordering as {@link GitMergeInput.flush}.
   */
  readonly flush: readonly GitCommitFlushEntry[];
  /**
   * When true, the flushed live edits are shelved before the switch and re-applied after, carrying
   * them onto the target branch. A no-op on a clean tree (nothing to shelve).
   */
  readonly stashLocal: boolean;
  /**
   * The queued operation this switch is running. Keys the pre-operation undo snapshot the adapter
   * records (on both a clean and a conflicted outcome), and the three-way conflict stages it
   * captures before discarding a stash-pop conflict.
   */
  readonly operationId: GitOperationId;
}

/**
 * The outcome of a {@link GitCommandRunner.checkout} call. A conflict (the re-applied live edits did
 * not merge cleanly onto the target branch) is an EXPECTED outcome, never a `Result` error — it is
 * represented here as the `conflicted` variant, mirroring {@link GitMergeOutcome}. A switch that
 * leaves the tree unchanged is `{status: 'switched', changes: []}`; there is no separate variant for
 * it. The `switched` variant reuses {@link GitMergeFileChange}/{@link GitMergeConflictPath} so a
 * switch's landed change-set is indistinguishable from a merge's.
 */
export type GitCheckoutOutcome =
  | { readonly status: 'switched'; readonly headCommit: string; readonly changes: readonly GitMergeFileChange[] }
  | { readonly status: 'conflicted'; readonly conflicts: readonly GitMergeConflictPath[] };

/** A project's branches: the checked-out branch plus every local branch name. */
export interface GitBranchList {
  /** The currently checked-out branch. */
  readonly current: string;
  /** Every local branch name. */
  readonly branches: readonly string[];
  /** The remote's branches that have no local counterpart yet, as of the last fetch. */
  readonly remoteBranches: readonly string[];
}

/** Input for {@link GitCommandRunner.createBranch}. */
export interface GitCreateBranchInput {
  /** The new branch's name. */
  readonly name: string;
  /**
   * The branches the remote has right now, when it could be asked. A name among them is refused like
   * one the last fetch saw, although no fetch has brought it in yet.
   */
  readonly remoteBranches?: readonly string[];
}

/** The branch a {@link GitCommandRunner.createBranch} call produced. */
export interface GitCreatedBranch {
  /** The new branch's name, as created. */
  readonly name: string;
}

/**
 * One conflicted file's chosen resolution, as a completion use case hands it to
 * {@link GitCommandRunner.resolveMerge}. The `merged` bytes themselves are NOT carried here — the
 * runner reads them from the `ConflictStageStore` by `(operationId, path)`, so large/binary content
 * never crosses this port.
 */
export interface GitConflictResolutionChoice {
  /** Workspace-relative POSIX path, no leading slash, of the conflicted file. */
  readonly path: string;
  /** The chosen resolution for this file. */
  readonly resolution: ConflictResolution;
}

/** Everything {@link GitCommandRunner.resolveMerge} needs to complete a previously-aborted conflicted pull. */
export interface GitResolveMergeInput {
  /** The local branch the original merge ran against. */
  readonly branch: string;
  /** The conflicted `PULL` operation being completed. Keys the `ConflictStageStore` reads. */
  readonly operationId: GitOperationId;
  /** Every conflicting file's chosen resolution. The caller guarantees this covers every conflict. */
  readonly resolutions: readonly GitConflictResolutionChoice[];
  /** The identity to attribute the resolving merge commit to (the user completing it). */
  readonly author: GitCommitAuthor;
}

/** A pull or switch that had already finished in git when its process died. */
export interface GitFinishedOperation {
  /** The commit the project is on. */
  readonly headCommit: string;
  /** All project content that differs from before the operation. */
  readonly changes: readonly GitMergeFileChange[];
}

/**
 * What became of an operation that an earlier run left half-done. Either way the changes may have reached
 * part of the project's file tree and documents already, so landing them again must be expected to find
 * them there. `taken_back` means git has the project as it was before, and that the changes lead back there.
 */
export type GitInterruptedOperation =
  | ({ readonly status: 'finished' } & GitFinishedOperation)
  | { readonly status: 'taken_back'; readonly changes: readonly GitMergeFileChange[] };

/** Everything {@link GitCommandRunner.resolveSwitch} needs to complete a conflicted branch switch. */
export interface GitResolveSwitchInput {
  /** The conflicted `BRANCH_SWITCH` operation being completed. */
  readonly operationId: GitOperationId;
  /** Every conflicting file's chosen resolution. */
  readonly resolutions: readonly GitConflictResolutionChoice[];
}

/**
 * The outcome of completing a conflicted pull or branch switch: `resolved` with the commit the project
 * ends on and everything that changed, or `stillConflicted` with the files that need a choice, or a new
 * one, because their content changed after the choice was made or collides only now. Their present sides
 * are recorded, and nothing in the project was touched. A genuine git failure is the `Result` error
 * instead.
 */
export type GitResolveMergeOutcome =
  | {
      readonly status: 'resolved';
      readonly headCommit: string;
      /** The branch the project is on now. */
      readonly branch: string;
      readonly changes: readonly GitMergeFileChange[];
    }
  | { readonly status: 'stillConflicted'; readonly conflicts: readonly GitMergeConflictPath[] };

/**
 * What to discard/restore. `paths` are project-relative (no leading slash). Without `fromCommit`, each path's
 *  working-tree changes are dropped back to HEAD (a plain discard); with `fromCommit`, each path is restored to
 *  its content at that commit.
 */
export interface GitDiscardInput {
  /**
   * The operation the discard runs as. Given one, the adapter records what it is about to do, so that
   * `GitMutationPort.finishInterrupted` can finish a discard that was cut short.
   */
  readonly operationId?: GitOperationId;
  /** Project-relative paths (no leading slash) to discard/restore. */
  readonly paths: readonly string[];
  /** The commit to restore each path from; without it, each path drops back to HEAD. */
  readonly fromCommit?: string;
}

/**
 * The exact state of a set of working-tree files at one moment: which commit is checked out and a
 * digest of each file's bytes. Two reads that compare equal describe the same content.
 */
export interface GitContentState {
  /** The checked-out commit's hash, or null before the first commit. */
  readonly headCommit: string | null;
  /** One digest per requested path; null for a path with no regular file on disk. */
  readonly digests: ReadonlyMap<string, string | null>;
}

/** Input for {@link GitCommandRunner.restoreToSnapshot}. */
export interface GitRestoreToSnapshotInput {
  /** The operation whose pre-operation undo snapshot to restore. The snapshot is read from the `ConflictStageStore`. */
  readonly operationId: GitOperationId;
  /**
   * Whether the operation completed — true (the default) for a pull/switch that succeeded, false for
   * one still awaiting conflict resolution. A completed one is only undone when the project is exactly
   * as it left it. An abandoned one always is: whatever was edited, added or deleted while it was
   * paused is carried over, since the project's documents hold it already.
   */
  readonly landed?: boolean;
}

/** What a completed {@link GitCommandRunner.restoreToSnapshot} call produced. */
export interface GitRestoreOutcome {
  /** The commit the working tree was restored to (the snapshot's `preOpHead`). */
  readonly headCommit: string;
  /**
   * The branch `HEAD` is on after the restore — the snapshot's `sourceBranch` when reverting a
   * branch switch returned to it, or the branch that was already current when a pull (or a
   * same-branch restore) reset in place. The caller updates the repository link's `currentBranch`
   * to this, so an undone switch leaves the project back on the branch it started from.
   */
  readonly branch: string;
  /**
   * What the caller must land into docs/live editors: all content after the restore compared against all
   * of it before. Empty when an abandoned operation never landed anything.
   */
  readonly changes: readonly GitMergeFileChange[];
}
