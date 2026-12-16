import type { WebhookEvent, WebhookProviderAdapter } from '@asciidocollab/domain';
import { hubSignatureMatches } from './webhook-signatures';
import { parseJsonObject, stringMember } from './webhook-payload';

/**
 * GitHub: deliveries are signed with HMAC-SHA256 of the raw body in `X-Hub-Signature-256`
 * (`sha256=<hex>`); the legacy SHA-1 `X-Hub-Signature` is never accepted. `X-GitHub-Event` names the
 * event — `push` carries the pushed ref in `ref`, `ping` is sent when the hook is created.
 */
export const GITHUB_WEBHOOK_ADAPTER: WebhookProviderAdapter = {
  verifier: {
    verify: (delivery, secret) => hubSignatureMatches(delivery.headers['x-hub-signature-256'], delivery.rawBody, secret),
  },
  parser: {
    parse(delivery): WebhookEvent {
      const event = delivery.headers['x-github-event'];
      if (event === 'ping') return { kind: 'ping' };
      if (event !== 'push') return { kind: 'other' };
      const reference = stringMember(parseJsonObject(delivery.rawBody), 'ref');
      return { kind: 'push', refs: reference === undefined ? null : [reference] };
    },
  },
};
