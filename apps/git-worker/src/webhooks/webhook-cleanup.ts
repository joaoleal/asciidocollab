import type { SweepPendingWebhookDeregistrationsUseCase } from '@asciidocollab/domain';
import type { WebhookCleanup } from '../remote-refresh-scheduler.js';

/** Everything {@link createWebhookCleanup} needs. */
export interface WebhookCleanupDeps {
  /** Deletes the due hooks deleted projects left behind. */
  readonly sweep: Pick<SweepPendingWebhookDeregistrationsUseCase, 'execute'>;
  /** Reads the current time; overridden only by tests. */
  readonly now?: () => Date;
}

/**
 * Adapts {@link SweepPendingWebhookDeregistrationsUseCase} to the background scheduler's
 * once-per-sweep cleanup hook. Runs here because only this process may reach a provider; the API
 * only records what a project deletion leaves to clean up.
 *
 * @param deps - The use case and the clock.
 * @returns The cleanup the scheduler calls.
 */
export function createWebhookCleanup(deps: WebhookCleanupDeps): WebhookCleanup {
  const now = deps.now ?? (() => new Date());
  return {
    async sweep(): Promise<void> {
      await deps.sweep.execute(now());
    },
  };
}
