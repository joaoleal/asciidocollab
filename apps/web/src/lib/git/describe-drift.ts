import type { GitDriftSummaryDto } from '@asciidocollab/shared';

/** Joins up to a few paths for a message, summarising the rest so the text stays short. */
function summarisePaths(paths: string[]): string {
  if (paths.length <= 3) return paths.join(', ');
  return `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`;
}

/** What was in the way of a change, and what the user can do about it. */
interface Obstruction {
  /** Completes "could not be applied because …". */
  readonly obstruction: string;
  /** Completes "…, then pull again", at the start of a sentence. */
  readonly clearing: string;
}

const OBSTRUCTIONS: Readonly<Record<string, Obstruction>> = {
  content_dropped_folder_occupies_path: {
    obstruction: 'a folder occupies that path',
    clearing: 'Remove or rename the folder',
  },
  content_dropped_file_occupies_ancestor_path: {
    obstruction: 'a file occupies a parent path segment',
    clearing: 'Remove or rename that file',
  },
  content_dropped_binary_open_document: {
    obstruction: 'a document is open in the editor at that path',
    clearing: 'Close the document',
  },
  content_dropped_unsupported_name: {
    obstruction: 'a project can not contain a file with such a name',
    clearing: 'Rename it in the repository',
  },
  content_not_delivered: {
    obstruction: 'the server could not write the file',
    clearing: 'Ask your administrator to check the server',
  },
};

/** What a project can not hold at all, by the kind of entry git reports it as. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  entry_skipped_submodule: 'submodules',
  entry_skipped_symbolic_link: 'symbolic links',
};

/**
 * Says which entries were left out because a project can not hold them, or null when none were.
 * Nothing is lost and nothing can be done about it here: the repository keeps them.
 */
function describeLeftOut(summary: GitDriftSummaryDto, leadIn: string | null): string | null {
  const leftOut = summary.anomalies.filter((anomaly) => anomaly.kind in LEFT_OUT);
  if (leftOut.length === 0) return null;
  const what = Object.keys(LEFT_OUT)
    .filter((kind) => leftOut.some((anomaly) => anomaly.kind === kind))
    .map((kind) => LEFT_OUT[kind])
    .join(' or ');
  const paths = leftOut.map((anomaly) => anomaly.path);
  const counted = `${paths.length} ${paths.length === 1 ? 'entry was' : 'entries were'} left out`;
  const opening = leadIn === null ? counted.charAt(0).toUpperCase() + counted.slice(1) : `${leadIn}, but ${counted}`;
  return `${opening} because a project can not hold ${what}: ${summarisePaths(paths)}. The repository keeps ${paths.length === 1 ? 'it' : 'them'}.`;
}

/** The kinds of a file or folder that is simply in the way. */
const OCCUPIED: ReadonlySet<string> = new Set([
  'content_dropped_folder_occupies_path',
  'content_dropped_file_occupies_ancestor_path',
  'content_dropped_binary_open_document',
]);

/** One obstruction for everything that was in the way; `kinds` holds at least one. */
function describeObstruction(kinds: readonly string[]): Obstruction {
  if (kinds.length === 1) return OBSTRUCTIONS[kinds[0]];
  if (kinds.every((kind) => OCCUPIED.has(kind))) {
    return { obstruction: 'that path is occupied or a document is open in the editor', clearing: 'Resolve the obstruction' };
  }
  return {
    obstruction: kinds.map((kind) => OBSTRUCTIONS[kind].obstruction).join(' or '),
    clearing: 'Resolve the obstruction',
  };
}

/**
 * Builds the user-facing message for a git action (pull, branch switch, conflict completion) whose
 * result landed with reconcile drift, or null when there was nothing dropped to report. Shared by
 * every flow that can carry a `GitDriftSummaryDto`, since a benign auto-repair never reaches here —
 * `buildGitDriftSummary` on the server already suppresses a summary unless at least one anomaly was
 * dropped — so this describer only ever has actionable losses to word.
 *
 * The message is kind-aware, because the reconciler reports `applied: false` for different
 * dropped/actionable situations that must not be worded alike:
 *  - `content_dropped_folder_occupies_path` — a folder occupies the file's leaf path; bytes dropped.
 *  - `content_dropped_file_occupies_ancestor_path` — a file occupies a parent path segment; bytes dropped.
 *  - `content_dropped_binary_open_document` — a document is open in the editor at that path; bytes dropped.
 *  - `content_dropped_unsupported_name` — the project can not hold a file of that name; bytes left out.
 *  - `content_not_delivered` — the server could not write the file, however often it tried; bytes left out.
 *  - `entry_skipped_submodule`, `entry_skipped_symbolic_link` — a project can not hold such an entry at
 *    all; said separately, since there is nothing to clear and the repository keeps it.
 * All are actionable losses (name the obstruction and how to recover). This is the only place
 * a regular user, who cannot see the server or admin audit logs, learns a change was dropped.
 *
 * @param summary - The operation's drift summary, or null/undefined when it carried none.
 * @param leadIn - The calling flow's opening clause, e.g. `'Pull applied'` or `'Branch switch applied'`.
 * @param recovery - How the dropped content gets recovered. Either the calling flow's retry action
 * as a string, e.g. `'pull again'` or `'switch to that branch again'` (a branch switch or conflict
 * completion cannot be recovered by pulling again) — worded as "clear the obstruction, then
 * <retry>"; or `{ undo: true }` for an undo, which has NO retry that recovers what it dropped
 * (re-running it only replays the same drop). The undo case makes no recovery promise: it states
 * plainly that the drop happened and is recorded in the project's activity history — the only honest
 * wording, since the undo already cleared its own snapshot and the transient backup ref is not
 * something a regular editor could act on anyway.
 */
export function describeDrift(
  summary: GitDriftSummaryDto | null | undefined,
  leadIn: string,
  recovery: string | { undo: true },
): string | null {
  if (!summary || summary.total === 0) return null;

  const droppedPaths = summary.anomalies.filter((anomaly) => anomaly.kind in OBSTRUCTIONS).map((anomaly) => anomaly.path);
  if (droppedPaths.length === 0) return describeLeftOut(summary, leadIn);

  const noun = droppedPaths.length === 1 ? 'change' : 'changes';
  const verb = droppedPaths.length === 1 ? 'was' : 'were';
  const pronoun = droppedPaths.length === 1 ? 'it' : 'them';
  // Looked up ONCE, so that the obstruction and (only on the retry path) how to clear it can never
  // drift apart by being derived twice.
  const { obstruction, clearing } = describeObstruction(
    Object.keys(OBSTRUCTIONS).filter((kind) => summary.anomalies.some((anomaly) => anomaly.kind === kind)),
  );
  // A retry can genuinely re-apply the drop once the obstruction is cleared, so that case says how.
  // An undo has no such retry — running it again only replays the same drop — and makes NO recovery
  // promise: it says plainly that the drop is recorded in the project's activity history, which the
  // editor can see, rather than pointing at a preserved version or an operation it cannot act on.
  const recoveryClause =
    typeof recovery === 'string'
      ? `${clearing}, then ${recovery} to recover ${pronoun}.`
      : `This is recorded in the project's activity history.`;
  const dropped = `${leadIn}, but ${droppedPaths.length} ${noun} could not be applied because ${obstruction} and ${verb} dropped: ${summarisePaths(droppedPaths)}. ${recoveryClause}`;
  const leftOut = describeLeftOut(summary, null);
  return leftOut === null ? dropped : `${dropped} ${leftOut}`;
}
