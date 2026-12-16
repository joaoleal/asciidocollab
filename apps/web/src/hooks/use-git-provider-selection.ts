'use client';

import { useCallback, useState } from 'react';
import type { GitProvider } from '@asciidocollab/shared';
import { detectGitProviderFromRemoteUrl } from '@/lib/git/git-provider-descriptors';

/** The provider a git form has selected, and the two ways it changes. */
export interface GitProviderSelection {
  /** The provider currently selected. */
  provider: GitProvider;
  /**
   * Selects a provider the user picked themselves. From then on a typed URL no longer changes it.
   *
   * @param provider - The picked provider.
   */
  chooseProvider: (provider: GitProvider) => void;
  /**
   * Lets a typed or pasted remote URL suggest the provider: applied only while the user has not
   * picked one, and only when the URL unmistakably belongs to a single provider.
   *
   * @param remoteUrl - The remote URL field's new value.
   */
  noteRemoteUrl: (remoteUrl: string) => void;
}

/**
 * Holds a git form's provider selection, starting on GitHub. A pasted `bitbucket.org` URL selects
 * Bitbucket Cloud and a `/scm/` URL on another host selects Bitbucket Data Center, until the user
 * picks a provider — an explicit choice always wins over a guess.
 *
 * @returns The selection and its two setters.
 */
export function useGitProviderSelection(): GitProviderSelection {
  const [provider, setProvider] = useState<GitProvider>('github');
  const [chosenExplicitly, setChosenExplicitly] = useState(false);

  const chooseProvider = useCallback((picked: GitProvider) => {
    setChosenExplicitly(true);
    setProvider(picked);
  }, []);

  const noteRemoteUrl = useCallback(
    (remoteUrl: string) => {
      if (chosenExplicitly) return;
      const detected = detectGitProviderFromRemoteUrl(remoteUrl);
      if (detected !== null) setProvider(detected);
    },
    [chosenExplicitly],
  );

  return { provider, chooseProvider, noteRemoteUrl };
}
