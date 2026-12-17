import {
  buildGitDriftSummary,
  LandingUnfinishedError,
  type DomainError,
  type GitOperation,
  type GitReconcileAnomaly,
  type Logger,
  type ResumeOperationInput,
  type Result,
} from '@asciidocollab/domain';
import type { GitOperationOutcome } from './git-operation-dispatcher.js';

/**
 * How long a run goes on trying to get every change into the project before it leaves out, and reports,
 * the ones that can not be delivered. Long enough for a restarted service or database to be back.
 */
const INSIST_ON_EVERYTHING_FOR_MS = 5 * 60 * 1000;

/** How long it goes on trying at all. A project nobody can use is worse than one that has to be looked at. */
const GIVE_UP_AFTER_MS = 15 * 60 * 1000;

/** Recorded when a project stayed half changed although it was tried for long enough. */
export const LANDING_NOT_FINISHED_ERROR_CODE = 'LANDING_NOT_FINISHED';

/** What a claimed operation has to pick up: how, and how the failures of that are called. */
export interface InterruptedLanding<T> {
  /** The operation that was claimed. */
  readonly operation: GitOperation;
  /**
   * Finishes what an earlier run left half-done. Must answer with success when there is nothing.
   *
   * @param input - The operation, and whether to leave out what can not be delivered.
   */
  readonly resume: (input: ResumeOperationInput) => Promise<Result<T, DomainError>>;
  /**
   * Names any failure other than an unfinished landing.
   *
   * @param error - The failure.
   */
  readonly errorCodeFor: (error: DomainError) => string;
  /** Optional sink for what went wrong when the operation is left to be tried again. */
  readonly logger?: Logger;
}

/**
 * Picks up what an earlier run of an operation left half-done, before anything that could refuse the
 * operation is looked at: once git has changed the project's files there is no way back to failing.
 *
 * @param landing - The operation and how to pick it up.
 * @returns What `resume` found, or how the operation ends (or that it has to be claimed again).
 */
export async function pickUpInterruptedLanding<T>(
  landing: InterruptedLanding<T>,
): Promise<{ readonly found: T } | { readonly outcome: GitOperationOutcome }> {
  const { operation, resume, errorCodeFor, logger } = landing;
  const runningForMs = Date.now() - (operation.startedAt ?? operation.createdAt).getTime();
  let result: Result<T, DomainError>;
  try {
    result = await resume({
      actorId: operation.triggeredByUserId,
      projectId: operation.projectId,
      operationId: operation.id,
      settleForLess: runningForMs >= INSIST_ON_EVERYTHING_FOR_MS,
    });
  } catch (error) {
    logger?.warn('An interrupted git operation could not be picked up', {
      operationId: operation.id.value,
      error: error instanceof Error ? error.message : String(error),
    });
    result = { success: false, error: new LandingUnfinishedError() };
  }
  if (result.success) return { found: result.value };
  if (!(result.error instanceof LandingUnfinishedError)) {
    return { outcome: { kind: 'failed', errorCode: errorCodeFor(result.error) } };
  }
  return runningForMs >= GIVE_UP_AFTER_MS
    ? { outcome: { kind: 'failed', errorCode: LANDING_NOT_FINISHED_ERROR_CODE } }
    : { outcome: { kind: 'unfinished' } };
}

/**
 * The outcome of an operation whose changes are in the project, carrying what was left out on the way so
 * that the run loop records it and the user is warned.
 *
 * @param anomalies - What the landing had to report.
 * @returns A successful outcome.
 */
export function landedOutcome(anomalies: readonly GitReconcileAnomaly[]): GitOperationOutcome {
  const driftSummary = buildGitDriftSummary(anomalies);
  return driftSummary ? { kind: 'succeeded', driftSummary } : { kind: 'succeeded' };
}
