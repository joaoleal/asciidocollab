import type { EnsureRepositoryWebhookUseCase, GitRepository } from '@asciidocollab/domain';
import type { WebhookReconciler } from '../remote-refresh-scheduler.js';
import type { FetchCredentialSource } from '../dispatch/fetch-handler.js';

/** Everything {@link createWebhookReconciler} needs. */
export interface WebhookReconcilerDeps {
  /** Registers (or records why it cannot register) a repository's webhook. */
  readonly ensure: EnsureRepositoryWebhookUseCase;
  /** Decrypts the stored credential — only when a provider call is actually about to happen. */
  readonly credentialSource: FetchCredentialSource;
  /** Reads the current time; overridden only by tests. */
  readonly now?: () => Date;
}

/**
 * Adapts {@link EnsureRepositoryWebhookUseCase} to the background scheduler's per-repository hook:
 * every sweep offers it each connected repository, and the use case decides whether a provider call
 * is owed. The decrypted token is handed to the use case lazily and never kept.
 *
 * @param deps - The use case, the credential source and the clock.
 * @returns The reconciler the scheduler calls.
 */
export function createWebhookReconciler(deps: WebhookReconcilerDeps): WebhookReconciler {
  const now = deps.now ?? (() => new Date());
  return {
    async reconcile(repository: GitRepository): Promise<void> {
      await deps.ensure.execute({
        repository,
        now: now(),
        loadCredential: async () => {
          const credential = await deps.credentialSource.loadDecrypted(repository.projectId);
          return credential === null ? null : { token: credential.token, accountUsername: credential.accountUsername, serverUrl: credential.serverUrl };
        },
      });
    },
  };
}
