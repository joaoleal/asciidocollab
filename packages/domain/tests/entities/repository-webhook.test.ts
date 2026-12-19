import { MISSED_DELIVERY_GRACE_MS, RepositoryWebhook } from '../../src/entities/repository-webhook';
import { RepositoryWebhookId } from '../../src/value-objects/ids/repository-webhook-id';
import { ProjectId } from '../../src/value-objects/ids/project-id';
import { GitRepositoryId } from '../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../src/value-objects/project/git-provider';

const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const AT = new Date('2026-12-01T10:00:00Z');
const LATER = new Date('2026-12-01T10:05:00Z');

function pending(): RepositoryWebhook {
  return RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github'));
}

describe('RepositoryWebhook', () => {
  it('starts pending with no hook, no failure and no attempt on record', () => {
    const webhook = pending();
    expect(webhook.status).toBe('PENDING');
    expect(webhook.providerHookId).toBeNull();
    expect(webhook.failureReason).toBeNull();
    expect(webhook.lastAttemptAt).toBeNull();
  });

  it('records the provider hook id and clears any failure when activated', () => {
    const webhook = pending().failed('provider_unreachable', AT).activated('42', AT);
    expect(webhook.status).toBe('ACTIVE');
    expect(webhook.providerHookId).toBe('42');
    expect(webhook.failureReason).toBeNull();
    expect(webhook.lastAttemptAt).toEqual(AT);
  });

  it('records why and when a registration failed, dropping any hook id', () => {
    const webhook = pending().failed('insufficient_permission', AT);
    expect(webhook.status).toBe('FAILED');
    expect(webhook.failureReason).toBe('insufficient_permission');
    expect(webhook.providerHookId).toBeNull();
    expect(webhook.lastAttemptAt).toEqual(AT);
  });

  it('rejects an active webhook without a provider hook id', () => {
    expect(
      () => new RepositoryWebhook(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github'), 'ACTIVE', null),
    ).toThrow();
  });

  it('rejects a failed webhook without a reason', () => {
    expect(
      () =>
        new RepositoryWebhook(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('github'), 'FAILED', null, null),
    ).toThrow();
  });

  describe('isRegistrationDue', () => {
    const retryMs = 60_000;

    it('is due while pending', () => {
      expect(pending().isRegistrationDue(AT, retryMs)).toBe(true);
    });

    it('is never due while active', () => {
      expect(pending().activated('1', AT).isRegistrationDue(new Date(AT.getTime() + 10 * retryMs), retryMs)).toBe(false);
    });

    it('is due again only once the retry interval has passed since a failure', () => {
      const failed = pending().failed('provider_unreachable', AT);
      expect(failed.isRegistrationDue(new Date(AT.getTime() + retryMs - 1), retryMs)).toBe(false);
      expect(failed.isRegistrationDue(new Date(AT.getTime() + retryMs), retryMs)).toBe(true);
    });

    it('is due at once after a registered hook was found missing on the provider', () => {
      const missing = pending().activated('1', AT).failed('hook_missing', AT);
      expect(missing.isRegistrationDue(AT, retryMs)).toBe(true);
    });
  });

  describe('isVerificationDue', () => {
    const verifyMs = 3_600_000;

    it('is never due unless the webhook is active', () => {
      const later = new Date(AT.getTime() + 10 * verifyMs);
      expect(pending().isVerificationDue(later, verifyMs)).toBe(false);
      expect(pending().failed('provider_rejected', AT).isVerificationDue(later, verifyMs)).toBe(false);
    });

    it('is due once the interval has passed since registration, then since the last check', () => {
      const active = pending().activated('1', AT);
      expect(active.isVerificationDue(new Date(AT.getTime() + verifyMs - 1), verifyMs)).toBe(false);
      expect(active.isVerificationDue(new Date(AT.getTime() + verifyMs), verifyMs)).toBe(true);

      const checkedAt = new Date(AT.getTime() + verifyMs);
      const checked = active.verified(checkedAt);
      expect(checked.lastVerifiedAt).toEqual(checkedAt);
      expect(checked.status).toBe('ACTIVE');
      expect(checked.isVerificationDue(new Date(checkedAt.getTime() + verifyMs - 1), verifyMs)).toBe(false);
      expect(checked.isVerificationDue(new Date(checkedAt.getTime() + verifyMs), verifyMs)).toBe(true);
    });
  });

  describe('mayExistOnProvider', () => {
    it('is true for an active hook, a registration in flight, and a failure a provider call produced', () => {
      expect(pending().mayExistOnProvider).toBe(true);
      expect(pending().activated('1', AT).mayExistOnProvider).toBe(true);
      expect(pending().failed('provider_unreachable', AT).mayExistOnProvider).toBe(true);
      expect(pending().failed('provider_rejected', AT).mayExistOnProvider).toBe(true);
      expect(pending().failed('hook_missing', AT).mayExistOnProvider).toBe(true);
    });

    it('is false when no provider was ever asked to create a hook', () => {
      expect(pending().failed('webhooks_disabled', AT).mayExistOnProvider).toBe(false);
      expect(pending().failed('credential_missing', AT).mayExistOnProvider).toBe(false);
      expect(pending().failed('unsupported_remote', AT).mayExistOnProvider).toBe(false);
    });
  });

  it('re-arms a failed webhook as pending with its attempt history cleared, keeping its id', () => {
    const rearmed = pending().failed('insufficient_permission', AT).rearmed();
    expect(rearmed.status).toBe('PENDING');
    expect(rearmed.failureReason).toBeNull();
    expect(rearmed.lastAttemptAt).toBeNull();
    expect(rearmed.id.equals(WEBHOOK_ID)).toBe(true);
  });

  describe('hasUnservedRefreshRequest', () => {
    const requested = pending().activated('1', AT).withDelivery(AT, true);

    it('is false when no push ever asked for a refresh', () => {
      expect(pending().hasUnservedRefreshRequest(null)).toBe(false);
    });

    it('is true when no fetch has run since the push asked for one', () => {
      expect(requested.hasUnservedRefreshRequest(null)).toBe(true);
      expect(requested.hasUnservedRefreshRequest(new Date(AT.getTime() - 1))).toBe(true);
    });

    it('is false once a fetch was enqueued at or after the request', () => {
      expect(requested.hasUnservedRefreshRequest(AT)).toBe(false);
      expect(requested.hasUnservedRefreshRequest(new Date(AT.getTime() + 1))).toBe(false);
    });

    it('records a delivery that did not ask for a refresh without touching the request time', () => {
      const later = new Date(AT.getTime() + 5000);
      const delivered = requested.withDelivery(later, false);
      expect(delivered.lastDeliveryAt).toEqual(later);
      expect(delivered.refreshRequestedAt).toEqual(AT);
    });
  });

  describe('liveUpdateModeAt', () => {
    const noDelivery = { delivery: null, failureDetail: null, lastDeliveryAt: null };

    it('reports polling with the pending reason while a registration is owed', () => {
      expect(pending().liveUpdateModeAt(AT)).toEqual({ mode: 'polling', reason: 'pending', ...noDelivery });
    });

    it('reports polling with the failure reason after a failed registration', () => {
      expect(pending().failed('webhooks_disabled', AT).liveUpdateModeAt(AT)).toEqual({
        mode: 'polling',
        reason: 'webhooks_disabled',
        ...noDelivery,
      });
    });

    it("carries the provider's own explanation of a refused registration", () => {
      const refused = pending().failed('provider_rejected', AT, 'Not an allowed webhook destination: URL resolution failed');
      expect(refused.liveUpdateModeAt(AT)).toEqual({
        mode: 'polling',
        reason: 'provider_rejected',
        delivery: null,
        failureDetail: 'Not an allowed webhook destination: URL resolution failed',
        lastDeliveryAt: null,
      });
    });

    it('forgets the explanation once a registration succeeds, or is re-armed', () => {
      const refused = pending().failed('provider_rejected', AT, 'nope');
      expect(refused.activated('1', AT).failureDetail).toBeNull();
      expect(refused.rearmed().failureDetail).toBeNull();
    });

    it('refuses an explanation on a webhook that did not fail', () => {
      const base = pending();
      expect(
        () =>
          new RepositoryWebhook(base.id, base.projectId, base.gitRepositoryId, base.provider, 'PENDING', null, null, null, null, null, null, 'why'),
      ).toThrow(/failure detail/);
    });

    it('reports an active webhook as waiting for its first delivery until one arrives', () => {
      expect(pending().activated('1', AT).liveUpdateModeAt(AT)).toEqual({
        mode: 'webhook',
        reason: null,
        delivery: 'awaiting_first',
        failureDetail: null,
        lastDeliveryAt: null,
      });
    });

    it('reports deliveries as arriving once a verified one has, with its time', () => {
      const delivered = pending().activated('1', AT).withDelivery(LATER, false);
      expect(delivered.liveUpdateModeAt(LATER)).toEqual({
        mode: 'webhook',
        reason: null,
        delivery: 'arriving',
        failureDetail: null,
        lastDeliveryAt: LATER,
      });
    });

    describe('a remote change no delivery announced', () => {
      const missedAt = new Date(LATER.getTime() + 60_000);
      const missed = pending().activated('1', AT).withDelivery(LATER, false).withMissedDelivery(missedAt);

      it('is not reported while a delivery may still be on its way', () => {
        expect(missed.liveUpdateModeAt(new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS - 1)).delivery).toBe('arriving');
      });

      it('is reported as missed once the grace has passed', () => {
        expect(missed.liveUpdateModeAt(new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS)).delivery).toBe('missed');
      });

      it('is forgotten when a delivery arrives after it', () => {
        const caughtUp = missed.withDelivery(new Date(missedAt.getTime() + 1), true);
        expect(caughtUp.liveUpdateModeAt(new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS)).delivery).toBe('arriving');
      });

      it('is not recorded on a webhook that is not active', () => {
        expect(pending().withMissedDelivery(missedAt).missedDeliveryAt).toBeNull();
      });

      it('is forgotten when the hook is registered again', () => {
        const registeredAgain = missed.activated('2', new Date(missedAt.getTime() + 1));
        expect(registeredAgain.liveUpdateModeAt(new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS)).delivery).toBe('arriving');
      });

      it('is reported for a webhook that never delivered at all', () => {
        const neverDelivered = pending().activated('1', AT).withMissedDelivery(missedAt);
        expect(neverDelivered.liveUpdateModeAt(new Date(missedAt.getTime() + MISSED_DELIVERY_GRACE_MS)).delivery).toBe('missed');
      });
    });
  });

  describe('missedChangeSince', () => {
    const previousFetchAt = new Date(LATER.getTime() + 10_000);

    it('is true for an active webhook with no delivery since the previous fetch', () => {
      expect(pending().activated('1', AT).withDelivery(LATER, false).missedChangeSince(previousFetchAt)).toBe(true);
      expect(pending().activated('1', AT).missedChangeSince(previousFetchAt)).toBe(true);
    });

    it('is false once a delivery arrived after the previous fetch', () => {
      const announced = pending().activated('1', AT).withDelivery(new Date(previousFetchAt.getTime() + 1), true);
      expect(announced.missedChangeSince(previousFetchAt)).toBe(false);
    });

    it('is false for a webhook that is not active: nothing was expected of it', () => {
      expect(pending().missedChangeSince(previousFetchAt)).toBe(false);
      expect(pending().failed('provider_rejected', AT).missedChangeSince(previousFetchAt)).toBe(false);
    });
  });
});
