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
 * Reads the project's live-update mode once on mount and renders it. A failed read shows an
 * "unavailable" line rather than lingering on "Checking…": the information is advisory, so it never
 * blocks the rest of the section.
 */
export function GitLiveUpdatesIndicator({ projectId }: GitLiveUpdatesIndicatorProperties) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    getGitLiveUpdates(projectId).then(
      (value) => {
        if (!cancelled) setState({ kind: 'loaded', value });
      },
      () => {
        if (!cancelled) setState({ kind: 'failed' });
      },
    );
    return () => {
      cancelled = true;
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

  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p className="flex items-center gap-1">
        <Timer className="h-3 w-3" aria-hidden="true" />
        Remote changes are checked periodically. {reason === null ? null : POLLING_EXPLANATIONS[reason]}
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
