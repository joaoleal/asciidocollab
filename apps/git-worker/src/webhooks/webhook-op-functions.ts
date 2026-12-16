import {
  ProjectId,
  type DeregisterRepositoryWebhookResult,
  type DeregisterRepositoryWebhookUseCase,
  type DomainError,
  type GitRepositoryRepository,
  type RepositoryWebhookRepository,
  type Result,
} from '@asciidocollab/domain';
import type { FetchCredentialSource } from '../dispatch/fetch-handler.js';

/** The raw input of the webhook-deregister endpoint. */
export interface DeregisterWebhookRequest {
  /** The project being disconnected, as a raw UUID string. */
  readonly projectId: string;
}

/** Everything {@link createDeregisterWebhookOpFunction} needs. */
export interface DeregisterWebhookOpDeps {
  /** Reads the repository being disconnected. */
  readonly gitRepositoryRepository: GitRepositoryRepository;
  /** Decrypts the credential that authorizes the deletion. */
  readonly credentialSource: FetchCredentialSource;
  /** Deletes the hook from the provider and forgets it. */
  readonly deregister: DeregisterRepositoryWebhookUseCase;
}

/**
 * Builds the webhook-deregister internal-RPC op fn the API calls while disconnecting a project —
 * before it deletes the credential this needs. Runs here because only this process may reach a
 * provider.
 *
 * @param deps - The repository reader, credential source and use case.
 * @returns The op fn ready to bind onto `GitOpsHandlerDeps.deregisterWebhook`.
 */
export function createDeregisterWebhookOpFunction(
  deps: DeregisterWebhookOpDeps,
): (request: DeregisterWebhookRequest) => Promise<Result<DeregisterRepositoryWebhookResult, DomainError>> {
  return async (request) => {
    const projectId = ProjectId.create(request.projectId);
    const repository = await deps.gitRepositoryRepository.findByProjectId(projectId);
    if (repository === null) return { success: true, value: { deregistered: false } };
    const credential = await deps.credentialSource.loadDecrypted(projectId);
    return deps.deregister.execute({
      repository,
      credential: credential === null ? null : { token: credential.token, accountUsername: credential.accountUsername, serverUrl: credential.serverUrl },
    });
  };
}

/**
 * Decorates the credential-rotate op fn so a webhook registration that failed — typically because
 * the old token could not manage webhooks — is retried on the next sweep instead of after the retry
 * interval. An active webhook is left alone: the provider keeps its hook whatever token created it.
 *
 * @param rotate - The credential-rotate op fn.
 * @param webhookRepository - Reads and re-arms the project's webhook.
 * @returns The decorated op fn.
 */
export function withWebhookRearmedOnRotation<Request extends { readonly projectId: string }, Value>(
  rotate: (request: Request) => Promise<Result<Value, DomainError>>,
  webhookRepository: Pick<RepositoryWebhookRepository, 'findByProjectId' | 'save'>,
): (request: Request) => Promise<Result<Value, DomainError>> {
  return async (request) => {
    const result = await rotate(request);
    if (!result.success) return result;
    const webhook = await webhookRepository.findByProjectId(ProjectId.create(request.projectId));
    if (webhook?.status === 'FAILED') await webhookRepository.save(webhook.rearmed());
    return result;
  };
}
