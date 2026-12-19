import {
  ProjectId,
  ProjectNotFoundError,
  RepositoryNotConnectedError,
  type DomainError,
  type GitOperation,
  type GitRepositoryRepository,
  type Result,
} from '@asciidocollab/domain';
import type { GitOperationOutcome } from '../dispatch/git-operation-dispatcher.js';
import type { RemoteRefreshLogger, WebhookReconciler } from '../remote-refresh-scheduler.js';

/**
 * The longest a connection waits for its webhook state to settle. Recording that webhooks are off
 * takes one write and a prompt provider answers well inside this; a slow one keeps going behind the
 * user's back rather than holding up their connection.
 */
const DEFAULT_MAX_WAIT_MS = 2000;

/** Settles a project's webhook state right away instead of on the scheduler's next sweep. */
export type SettleWebhook = (projectId: ProjectId) => Promise<void>;

/** Everything {@link createSettleWebhook} needs. */
export interface SettleWebhookDeps {
  /** Reads the repository link the connection just wrote. */
  readonly gitRepositoryRepository: Pick<GitRepositoryRepository, 'findByProjectId'>;
  /** Registers the webhook, or records why there is none — the same one the scheduler's sweep uses. */
  readonly reconciler: WebhookReconciler;
  /** Sink for an unexpected failure; the next sweep tries again. */
  readonly logger: Pick<RemoteRefreshLogger, 'error'>;
  /** The longest a caller is kept waiting; overridden only by tests. */
  readonly maxWaitMs?: number;
}

/**
 * Builds the step run right after a repository is connected (or its credential replaced). Until the
 * webhook state is recorded, the settings page can only say it is being set up — untrue on a server
 * that has webhooks turned off, and left standing for good when no sweep visits the repository.
 *
 * Never fails and never waits longer than `maxWaitMs`: the connection it follows already succeeded.
 *
 * @param deps - The repository reader, the reconciler and the logger.
 * @returns The step, taking the connected project's id.
 */
export function createSettleWebhook(deps: SettleWebhookDeps): SettleWebhook {
  const maxWaitMs = deps.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;

  async function settle(projectId: ProjectId): Promise<void> {
    try {
      const repository = await deps.gitRepositoryRepository.findByProjectId(projectId);
      if (repository !== null) await deps.reconciler.reconcile(repository);
    } catch (error) {
      // Disconnected or deleted again already: nothing left to settle.
      if (error instanceof ProjectNotFoundError || error instanceof RepositoryNotConnectedError) return;
      deps.logger.error({ projectId: projectId.value, err: error }, 'unexpected failure settling a new connection\'s webhook');
    }
  }

  return async (projectId) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitedLongEnough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
    });
    await Promise.race([settle(projectId), waitedLongEnough]);
    clearTimeout(timer);
  };
}

/**
 * Decorates an internal-RPC op fn that connects a repository (or replaces its credential) so the
 * webhook state is settled before the caller hears back.
 *
 * @param run - The op fn.
 * @param settleWebhook - The step to run once it succeeded.
 * @returns The decorated op fn, with the same result.
 */
export function withWebhookSettled<Request extends { readonly projectId: string }, Value>(
  run: (request: Request) => Promise<Result<Value, DomainError>>,
  settleWebhook: SettleWebhook,
): (request: Request) => Promise<Result<Value, DomainError>> {
  return async (request) => {
    const result = await run(request);
    if (result.success) await settleWebhook(ProjectId.create(request.projectId));
    return result;
  };
}

/**
 * Decorates a queued operation's handler that connects a repository (an import, an initial publish)
 * the same way as {@link withWebhookSettled}.
 *
 * @param handle - Runs the claimed import or initial publish.
 * @param settleWebhook - The step to run once it succeeded.
 * @returns The decorated handler, with the same outcome.
 */
export function withWebhookSettledAfterOperation(
  handle: (operation: GitOperation) => Promise<GitOperationOutcome>,
  settleWebhook: SettleWebhook,
): (operation: GitOperation) => Promise<GitOperationOutcome> {
  return async (operation) => {
    const outcome = await handle(operation);
    if (outcome.kind === 'succeeded') await settleWebhook(operation.projectId);
    return outcome;
  };
}
