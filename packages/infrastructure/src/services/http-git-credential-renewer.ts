import type { ProjectId } from '@asciidocollab/domain';
import { GIT_CREDENTIAL_RENEWAL_OUTCOMES, GIT_CREDENTIAL_RENEWAL_PATH, type GitCredentialRenewalOutcome } from '@asciidocollab/shared';
import { createMtlsFetch } from './mtls-fetch';

/**
 * How long the API is given to answer. It may first have to wait for a renewal somebody else began,
 * and then for the provider.
 */
const RENEWAL_TIMEOUT_MS = 25_000;

/** Where and how to reach the API's internal server. */
export interface HttpGitCredentialRenewerConfig {
  /** Base URL of the API's internal server (e.g. `http://127.0.0.1:4001`). */
  readonly baseUrl: string;
  /** Client mTLS material; omitted for plain HTTP on loopback. */
  readonly tls?: { readonly cert: Buffer; readonly key: Buffer; readonly ca: Buffer };
  /** Overrides the fetch that {@link tls} selects. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Asks the API to renew a project's access token. No token or secret travels either way: the API holds
 * the OAuth client secrets and writes the renewed token where the git worker reads it.
 */
export class HttpGitCredentialRenewer {
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly url: string;

  /** @param config - The API's internal address, and mTLS material or a fetch of the caller's own. */
  constructor(config: HttpGitCredentialRenewerConfig) {
    this.fetchImpl =
      config.fetch ?? (config.tls ? createMtlsFetch(config.tls.cert, config.tls.key, config.tls.ca) : globalThis.fetch);
    this.url = new URL(GIT_CREDENTIAL_RENEWAL_PATH, config.baseUrl).href;
  }

  /**
   * Has a project's access token renewed, unless that turns out not to be needed.
   *
   * @param projectId - The project whose token is about to be used.
   * @returns What became of it.
   * @throws {Error} When the API could not be reached or gave no usable answer.
   */
  async renew(projectId: ProjectId): Promise<GitCredentialRenewalOutcome> {
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: projectId.value }),
      signal: AbortSignal.timeout(RENEWAL_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`The API answered a credential renewal with status ${response.status}`);
    const body: unknown = await response.json();
    const answered: unknown = typeof body === 'object' && body !== null && 'outcome' in body ? body.outcome : undefined;
    const outcome = GIT_CREDENTIAL_RENEWAL_OUTCOMES.find((known) => known === answered);
    if (outcome === undefined) throw new Error('The API answered a credential renewal with an unknown outcome');
    return outcome;
  }
}
