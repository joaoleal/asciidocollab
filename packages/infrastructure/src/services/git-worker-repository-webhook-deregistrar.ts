import type { ProjectId, RepositoryWebhookDeregistrar } from '@asciidocollab/domain';
import { GitWorkerTransportError } from './git-worker-envelope';
import type { GitWorkerClient } from './http-git-worker-client';

/**
 * {@link RepositoryWebhookDeregistrar} backed by the git-worker's internal RPC. Disconnecting a
 * project should also remove the hook it registered on the provider, and only the worker may call
 * a provider's API with the decrypted credential — so the API-side disconnect delegates here.
 */
export class GitWorkerRepositoryWebhookDeregistrar implements RepositoryWebhookDeregistrar {
  /** @param client - The api-side client of the git-worker's internal endpoints. */
  constructor(private readonly client: Pick<GitWorkerClient, 'deregisterWebhook'>) {}

  /**
   * Asks the worker to remove the project's provider webhook and forget its record.
   *
   * @param projectId - The project being disconnected.
   * @throws {GitWorkerTransportError} When the worker cannot be reached or refuses the request; the
   *   disconnect treats that as best-effort and proceeds, logging that a hook may be left behind.
   */
  async deregister(projectId: ProjectId): Promise<void> {
    const result = await this.client.deregisterWebhook({ projectId: projectId.value });
    if (!result.ok) {
      throw new GitWorkerTransportError(`git-worker refused webhook deregistration: ${result.error}`);
    }
  }
}
