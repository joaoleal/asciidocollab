import { RepositoryWebhookId } from '../value-objects/ids/repository-webhook-id';
import { ProjectId } from '../value-objects/ids/project-id';
import { GitRepositoryId } from '../value-objects/ids/git-repository-id';
import { GitProvider } from '../value-objects/project/git-provider';
import type {
  LiveUpdateDelivery,
  LiveUpdateMode,
  RepositoryWebhookFailureReason,
  RepositoryWebhookStatus,
} from '../types/repository-webhook';

/** The failure reasons recorded before any provider was called — no hook can exist behind them. */
const REASONS_DECIDED_BEFORE_ANY_PROVIDER_CALL: ReadonlySet<RepositoryWebhookFailureReason> = new Set<RepositoryWebhookFailureReason>([
  'webhooks_disabled',
  'credential_missing',
  'unsupported_remote',
]);

/**
 * How long a delivery may trail the fetch that saw its change before the webhook is reported as
 * missing deliveries, in ms. A provider sends within seconds of a push, so a fetch that raced a
 * fresh push is answered by its delivery long before this.
 */
export const MISSED_DELIVERY_GRACE_MS = 120_000;

/**
 * The push webhook a connected repository's provider calls on every push, so the server fetches the
 * remote when something changed instead of polling it every few seconds. At most one per repository.
 *
 * Instances are immutable; every state change returns a new instance. The webhook's shared secret is
 * deliberately NOT a field: it is persisted encrypted beside the record and read back only where a
 * delivery's signature is checked or a registration needs it.
 *
 * @invariant An `ACTIVE` webhook carries the provider's hook id and no failure reason.
 * @invariant A `FAILED` webhook carries a failure reason.
 * @invariant Only a `FAILED` webhook carries a failure detail.
 */
export class RepositoryWebhook {
  /**
   * @throws {Error} When the status and the hook id / failure reason contradict each other.
   */
  constructor(
    /** Unique identifier; also the last segment of the public delivery URL. */
    public readonly id: RepositoryWebhookId,
    /** The project whose repository this webhook watches. */
    public readonly projectId: ProjectId,
    /** The repository link the webhook was registered for; removed with it. */
    public readonly gitRepositoryId: GitRepositoryId,
    /** The provider the webhook is registered with — deliveries naming another are refused. */
    public readonly provider: GitProvider,
    /** Where the registration stands. */
    public readonly status: RepositoryWebhookStatus,
    /** The provider's own id for the registered hook, needed to delete it. Null unless registered. */
    public readonly providerHookId: string | null = null,
    /** Why the last registration attempt failed, or null. */
    public readonly failureReason: RepositoryWebhookFailureReason | null = null,
    /** When a registration was last attempted, or null if never (or since re-armed). */
    public readonly lastAttemptAt: Date | null = null,
    /** When a verified delivery last arrived, or null if none has. */
    public readonly lastDeliveryAt: Date | null = null,
    /** When a verified push to the tracked branch last asked for a refresh, or null if none has. */
    public readonly refreshRequestedAt: Date | null = null,
    /** When the provider last confirmed an active hook still exists, or null if never checked. */
    public readonly lastVerifiedAt: Date | null = null,
    /** The provider's own sanitised explanation of the last failed registration, or null. */
    public readonly failureDetail: string | null = null,
    /**
     * When a fetch last found a remote change no delivery had announced, or null. It no longer counts
     * once a delivery arrives after it, or a registration is attempted after it — so only the
     * dedicated repository write ever sets it, and no registration save has to clear it.
     */
    public readonly missedDeliveryAt: Date | null = null,
  ) {
    if (status === 'ACTIVE' && (providerHookId === null || failureReason !== null)) {
      throw new Error('An active repository webhook needs a provider hook id and no failure reason');
    }
    if (status === 'FAILED' && failureReason === null) {
      throw new Error('A failed repository webhook needs a failure reason');
    }
    if (status !== 'FAILED' && failureDetail !== null) {
      throw new Error('Only a failed repository webhook carries a failure detail');
    }
  }

  /**
   * A webhook that still has to be registered.
   *
   * @param id - The id the delivery URL will carry.
   * @param projectId - The project whose repository it watches.
   * @param gitRepositoryId - The repository link it belongs to.
   * @param provider - The provider it will be registered with.
   * @returns A `PENDING` webhook with no history.
   */
  static pending(
    id: RepositoryWebhookId,
    projectId: ProjectId,
    gitRepositoryId: GitRepositoryId,
    provider: GitProvider,
  ): RepositoryWebhook {
    return new RepositoryWebhook(id, projectId, gitRepositoryId, provider, 'PENDING');
  }

  /**
   * @param providerHookId - The provider's id for the hook it created.
   * @param at - When the registration succeeded.
   * @returns This webhook, registered.
   */
  activated(providerHookId: string, at: Date): RepositoryWebhook {
    return this.with({
      status: 'ACTIVE',
      providerHookId,
      failureReason: null,
      failureDetail: null,
      lastAttemptAt: at,
    });
  }

  /**
   * @param reason - Why the registration did not happen.
   * @param at - When it was attempted.
   * @param detail - The provider's sanitised explanation, when it gave one.
   * @returns This webhook, failed — the repository stays on polling until a retry succeeds.
   */
  failed(reason: RepositoryWebhookFailureReason, at: Date, detail: string | null = null): RepositoryWebhook {
    return this.with({
      status: 'FAILED',
      providerHookId: null,
      failureReason: reason,
      failureDetail: detail,
      lastAttemptAt: at,
    });
  }

  /**
   * @param at - When the provider confirmed the hook still exists.
   * @returns This webhook with the check recorded; nothing else changes.
   */
  verified(at: Date): RepositoryWebhook {
    return this.with({ lastVerifiedAt: at });
  }

  /**
   * Makes a registration due at once — after a credential rotation, the new token may be allowed to
   * manage webhooks where the old one was not.
   *
   * @returns This webhook, pending, with no attempt on record. An active webhook is returned unchanged.
   */
  rearmed(): RepositoryWebhook {
    if (this.status === 'ACTIVE') return this;
    return this.with({ status: 'PENDING', providerHookId: null, failureReason: null, failureDetail: null, lastAttemptAt: null });
  }

  /**
   * @param at - When the verified delivery arrived.
   * @param refreshRequested - Whether it reported a push the repository's state depends on.
   * @returns This webhook with the delivery recorded.
   */
  withDelivery(at: Date, refreshRequested: boolean): RepositoryWebhook {
    return this.with({ lastDeliveryAt: at, refreshRequestedAt: refreshRequested ? at : this.refreshRequestedAt });
  }

  /**
   * @param seenAt - When a fetch found a remote change no delivery had announced.
   * @returns This webhook with the missed delivery recorded; any webhook but an active one is
   *   returned unchanged, since nothing was expected of it.
   */
  withMissedDelivery(seenAt: Date): RepositoryWebhook {
    if (this.status !== 'ACTIVE') return this;
    return this.with({ missedDeliveryAt: seenAt });
  }

  /**
   * Whether a registration should be attempted now.
   *
   * @param now - The current time.
   * @param retryIntervalMs - The least time between two failed attempts.
   * @returns True while pending, or once a failed attempt is at least `retryIntervalMs` old.
   */
  isRegistrationDue(now: Date, retryIntervalMs: number): boolean {
    if (this.status === 'PENDING') return true;
    if (this.status === 'ACTIVE') return false;
    // A hook someone deleted on the provider is replaced at once: nothing about it needs a pause.
    if (this.failureReason === 'hook_missing') return true;
    return this.lastAttemptAt === null || now.getTime() - this.lastAttemptAt.getTime() >= retryIntervalMs;
  }

  /**
   * Whether an active hook is due a check that it still exists on the provider — a hook deleted
   * there sends nothing more, and without the check the repository would silently stop getting
   * live updates while the server still believed it had them.
   *
   * @param now - The current time.
   * @param verifyIntervalMs - The least time between two checks.
   * @returns True for an active webhook last checked (or registered) at least `verifyIntervalMs` ago.
   */
  isVerificationDue(now: Date, verifyIntervalMs: number): boolean {
    if (this.status !== 'ACTIVE') return false;
    const since = this.lastVerifiedAt ?? this.lastAttemptAt;
    return since === null || now.getTime() - since.getTime() >= verifyIntervalMs;
  }

  /**
   * Whether the provider may hold a hook for this webhook: one is registered, a registration may be
   * in flight (or crashed after the provider created the hook), or a failure came back from a
   * provider call that may still have created one (a timeout, say). False only when no provider was
   * ever asked — so deleting the project has nothing to clean up on the provider.
   *
   * @returns True unless the webhook failed before any provider call.
   */
  get mayExistOnProvider(): boolean {
    if (this.status !== 'FAILED') return true;
    return !REASONS_DECIDED_BEFORE_ANY_PROVIDER_CALL.has(this.failureReason ?? 'provider_rejected');
  }

  /**
   * Whether a push asked for a refresh that no fetch has answered yet.
   *
   * @param lastFetchEnqueuedAt - When the repository's most recent fetch was enqueued, or null if never.
   * @returns True when a refresh was requested after that fetch was enqueued.
   */
  hasUnservedRefreshRequest(lastFetchEnqueuedAt: Date | null): boolean {
    if (this.refreshRequestedAt === null) return false;
    return lastFetchEnqueuedAt === null || this.refreshRequestedAt.getTime() > lastFetchEnqueuedAt.getTime();
  }

  /**
   * Whether a remote change a fetch just found should have been announced by a delivery that never
   * came: the webhook is active, and no verified delivery has arrived since the fetch before it.
   *
   * @param previousFetchAt - When the repository's previous successful fetch ran; the change
   *   happened after it.
   * @returns True when the change went unannounced.
   */
  missedChangeSince(previousFetchAt: Date): boolean {
    if (this.status !== 'ACTIVE') return false;
    return this.lastDeliveryAt === null || this.lastDeliveryAt.getTime() < previousFetchAt.getTime();
  }

  /**
   * How this repository's remote changes reach the server, why when it is polled, and whether an
   * active webhook's deliveries are known to arrive.
   *
   * @param now - The current time: a missed delivery counts only once
   *   {@link MISSED_DELIVERY_GRACE_MS} has passed without a delivery catching up.
   * @returns Webhook or polling, the polling reason and provider explanation, and the delivery state.
   */
  liveUpdateModeAt(now: Date): LiveUpdateMode {
    const lastDeliveryAt = this.lastDeliveryAt;
    if (this.status === 'ACTIVE') {
      return { mode: 'webhook', reason: null, delivery: this.deliveryAt(now), failureDetail: null, lastDeliveryAt };
    }
    const reason = this.status === 'PENDING' ? 'pending' : this.failureReason;
    return { mode: 'polling', reason, delivery: null, failureDetail: this.failureDetail, lastDeliveryAt };
  }

  private deliveryAt(now: Date): LiveUpdateDelivery {
    const missedAt = this.missedDeliveryAt;
    if (missedAt !== null) {
      const caughtUp =
        (this.lastDeliveryAt !== null && this.lastDeliveryAt.getTime() >= missedAt.getTime()) ||
        (this.lastAttemptAt !== null && this.lastAttemptAt.getTime() >= missedAt.getTime());
      if (!caughtUp && now.getTime() - missedAt.getTime() >= MISSED_DELIVERY_GRACE_MS) return 'missed';
    }
    return this.lastDeliveryAt === null ? 'awaiting_first' : 'arriving';
  }

  private with(changes: {
    status?: RepositoryWebhookStatus;
    providerHookId?: string | null;
    failureReason?: RepositoryWebhookFailureReason | null;
    failureDetail?: string | null;
    lastAttemptAt?: Date | null;
    lastDeliveryAt?: Date | null;
    refreshRequestedAt?: Date | null;
    lastVerifiedAt?: Date | null;
    missedDeliveryAt?: Date | null;
  }): RepositoryWebhook {
    return new RepositoryWebhook(
      this.id,
      this.projectId,
      this.gitRepositoryId,
      this.provider,
      changes.status ?? this.status,
      changes.providerHookId === undefined ? this.providerHookId : changes.providerHookId,
      changes.failureReason === undefined ? this.failureReason : changes.failureReason,
      changes.lastAttemptAt === undefined ? this.lastAttemptAt : changes.lastAttemptAt,
      changes.lastDeliveryAt === undefined ? this.lastDeliveryAt : changes.lastDeliveryAt,
      changes.refreshRequestedAt === undefined ? this.refreshRequestedAt : changes.refreshRequestedAt,
      changes.lastVerifiedAt === undefined ? this.lastVerifiedAt : changes.lastVerifiedAt,
      changes.failureDetail === undefined ? this.failureDetail : changes.failureDetail,
      changes.missedDeliveryAt === undefined ? this.missedDeliveryAt : changes.missedDeliveryAt,
    );
  }
}
