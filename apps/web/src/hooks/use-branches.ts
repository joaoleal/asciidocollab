'use client';

/**
 * Orchestrates the editor's branch switcher: loads the project's branches and which one is
 * current, creates new branches, and starts/polls a branch switch to completion — mirroring
 * `usePull`'s own-operation polling exactly, with one added wrinkle: `checkoutBranch` can need
 * TWO acknowledgements (uncommitted changes and open files) rather than pull's one, and its refusal
 * reports every one still missing. The confirm state carries ALL of them, so the confirm dialog's
 * single flagged retry (see `BranchSwitchDialog`) acknowledges them together, exactly like
 * `PullConfirmForm` retries the pull.
 */
import { describeFailedOperation } from '@/components/git/repository-error-messages';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { useCallback, useEffect, useRef, useState } from 'react';
import { readBranchSwitchConfirmCodes, type BranchDto } from '@asciidocollab/shared';
import { describeCheckoutFailure } from '@/components/git/branch-switch-dialog';
import {
  checkoutBranch,
  createBranch as createBranchRequest,
  getBranches,
  getGitOperation,
  isGitOperationTerminal,
  type BranchSwitchConfirmCode,
  type CheckoutBranchResult,
} from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { describeDrift } from '@/lib/git/describe-drift';

/** How often a queued branch-switch operation's status is re-read while it is queued or running. */
const POLL_INTERVAL_MS = 1500;

/** A branch switch's settled, non-success outcome to show the user. */
export interface BranchSwitchMessage {
  /** An `error` tone renders as a destructive alert; a `neutral` tone (paused on conflicts) does not. */
  tone: 'neutral' | 'error';
  /** The message text. */
  text: string;
}

/** State and actions for the editor layout's branch switcher. */
export interface UseBranches {
  /** The currently checked-out branch, or null while not yet loaded (or on a load failure). */
  current: string | null;
  /** Every branch that can be switched to, the local ones first. Empty while not yet loaded (or on a load failure). */
  branches: BranchDto[];
  /** True while the branch list is loading. */
  loading: boolean;
  /**
   * A genuinely unexpected load failure. A project with no connected git repository (404) is NOT
   * an error — it simply resolves to an empty branch list — so this stays null in that case.
   */
  error: string | null;
  /** Reloads the branch list — for use after a switch or a creation changes it. */
  refetch: () => Promise<void>;
  /**
   * Creates a new branch from the current branch's tip, then refetches the list.
   *
   * @param name - The new branch's name.
   */
  createBranch: (name: string) => Promise<void>;
  /**
   * Starts switching to the given branch; opens the confirm dialog instead of erroring on either 409.
   *
   * @param name - The branch name to switch to.
   */
  switchBranch: (name: string) => void;
  /** True while a switch is starting or its operation is being polled. */
  switchPending: boolean;
  /** The outcome message from the most recent switch attempt that did not simply succeed, or null. */
  switchMessage: BranchSwitchMessage | null;
  /**
   * Dismisses `switchMessage`. The caller uses it once a paused switch is completed or undone in the
   * conflict panel, which this hook never hears about, so its "paused" message would otherwise stay.
   */
  clearSwitchMessage: () => void;
  /** Whether the switch confirm dialog should be shown. */
  confirmOpen: boolean;
  /** The branch the confirm dialog would switch to. Set together with `confirmOpen`/`confirmCodes`. */
  confirmBranchName: string | null;
  /** Every condition the refusal asked to acknowledge; empty while the confirm dialog is closed. */
  confirmCodes: BranchSwitchConfirmCode[];
  /** Closes the confirm dialog without switching. */
  closeConfirm: () => void;
  /**
   * Called by the confirm dialog once its flagged retry has successfully queued a switch.
   *
   * @param result - The queued switch operation's checkout result.
   */
  handleConfirmed: (result: CheckoutBranchResult) => void;
}

/** ApiError status codes that mean "this project has no connected git repository" — not a failure. */
const NOT_CONNECTED_STATUSES: ReadonlySet<number> = new Set([404]);

/**
 * @param projectId - The project whose branches are being managed.
 * @param onSucceeded - Called with the operation's id once a branch-switch operation reaches `SUCCEEDED`, in addition to
 * this hook's own list refetch — the caller refetches the same cross-cutting git read models a
 * pull does (tree status, git status, behind-ahead), since a branch switch changes the working
 * tree exactly like a pull does.
 * @param onPaused - Called once a switch operation halts in `AWAITING_CONFLICT` instead of
 * succeeding. That pause is the moment the project's sync status becomes `CONFLICTED`, so the caller
 * refetches the same read models from here — otherwise nothing would ever re-read them (this hook's
 * own poll has stopped, and `onSucceeded` never fires for a paused switch) and the conflict-
 * resolution entry point that status gates would stay hidden while the paused message claims
 * otherwise. Mirrors `usePull`'s callback of the same name.
 * @param remoteRevision - Changes whenever a fetch of the remote has landed — the time of the last
 * fetch, as the frequently polled behind/ahead read reports it; undefined until that read has
 * answered. A fetch brings in remote branches (someone pushed a new one, or deleted one), and the
 * switcher would otherwise list them only after a reload. Each change re-reads the list quietly:
 * no loading state, and a failed re-read keeps the list on screen. That covers "Check for updates",
 * the background fetch, and a fetch a webhook delivery asked for alike.
 * @param enabled - Whether to read the list at all. False for a project known not to be connected
 * (see `useGitConnection`): the list is then empty and no 404 is ever requested.
 */
export function useBranches(
  projectId: string,
  onSucceeded: (operationId: string) => void,
  onPaused?: () => void,
  remoteRevision?: string | null,
  enabled: boolean = true,
): UseBranches {
  const [current, setCurrent] = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [switchPending, setSwitchPending] = useState(false);
  const [switchMessage, setSwitchMessage] = useState<BranchSwitchMessage | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmBranchName, setConfirmBranchName] = useState<string | null>(null);
  const [confirmCodes, setConfirmCodes] = useState<BranchSwitchConfirmCode[]>([]);

  // Guards the branch-list loader against an older `load`/`refetch` call's response resolving
  // after a newer one's — only the latest-started call is allowed to write state.
  const loadSeq = useRef(0);

  const load = useCallback(
    async (active: () => boolean, quiet = false) => {
      const seq = ++loadSeq.current;
      const isCurrent = () => active() && seq === loadSeq.current;
      if (!quiet) {
        setLoading(true);
        setError(null);
      }
      try {
        const result = await getBranches(projectId);
        if (!isCurrent()) return;
        // Defensive against a malformed/mismatched response body: an unexpected shape resolves to
        // "nothing loaded" rather than crashing the switcher's render.
        setCurrent(typeof result.current === 'string' ? result.current : null);
        setBranches(Array.isArray(result.branches) ? result.branches : []);
      } catch (error_) {
        if (!isCurrent() || quiet) return;
        setCurrent(null);
        setBranches([]);
        if (error_ instanceof ApiError && NOT_CONNECTED_STATUSES.has(error_.status)) {
          // No connected git repository: an empty list, not an error — same not-connected
          // convention as `useBehindAhead`/`useGitTreeStatus`/`useGitStatus`.
        } else {
          setError('Failed to load branches.');
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (!enabled) {
      loadSeq.current += 1;
      setCurrent(null);
      setBranches([]);
      setError(null);
      setLoading(false);
      return undefined;
    }
    let active = true;
    void load(() => active);
    return () => {
      active = false;
    };
  }, [load, enabled]);

  const refetch = useCallback(() => (enabled ? load(() => true) : Promise.resolve()), [load, enabled]);
  // Someone else's branch switch changes the current branch, and may bring branches with it.
  useFileTreeEvents(projectId, { onTreeChanged: () => void refetch() });

  const seenRemoteRevision = useRef(remoteRevision);
  useEffect(() => {
    const previous = seenRemoteRevision.current;
    seenRemoteRevision.current = remoteRevision;
    // The first answer only says when the last fetch was; the mount's own load already covers it.
    if (!enabled || previous === undefined || remoteRevision === undefined || previous === remoteRevision) return;
    void load(() => true, true);
  }, [remoteRevision, load, enabled]);

  const createBranch = useCallback(
    async (name: string) => {
      await createBranchRequest(projectId, name);
      await refetch();
    },
    [projectId, refetch],
  );

  const switchBranch = useCallback(
    (name: string) => {
      setSwitchMessage(null);
      setSwitchPending(true);
      checkoutBranch(projectId, { name })
        .then((result) => {
          setOperationId(result.operationId);
        })
        .catch((caughtError: unknown) => {
          const required =
            caughtError instanceof ApiError ? readBranchSwitchConfirmCodes(caughtError.code, caughtError.details) : [];
          if (required.length > 0) {
            setConfirmBranchName(name);
            setConfirmCodes(required);
            setConfirmOpen(true);
            setSwitchPending(false);
            return;
          }
          setSwitchPending(false);
          setSwitchMessage({ tone: 'error', text: describeCheckoutFailure(caughtError) });
        });
    },
    [projectId],
  );

  const handleConfirmed = useCallback((result: CheckoutBranchResult) => {
    setConfirmOpen(false);
    setConfirmBranchName(null);
    setConfirmCodes([]);
    setSwitchMessage(null);
    setSwitchPending(true);
    setOperationId(result.operationId);
  }, []);

  const closeConfirm = useCallback(() => {
    setConfirmOpen(false);
    setConfirmBranchName(null);
    setConfirmCodes([]);
  }, []);

  // Guards the switch-operation poll against an older tick's response resolving after a newer
  // tick's, which can happen when a poll takes longer than `POLL_INTERVAL_MS` to settle.
  const pollSeq = useRef(0);

  // Polls the queued switch operation, exactly like `usePull`, until it reaches a terminal state OR
  // `AWAITING_CONFLICT` — checked first here, same reason as the pull hook: `isGitOperationTerminal`
  // deliberately does not count it as terminal.
  useEffect(() => {
    if (!operationId) return;
    const currentOperationId: string = operationId;
    let active = true;

    async function tick() {
      const seq = ++pollSeq.current;
      const isCurrent = () => active && seq === pollSeq.current;
      try {
        const status = await getGitOperation(projectId, currentOperationId);
        if (!isCurrent()) return;
        if (status.state === 'AWAITING_CONFLICT') {
          setOperationId(null);
          setSwitchPending(false);
          setSwitchMessage({ tone: 'neutral', text: 'Branch switch paused — conflicts need resolving.' });
          onPaused?.();
          return;
        }
        if (isGitOperationTerminal(status.state)) {
          setOperationId(null);
          setSwitchPending(false);
          if (status.state === 'SUCCEEDED') {
            void refetch();
            onSucceeded(currentOperationId);
            // A clean switch can still have dropped a change under tree drift; this is the user's
            // only window into that, since the detail lives only in the admin audit log.
            const driftMessage = describeDrift(
              status.driftSummary,
              'Branch switch applied',
              'switch to that branch again',
            );
            if (driftMessage) setSwitchMessage({ tone: 'neutral', text: driftMessage });
          } else {
            setSwitchMessage({
              tone: 'error',
              text: status.state === 'FAILED' ? describeFailedOperation(status.errorCode, 'The branch switch failed.') : 'The branch switch was aborted.',
            });
          }
        }
      } catch {
        // A transient poll failure doesn't end the switch — the next tick tries again.
      }
    }

    void tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [operationId, projectId, onSucceeded, onPaused, refetch]);

  const clearSwitchMessage = useCallback(() => setSwitchMessage(null), []);

  return {
    current,
    branches,
    loading,
    error,
    refetch,
    createBranch,
    switchBranch,
    switchPending,
    switchMessage,
    clearSwitchMessage,
    confirmOpen,
    confirmBranchName,
    confirmCodes,
    closeConfirm,
    handleConfirmed,
  };
}
