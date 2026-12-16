import type { WebhookEvent, WebhookProviderAdapter } from '@asciidocollab/domain';
import { hubSignatureMatches } from './webhook-signatures';
import { objectArrayMember, objectMember, parseJsonObject, stringMember } from './webhook-payload';

/** Both Bitbucket editions sign with HMAC-SHA256 of the raw body in `X-Hub-Signature` (`sha256=<hex>`). */
const BITBUCKET_SIGNATURE_VERIFIER: WebhookProviderAdapter['verifier'] = {
  verify: (delivery, secret) => hubSignatureMatches(delivery.headers['x-hub-signature'], delivery.rawBody, secret),
};

/** Bitbucket Cloud's ref kinds (`branch`, `tag`) mapped to their full ref namespace. */
const CLOUD_REF_NAMESPACES: Readonly<Record<string, string>> = { branch: 'refs/heads/', tag: 'refs/tags/' };

/** One side (`new` or `old`) of a Bitbucket Cloud push change, as a full ref name. */
function cloudReference(side: Record<string, unknown> | undefined): string | undefined {
  const namespace = CLOUD_REF_NAMESPACES[stringMember(side, 'type') ?? ''];
  const name = stringMember(side, 'name');
  return namespace === undefined || name === undefined ? undefined : `${namespace}${name}`;
}

/**
 * Bitbucket Cloud: `X-Event-Key: repo:push`; each `push.changes[]` entry has a `new` and an `old`
 * side (`new` is null when a branch was deleted), each naming its ref by `type` and `name`.
 */
export const BITBUCKET_CLOUD_WEBHOOK_ADAPTER: WebhookProviderAdapter = {
  verifier: BITBUCKET_SIGNATURE_VERIFIER,
  parser: {
    parse(delivery): WebhookEvent {
      if (delivery.headers['x-event-key'] !== 'repo:push') return { kind: 'other' };
      const changes = objectArrayMember(objectMember(parseJsonObject(delivery.rawBody), 'push'), 'changes');
      if (changes === undefined) return { kind: 'push', refs: null };
      const references = changes.flatMap((change) => {
        const reference = cloudReference(objectMember(change, 'new')) ?? cloudReference(objectMember(change, 'old'));
        return reference === undefined ? [] : [reference];
      });
      return { kind: 'push', refs: references.length > 0 ? references : null };
    },
  },
};

/**
 * Bitbucket Data Center: `X-Event-Key: repo:refs_changed`, with each `changes[].ref.id` the full ref
 * name (`refs/heads/master`); `diagnostics:ping` is the "Test connection" request.
 */
export const BITBUCKET_DATA_CENTER_WEBHOOK_ADAPTER: WebhookProviderAdapter = {
  verifier: BITBUCKET_SIGNATURE_VERIFIER,
  parser: {
    parse(delivery): WebhookEvent {
      const eventKey = delivery.headers['x-event-key'];
      if (eventKey === 'diagnostics:ping') return { kind: 'ping' };
      if (eventKey !== 'repo:refs_changed') return { kind: 'other' };
      const changes = objectArrayMember(parseJsonObject(delivery.rawBody), 'changes');
      if (changes === undefined) return { kind: 'push', refs: null };
      const references = changes.flatMap((change) => {
        const reference = stringMember(objectMember(change, 'ref'), 'id') ?? stringMember(change, 'refId');
        return reference === undefined ? [] : [reference];
      });
      return { kind: 'push', refs: references.length > 0 ? references : null };
    },
  },
};
