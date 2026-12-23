'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2, type LucideIcon } from 'lucide-react';
import type { GitOperationKind, GitOperationState, GitOperationStatusDto } from '@asciidocollab/shared';

/** Friendly label for each kind of whole-project git operation, used by the activity indicator. */
const OPERATION_KIND_LABELS: Readonly<Record<GitOperationKind, string>> = {
  IMPORT: 'Import',
  INITIALIZE: 'Initialize',
  CONNECT: 'Connect',
  DISCONNECT: 'Disconnect',
  COMMIT: 'Commit',
  PUSH: 'Push',
  PULL: 'Pull',
  FETCH: 'Fetch',
  BRANCH_CREATE: 'Branch create',
  BRANCH_SWITCH: 'Branch switch',
  RESOLVE: 'Resolve',
  DISCARD: 'Discard',
  AMEND: 'Amend',
  UNDO_PULL: 'Undo pull',
};

/** The `GitOperationState` values that count as "activity" for the indicator; every other state renders nothing. */
const ACTIVE_STATES: ReadonlySet<GitOperationState> = new Set(['QUEUED', 'RUNNING', 'AWAITING_CONFLICT']);

/** An active operation's rendered style: the tokenized text className, its label, and its icon. */
export interface GitActivityStyle {
  /** Tailwind classes for the label's text color, built from design tokens only (no hardcoded colors). */
  className: string;
  /** Human-readable label — both the accessible name and the visible text. */
  label: string;
  /** The icon to render alongside the label. */
  icon: LucideIcon;
  /** Whether the icon should spin — true for actively-running work, false for a paused/waiting state. */
  spinning: boolean;
}

/**
 * Maps an operation to the indicator's rendered style, or null when the operation's state is not
 * one that counts as "activity" (a terminal state — should not normally reach here, since the
 * active-operation endpoint only ever returns `QUEUED`/`RUNNING`/`AWAITING_CONFLICT` operations, but
 * this stays defensive rather than assuming that). Pure and exported for unit testing, mirroring
 * `syncStatusStyle`'s pattern — kept JSX-free so it can be tested without rendering.
 */
export function gitActivityStyle(operation: GitOperationStatusDto): GitActivityStyle | null {
  if (!ACTIVE_STATES.has(operation.state)) return null;
  // A remote refresh runs every few seconds while anyone has the project open, changes nothing a
  // member is working on, and is announced by its outcome ("N to pull") rather than its running.
  if (operation.kind === 'FETCH') return null;

  const kindLabel = OPERATION_KIND_LABELS[operation.kind];

  if (operation.state === 'AWAITING_CONFLICT') {
    return {
      className: 'text-[hsl(var(--warning))]',
      label: `${kindLabel} paused — conflicts`,
      icon: AlertTriangle,
      spinning: false,
    };
  }

  // QUEUED and RUNNING both read as "in progress" to a member watching from outside — the
  // distinction between waiting-to-start and actively-running isn't meaningful at this signal's
  // granularity.
  return {
    className: 'text-[hsl(var(--info))]',
    label: `Git activity: ${kindLabel} in progress`,
    icon: Loader2,
    spinning: true,
  };
}

/**
 * How long the check mark for a finished operation stays, in ms, before it fades out. With the fade it
 * must end within `FINISHED_HELD_MS`, after which `useGitActivity` forgets the operation.
 */
export const FINISHED_SHOWN_MS = 1500;
/** How long that fade-out lasts, in ms; `--motion-exit` in CSS. */
const FINISHED_EXIT_MS = 80;

/**
 * The sentence that says an operation succeeded.
 *
 * @param operation - An operation that ended in success.
 * @returns For example "Pull finished".
 */
export function finishedLabel(operation: GitOperationStatusDto): string {
  return `${OPERATION_KIND_LABELS[operation.kind]} finished`;
}

/**
 * Shows a finished operation for {@link FINISHED_SHOWN_MS}, then fades it out and drops it.
 *
 * @param operation - The latest operation that ended in success, or null.
 * @returns The operation to show and whether it is fading out, or null once it has gone.
 */
function useFinishedNotice(operation: GitOperationStatusDto | null): { operation: GitOperationStatusDto; leaving: boolean } | null {
  const [notice, setNotice] = useState<{ operation: GitOperationStatusDto; leaving: boolean } | null>(null);
  useEffect(() => {
    // Forgotten before the timers below ran, as when this appeared late: they are cancelled, so drop it here.
    if (operation === null) {
      setNotice(null);
      return;
    }
    setNotice({ operation, leaving: false });
    const fade = setTimeout(() => setNotice({ operation, leaving: true }), FINISHED_SHOWN_MS);
    const drop = setTimeout(() => setNotice(null), FINISHED_SHOWN_MS + FINISHED_EXIT_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(drop);
    };
  }, [operation]);
  return notice;
}

/** Props for {@link GitActivityIndicator}. */
export interface GitActivityIndicatorProperties {
  /** The project's current active operation, or null when none is active. */
  activeOperation: GitOperationStatusDto | null;
  /** The last operation that ended in success, shown briefly as a check mark. */
  finishedOperation?: GitOperationStatusDto | null;
}

/**
 * Compact presence-style indicator showing that a whole-project git operation (started by any
 * member, or the system) is currently running for the project, and for a moment afterwards that it
 * finished. Mounted next to the git connection status bar in the editor header, reusing that same
 * presence surface rather than adding a new one.
 *
 * The words go to one status region that is always in the page, so a screen reader hears "Pull
 * finished" even though the visible check mark is gone a moment later.
 *
 * @param props - The active operation and the last one that succeeded.
 * @returns The status region, plus the visible indicator while there is something to show.
 */
export function GitActivityIndicator({
  activeOperation,
  finishedOperation = null,
}: GitActivityIndicatorProperties): React.JSX.Element {
  const style = activeOperation ? gitActivityStyle(activeOperation) : null;
  const finished = useFinishedNotice(finishedOperation);
  const finishedText = finished && !finished.leaving ? finishedLabel(finished.operation) : null;
  const announcement = style?.label ?? finishedText ?? '';

  let visible: React.JSX.Element | null = null;
  if (style) {
    const Icon = style.icon;
    visible = (
      // The label is hidden below the widest breakpoint (the header is crowded) and doubles as the
      // icon's tooltip; the status region says it to screen readers.
      <span
        data-testid="git-activity-indicator"
        aria-hidden="true"
        className={`flex shrink-0 items-center gap-1 whitespace-nowrap text-sm ${style.className}`}
        title={style.label}
      >
        <Icon className={`h-3.5 w-3.5 ${style.spinning ? 'animate-spin' : ''}`} />
        <span className="hidden 2xl:inline">{style.label}</span>
      </span>
    );
  } else if (finished) {
    const label = finishedLabel(finished.operation);
    visible = (
      <span
        data-testid="git-activity-indicator"
        aria-hidden="true"
        className={`flex shrink-0 items-center gap-1 whitespace-nowrap text-sm text-[hsl(var(--success))] ${finished.leaving ? 'animate-fade-out' : 'animate-fade-in'}`}
        title={label}
      >
        <Check className="h-3.5 w-3.5" />
        <span className="hidden 2xl:inline">{label}</span>
      </span>
    );
  }

  return (
    <>
      <span role="status" className="sr-only">{announcement}</span>
      {visible}
    </>
  );
}
