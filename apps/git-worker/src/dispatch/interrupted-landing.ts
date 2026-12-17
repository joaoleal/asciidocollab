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

/**
 * Since when this worker has been trying to land an operation's changes, by the operation's id. The
 * operation's own start says nothing about that: fetching a large repository may have taken most of an
 * hour before there was anything to land.
 */
const unfinishedSince = new Map<string, number>();

/**
 * Leaves an operation whose changes have not reached the whole project to be claimed again.
 *
 * @param operation - The operation that got as far as changing the project.
 * @returns The outcome to report.
 */
export function leaveUnfinished(operation: GitOperation): GitOperationOutcome {
  if (!unfinishedSince.has(operation.id.value)) unfinishedSince.set(operation.id.value, Date.now());
  return { kind: 'unfinished' };
}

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
  const tryingForMs =
    Date.now() - (unfinishedSince.get(operation.id.value) ?? (operation.startedAt ?? operation.createdAt).getTime());
  let result: Result<T, DomainError>;
  try {
    result = await resume({
      actorId: operation.triggeredByUserId,
      projectId: operation.projectId,
      operationId: operation.id,
      settleForLess: tryingForMs >= INSIST_ON_EVERYTHING_FOR_MS,
    });
  } catch (error) {
    logger?.warn('An interrupted git operation could not be picked up', {
      operationId: operation.id.value,
      error: error instanceof Error ? error.message : String(error),
    });
    result = { success: false, error: new LandingUnfinishedError() };
  }
  if (!result.success && result.error instanceof LandingUnfinishedError && tryingForMs < GIVE_UP_AFTER_MS) {
    return { outcome: { kind: 'unfinished' } };
  }
  unfinishedSince.delete(operation.id.value);
  if (result.success) return { found: result.value };
  if (!(result.error instanceof LandingUnfinishedError)) {
    return { outcome: { kind: 'failed', errorCode: errorCodeFor(result.error) } };
  }
  return { outcome: { kind: 'failed', errorCode: LANDING_NOT_FINISHED_ERROR_CODE } };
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
