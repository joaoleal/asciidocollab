'use client';

/**
 * One line in the connected repository view saying how remote changes reach this project: instantly,
 * through a push webhook the server registered on the provider, or periodically, by background
 * fetches — and, when it is the latter because the provider refused the webhook, what the token or
 * account would need for live updates, with the provider's own explanation when it gave one.
 *
 * A registered webhook is not called instant until a verified delivery has actually arrived: until
 * then it is "waiting for its first delivery". And when a fetch found a remote change no delivery
 * announced, it says updates arrive by periodic check — a webhook the provider cannot deliver to
 * (a callback URL it cannot resolve or reach) would otherwise be reported as working forever. The permission advice comes from the provider's descriptor
 * (`@/lib/git/git-provider-descriptors`), so a new provider brings its own wording.
 *
 * A repository connected through guided sign-in before that sign-in asked for webhook access holds a
 * token that cannot register one, and the token advice alone would not tell its owner what to do. So
 * when the server offers guided sign-in for the provider, a refused registration also says that
 * reconnecting through it grants the permission.
 */
import { useEffect, useState } from 'react';
import { Radio, Timer } from 'lucide-react';
import type { GitLiveUpdatesDto, GitLiveUpdatesReason, GitProvider } from '@asciidocollab/shared';
import { getGitLiveUpdates, getOAuthProviders } from '@/lib/api/git';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

/** Props for {@link GitLiveUpdatesIndicator}. */
export interface GitLiveUpdatesIndicatorProperties {
  /** The connected project whose live-update mode to show. */
  projectId: string;
  /**
   * Told whether a provider webhook is registered each time an answer says so, so the section's
   * rotate and disconnect dialogs can say what happens to it.
   *
   * @param registered - True when the answer's mode is `webhook`.
   */
  onWebhookRegisteredChange?: (registered: boolean) => void;
}

/** Why each polling reason applies, in words a project owner can act on. */
const POLLING_EXPLANATIONS: Readonly<Record<GitLiveUpdatesReason, string>> = {
  pending: 'Setting up instant updates from the provider.',
  webhooks_disabled: 'Instant updates are not enabled on this server.',
  insufficient_permission: 'The provider refused to register a webhook with this token.',
  provider_rejected: 'The provider rejected the webhook registration.',
  provider_unreachable: 'The provider could not be reached to register a webhook; it will be retried.',
  host_not_allowed: 'This server is not allowed to reach the provider’s API.',
  unsupported_remote: 'Instant updates are not available for this remote.',
  credential_missing: 'No stored credential is available to register a webhook with.',
  hook_missing: 'The webhook was deleted on the provider; it is being set up again.',
  too_many_hooks: 'The repository has too many webhooks to check for an existing one, so none was added.',
};

/**
 * Whether the server offers guided sign-in for `provider` — asked only while `wanted`, and false
 * until the answer arrives or when the read fails: the suggestion it gates is optional advice.
 */
function useGuidedSignInAvailable(provider: GitProvider | null, wanted: boolean): boolean {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!wanted || provider === null) return undefined;
    let cancelled = false;
    getOAuthProviders().then(
      (result) => {
        if (!cancelled) setAvailable(result.providers.includes(provider));
      },
      () => {
        if (!cancelled) setAvailable(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [provider, wanted]);

  return wanted && available;
}

type LoadState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'loaded'; value: GitLiveUpdatesDto };

/**
 * How often an unsettled answer is read again at first, in ms. A connection settles its webhook state
 * right away, so this mostly covers a provider that is slow to answer the registration.
 */
export const LIVE_UPDATES_PENDING_POLL_MS = 5000;

/**
 * How long an answer may stay `pending` before the indicator stops calling it "setting up" and reads
 * less often, in ms.
 */
export const LIVE_UPDATES_PENDING_PATIENCE_MS = 120_000;

/** How often an unsettled answer is read again after {@link LIVE_UPDATES_PENDING_PATIENCE_MS}, in ms. */
export const LIVE_UPDATES_PENDING_SLOW_POLL_MS = 60_000;

/** Replaces the "setting up" wording once setup has plainly not happened in the expected time. */
const OVERDUE_EXPLANATION = 'Instant updates are not set up yet.';

/** Said while a registered webhook has not yet delivered anything. */
const AWAITING_FIRST_DELIVERY =
  'Webhook registered — waiting for its first delivery. Until one arrives, remote changes are checked periodically.';

/** Said once a fetch found a remote change the webhook never delivered. */
const MISSED_DELIVERY =
  "Webhook registered, but a recent remote change arrived without its delivery, so updates arrive by periodic check. Check the webhook's recent deliveries on the provider and that it can reach this server.";

/** Whether an answer may still change on its own soon, so it is worth reading again. */
function isUnsettled(value: GitLiveUpdatesDto): boolean {
  if (value.mode === 'polling') return value.reason === 'pending';
  return value.delivery === 'awaiting_first';
}

/** The last delivery's time in the reader's locale, or null when there is none to show. */
function formatDeliveryTime(lastDeliveryAt: string | null | undefined): string | null {
  if (lastDeliveryAt === null || lastDeliveryAt === undefined) return null;
  const at = new Date(lastDeliveryAt);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleString();
}

/**
 * Reads the project's live-update mode on mount and renders it. While the answer is not settled —
 * still `pending`, or not readable — it reads again, every {@link LIVE_UPDATES_PENDING_POLL_MS} at
 * first and every {@link LIVE_UPDATES_PENDING_SLOW_POLL_MS} later, until it is: the true state
 * replaces the line on its own however long that takes. A failed first read shows an "unavailable"
 * line rather than lingering on "Checking…"; a failed re-read keeps the last answer. The information
 * is advisory, so it never blocks the rest of the section.
 */
export function GitLiveUpdatesIndicator({ projectId, onWebhookRegisteredChange }: GitLiveUpdatesIndicatorProperties) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [overdue, setOverdue] = useState(false);
  const webhookRegistered = state.kind === 'loaded' ? state.value.mode === 'webhook' : null;

  useEffect(() => {
    if (webhookRegistered !== null) onWebhookRegisteredChange?.(webhookRegistered);
  }, [webhookRegistered, onWebhookRegisteredChange]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    setState({ kind: 'loading' });
    setOverdue(false);

    const read = (first: boolean) => {
      getGitLiveUpdates(projectId).then(
        (value) => {
          if (cancelled) return;
          setState({ kind: 'loaded', value });
          if (isUnsettled(value)) scheduleNext();
        },
        () => {
          if (cancelled) return;
          if (first) setState({ kind: 'failed' });
          scheduleNext();
        },
      );
    };
    const scheduleNext = () => {
      const late = Date.now() - startedAt >= LIVE_UPDATES_PENDING_PATIENCE_MS;
      setOverdue(late);
      timer = setTimeout(() => read(false), late ? LIVE_UPDATES_PENDING_SLOW_POLL_MS : LIVE_UPDATES_PENDING_POLL_MS);
    };
    read(true);

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [projectId]);

  const loaded = state.kind === 'loaded' ? state.value : null;
  const permissionRefused = loaded?.mode === 'polling' && loaded.reason === 'insufficient_permission';
  const offerSignIn = useGuidedSignInAvailable(loaded?.provider ?? null, permissionRefused);

  if (state.kind === 'loading') {
    return <p className="text-xs text-muted-foreground">Checking how remote changes arrive…</p>;
  }
  if (state.kind === 'failed') {
    return <p className="text-xs text-muted-foreground">Live update status is unavailable.</p>;
  }

  const { mode, reason, provider, delivery, failureDetail } = state.value;
  if (mode === 'webhook') {
    if (delivery === 'awaiting_first' || delivery === 'missed') {
      return (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Timer className="h-3 w-3" aria-hidden="true" />
          {delivery === 'awaiting_first' ? AWAITING_FIRST_DELIVERY : MISSED_DELIVERY}
        </p>
      );
    }
    const lastDelivery = formatDeliveryTime(state.value.lastDeliveryAt);
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Radio className="h-3 w-3" aria-hidden="true" />
        Remote changes arrive instantly through a provider webhook.
        {lastDelivery !== null && ` Last delivery: ${lastDelivery}.`}
      </p>
    );
  }

  const overdueSetup = reason === 'pending' && overdue;
  const explanation = reason === null ? null : POLLING_EXPLANATIONS[reason];

  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p className="flex items-center gap-1">
        <Timer className="h-3 w-3" aria-hidden="true" />
        Remote changes are checked periodically. {overdueSetup ? OVERDUE_EXPLANATION : explanation}
      </p>
      {failureDetail !== null && failureDetail !== undefined && failureDetail !== '' && (
        <p>The provider said: “{failureDetail}”</p>
      )}
      {reason === 'insufficient_permission' && <p>{GIT_PROVIDER_DESCRIPTORS[provider].webhookPermissionHint}</p>}
      {offerSignIn && (
        <p>
          Connected by signing in with {GIT_PROVIDER_DESCRIPTORS[provider].label} before live updates asked for webhook
          access? Disconnect, then reconnect with {GIT_PROVIDER_DESCRIPTORS[provider].label} sign-in to grant it.
        </p>
      )}
    </div>
  );
}
