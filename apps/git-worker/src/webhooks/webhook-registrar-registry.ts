import type {
  GitProvider,
  RepositoryWebhookRegistrar,
  RepositoryWebhookRegistrarRegistry,
} from '@asciidocollab/domain';
import type { ProviderApiClient } from './provider-api-client.js';
import { createProviderWebhookRegistrar } from './provider-webhook-registrar.js';
import {
  bitbucketCloudWebhookApi,
  bitbucketDataCenterWebhookApi,
  githubWebhookApi,
  gitlabWebhookApi,
} from './provider-webhook-apis.js';

/** The operator-configurable API locations of the hosted providers. */
export interface ProviderApiUrls {
  /** GitHub's REST API base for github.com remotes. */
  readonly github: string;
  /** Bitbucket Cloud's REST API base for bitbucket.org remotes. */
  readonly bitbucketCloud: string;
}

/**
 * Builds the registry of per-provider webhook registrars, keyed by stored provider name. Adding a
 * provider's webhook support is one more API description and one more entry here.
 *
 * @param client - Sends every provider call under the egress allowlist and SSRF guard.
 * @param apiUrls - The hosted providers' API locations.
 * @returns A registry answering with each supported provider's registrar.
 */
export function createWebhookRegistrarRegistry(
  client: ProviderApiClient,
  apiUrls: ProviderApiUrls,
): RepositoryWebhookRegistrarRegistry {
  const registrars: Readonly<Record<string, RepositoryWebhookRegistrar>> = {
    github: createProviderWebhookRegistrar(githubWebhookApi(apiUrls.github), client),
    gitlab: createProviderWebhookRegistrar(gitlabWebhookApi(), client),
    bitbucket: createProviderWebhookRegistrar(bitbucketCloudWebhookApi(apiUrls.bitbucketCloud), client),
    'bitbucket-datacenter': createProviderWebhookRegistrar(bitbucketDataCenterWebhookApi(), client),
  };
  return { forProvider: (provider: GitProvider) => registrars[provider.value] };
}
