'use client';

/**
 * One line in the connected repository view saying how remote changes reach this project: instantly,
 * through a push webhook the server registered on the provider, or periodically, by background
 * fetches — and, when it is the latter because the provider refused the webhook, what the token or
 * account would need for live updates. The permission advice comes from the provider's descriptor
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

/**
 * Reads the project's live-update mode on mount and renders it. While the answer is not settled —
 * still `pending`, or not readable — it reads again, every {@link LIVE_UPDATES_PENDING_POLL_MS} at
 * first and every {@link LIVE_UPDATES_PENDING_SLOW_POLL_MS} later, until it is: the true state
 * replaces the line on its own however long that takes. A failed first read shows an "unavailable"
 * line rather than lingering on "Checking…"; a failed re-read keeps the last answer. The information
 * is advisory, so it never blocks the rest of the section.
 */
export function GitLiveUpdatesIndicator({ projectId }: GitLiveUpdatesIndicatorProperties) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [overdue, setOverdue] = useState(false);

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
          if (value.mode === 'polling' && value.reason === 'pending') scheduleNext();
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

  const { mode, reason, provider } = state.value;
  if (mode === 'webhook') {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Radio className="h-3 w-3" aria-hidden="true" />
        Remote changes arrive instantly through a provider webhook.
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
