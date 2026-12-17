'use client';

/**
 * Drives the git toolbar's "Check for updates" action: asks the server to fetch the remote now
 * (instead of waiting for the git worker's background refresh), polls the queued fetch to a terminal
 * state, then hands control back to the caller to re-read the git read models — so a teammate's push
 * shows up as "N to pull" within seconds of asking.
 */
import { useCallback, useEffect, useState } from 'react';
import { getGitOperation, isGitOperationTerminal, startRemoteRefresh } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { CONNECTION_EXPIRED_MESSAGE, DATA_CENTER_SERVER_REFUSAL_MESSAGES } from '@/components/git/repository-error-messages';

/** How often the queued fetch is re-read while it is queued or running — the push/pull cadence. */
const POLL_INTERVAL_MS = 1500;

/** A check's settled, non-success outcome to show the user. */
export interface RemoteRefreshMessage {
  /**
   * `error` renders as a destructive alert; `neutral` (the repository was busy with another git
   * operation, so nothing was checked yet) renders as a plain status line.
   */
  tone: 'error' | 'neutral';
  /** The message text. */
  text: string;
}

/** Said whenever a check fails for a reason that has no more specific wording. */
const GENERIC_FAILURE = "Couldn't check the remote for updates.";

/** Said when another git operation went before the check. */
const BUSY_MESSAGE: RemoteRefreshMessage = {
  tone: 'neutral',
  text: 'Another git operation is running. The remote is checked again automatically every few seconds, so there is nothing to retry.',
};

/** Refusal codes of the queue request itself, keyed by the server's machine-readable code. */
const START_FAILURE_MESSAGES: Readonly<Record<string, RemoteRefreshMessage>> = {
  git_operation_in_progress: BUSY_MESSAGE,
  git_worker_unavailable: { tone: 'error', text: 'The git service is unavailable. Try again shortly.' },
  repository_not_connected: { tone: 'error', text: 'This project has no connected repository.' },
  insufficient_role: { tone: 'error', text: 'You need access to this project to check for updates.' },
};

/**
 * Failure codes a queued fetch can finish with. The lower_snake keys are `GitErrorCode` members; the
 * upper-snake ones are the git worker's own fetch pre-condition constants
 * (`apps/git-worker/src/dispatch/fetch-handler.ts`), passed through unchanged by the operation route.
 */
const OPERATION_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  repository_unreachable: 'The repository could not be reached. Try again shortly.',
  remote_host_not_allowed:
    "This server is not allowed to reach the repository's host. Ask an administrator to add it to the git egress allowlist.",
  authentication_failed: 'The stored credential was rejected. Rotate it and try again.',
  connection_expired: CONNECTION_EXPIRED_MESSAGE,
  ...DATA_CENTER_SERVER_REFUSAL_MESSAGES,
  FETCH_CREDENTIAL_NOT_FOUND: 'No stored credential was found for this repository. Connect one and try again.',
  FETCH_REPOSITORY_NOT_FOUND: 'This project has no connected repository.',
};

function describeStartFailure(caught: unknown): RemoteRefreshMessage {
  if (caught instanceof ApiError) {
    const known = START_FAILURE_MESSAGES[caught.code];
    if (known) return known;
  }
  return { tone: 'error', text: GENERIC_FAILURE };
}

function describeOperationFailure(errorCode: string | null): string {
  if (errorCode !== null && errorCode in OPERATION_FAILURE_MESSAGES) {
    return OPERATION_FAILURE_MESSAGES[errorCode];
  }
  return GENERIC_FAILURE;
}

/** State and actions for the toolbar's "Check for updates" affordance. */
export interface UseRemoteRefresh {
  /** True from the moment a check is asked for until its fetch operation settles. */
  pending: boolean;
  /** The outcome of the most recent check that did not simply succeed, or null. */
  message: RemoteRefreshMessage | null;
  /** Asks the server to fetch the remote now. A no-op while a check is already pending. */
  start: () => void;
  /** Dismisses the current outcome message. */
  clear: () => void;
}

/**
 * React hook backing the toolbar's "Check for updates" button.
 *
 * @param projectId - The project whose remote to check.
 * @param onSettled - Called once the queued fetch reaches ANY terminal state — the caller re-reads
 *   status/ahead-behind from here. Called on failure too: an authentication failure flips the stored
 *   sync status to "Reconnect needed" server-side, which the status bar should show at once.
 * @returns The pending flag, the last outcome message, and the start/clear actions.
 */
export function useRemoteRefresh(projectId: string, onSettled: () => void): UseRemoteRefresh {
  const [pending, setPending] = useState(false);
  const [operationId, setOperationId] = useState<string | null>(null);
  const [message, setMessage] = useState<RemoteRefreshMessage | null>(null);

  const start = useCallback(() => {
    if (pending) return;
    setMessage(null);
    setPending(true);
    startRemoteRefresh(projectId)
      .then((result) => {
        setOperationId(result.operationId);
      })
      .catch((caughtError: unknown) => {
        setPending(false);
        setMessage(describeStartFailure(caughtError));
      });
  }, [projectId, pending]);

  const clear = useCallback(() => setMessage(null), []);

  useEffect(() => {
    if (!operationId) return;
    const currentOperationId: string = operationId;
    let active = true;

    async function tick() {
      try {
        const status = await getGitOperation(projectId, currentOperationId);
        if (!active || !isGitOperationTerminal(status.state)) return;
        active = false;
        setOperationId(null);
        setPending(false);
        if (status.state === 'FAILED') {
          setMessage({ tone: 'error', text: describeOperationFailure(status.errorCode) });
        } else if (status.state === 'ABORTED') {
          // Somebody's commit, pull or push went first and took the waiting check out of the queue.
          setMessage(BUSY_MESSAGE);
        } else if (status.state !== 'SUCCEEDED') {
          setMessage({ tone: 'error', text: GENERIC_FAILURE });
        }
        onSettled();
      } catch {
        // A transient poll failure doesn't end the check — the next tick tries again.
      }
    }

    void tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [operationId, projectId, onSettled]);

  return { pending, message, start, clear };
}
