import type { GitProvider, WebhookProviderAdapter, WebhookProviderAdapterRegistry } from '@asciidocollab/domain';
import { GITHUB_WEBHOOK_ADAPTER } from './github-webhook-adapter';
import { GITLAB_WEBHOOK_ADAPTER } from './gitlab-webhook-adapter';
import {
  BITBUCKET_CLOUD_WEBHOOK_ADAPTER,
  BITBUCKET_DATA_CENTER_WEBHOOK_ADAPTER,
} from './bitbucket-webhook-adapters';

/**
 * Each provider's delivery adapter, keyed by stored provider name. Supporting one more provider's
 * deliveries is one more adapter module and one more entry here.
 */
const ADAPTERS: Readonly<Record<string, WebhookProviderAdapter>> = {
  github: GITHUB_WEBHOOK_ADAPTER,
  gitlab: GITLAB_WEBHOOK_ADAPTER,
  bitbucket: BITBUCKET_CLOUD_WEBHOOK_ADAPTER,
  'bitbucket-datacenter': BITBUCKET_DATA_CENTER_WEBHOOK_ADAPTER,
};

/**
 * Builds the registry the webhook delivery endpoint verifies and parses deliveries through.
 *
 * @returns A registry answering with each supported provider's adapter.
 */
export function createWebhookProviderAdapterRegistry(): WebhookProviderAdapterRegistry {
  return {
    forProvider: (provider: GitProvider) => ADAPTERS[provider.value],
  };
}
