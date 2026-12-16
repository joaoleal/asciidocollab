'use client';

import { useState } from 'react';
import type { GitProvider } from '@asciidocollab/shared';
import { serverUrlSuggestedByRemoteUrl } from '@/lib/git/git-provider-descriptors';

/** A git form's server base URL field: its shown value and the user's edits. */
export interface ServerUrlFieldState {
  /** The value to show — what the user typed, else what the clone URL implies, else empty. */
  serverUrl: string;
  /**
   * Records the user's own text, which from then on wins over any suggestion.
   *
   * @param value - The field's new text.
   */
  setServerUrl: (value: string) => void;
}

/**
 * Holds the server base URL a self-hosted provider's connection names. Until the user edits the
 * field it shows the base the typed clone URL implies (a Data Center `/scm/` URL pre-fills its
 * server); derived on render rather than copied into state, so it tracks the URL and the provider
 * without an effect.
 *
 * @param provider - The selected provider; one that names no server gets no suggestion.
 * @param remoteUrl - The remote URL field's current text.
 * @returns The field's shown value and its setter.
 */
export function useServerUrlField(provider: GitProvider, remoteUrl: string): ServerUrlFieldState {
  const [typed, setTyped] = useState<string | null>(null);
  const serverUrl = typed ?? serverUrlSuggestedByRemoteUrl(provider, remoteUrl) ?? '';
  return { serverUrl, setServerUrl: setTyped };
}
