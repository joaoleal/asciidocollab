import type { WebhookEvent, WebhookProviderAdapter } from '@asciidocollab/domain';
import { sharedTokenMatches } from './webhook-signatures';
import { parseJsonObject, stringMember } from './webhook-payload';

/**
 * GitLab: the hook's secret token is sent back verbatim in `X-Gitlab-Token` and compared in constant
 * time. (GitLab's newer HMAC signing token is not used: it is unavailable on the self-managed
 * versions still in support, and the shared token is what every version sends.) `X-Gitlab-Event:
 * Push Hook` carries the pushed ref in `ref`; tag pushes arrive as a separate event and are ignored.
 * GitLab has no ping event — its "Test" button sends a sample Push Hook.
 */
export const GITLAB_WEBHOOK_ADAPTER: WebhookProviderAdapter = {
  verifier: {
    verify: (delivery, secret) => sharedTokenMatches(delivery.headers['x-gitlab-token'], secret),
  },
  parser: {
    parse(delivery): WebhookEvent {
      if (delivery.headers['x-gitlab-event'] !== 'Push Hook') return { kind: 'other' };
      const reference = stringMember(parseJsonObject(delivery.rawBody), 'ref');
      return { kind: 'push', refs: reference === undefined ? null : [reference] };
    },
  },
};
