'use client';

import { useCallback, useState } from 'react';
import type { GitProvider, GitProviderAvailabilityDto } from '@asciidocollab/shared';
import {
  defaultTokenKind,
  detectGitProviderFromRemoteUrl,
  remoteNeedsProviderChoice,
} from '@/lib/git/git-provider-descriptors';

/** What this server says about the providers it lets a connection use; a provider left out is available. */
export type GitProviderAvailabilityMap = Readonly<Partial<Record<GitProvider, GitProviderAvailabilityDto>>>;

/** The provider and token type a git form has selected, and the ways they change. */
export interface GitProviderSelection {
  /** The provider currently selected; while {@link GitProviderSelection.providerUnchosen}, only a fallback. */
  provider: GitProvider;
  /**
   * True until a typed URL names its provider or the user picks one, and again whenever the URL moves
   * to a self-hosted server the user has not named, or names a provider this server turns off (also
   * when that answer arrives after the URL): the provider select then shows no choice, and nothing
   * may be looked up or submitted.
   */
  providerUnchosen: boolean;
  /**
   * Selects a provider the user picked themselves. From then on a typed URL no longer changes it.
   *
   * @param provider - The picked provider.
   */
  chooseProvider: (provider: GitProvider) => void;
  /**
   * Lets a typed or pasted remote URL suggest the provider: applied only while the user has not
   * picked one, only when the URL unmistakably belongs to a single provider, and never to a provider
   * this server has turned off.
   *
   * @param remoteUrl - The remote URL field's new value.
   */
  noteRemoteUrl: (remoteUrl: string) => void;
  /** The selected token type, or the empty string for a provider whose tokens all sign in alike. */
  tokenKind: string;
  /**
   * Selects the kind of token the user holds.
   *
   * @param tokenKind - One of the provider's token kinds.
   */
  chooseTokenKind: (tokenKind: string) => void;
}

/**
 * Holds a git form's provider selection, starting with none chosen (GitHub stands in until then). A pasted `bitbucket.org` URL selects
 * Bitbucket Cloud and a `/scm/` URL on another host selects Bitbucket Data Center, until the user
 * picks a provider — an explicit choice always wins over a guess. A URL on any other self-hosted
 * server selects nothing: the user must pick, since a GitLab and a GitHub Enterprise Server cannot be
 * told apart by their addresses. Every change of provider resets the
 * token type to that provider's most common one.
 *
 * @param availability - Which providers this server offers; a URL never suggests an unavailable one.
 * @returns The selection and its setters.
 */
export function useGitProviderSelection(availability: GitProviderAvailabilityMap = {}): GitProviderSelection {
  const [selection, setSelection] = useState<{ provider: GitProvider; tokenKind: string }>(() => ({
    provider: 'github',
    tokenKind: defaultTokenKind('github'),
  }));
  const [chosenExplicitly, setChosenExplicitly] = useState(false);
  // Nothing is selected until a URL names its provider or the user picks one: a preselected
  // provider could not be picked again, so a user could never confirm it for a self-hosted server.
  const [awaitingChoice, setAwaitingChoice] = useState(true);

  const select = useCallback((next: GitProvider) => {
    setSelection((current) => (current.provider === next ? current : { provider: next, tokenKind: defaultTokenKind(next) }));
  }, []);

  const chooseTokenKind = useCallback((tokenKind: string) => {
    setSelection((current) => ({ ...current, tokenKind }));
  }, []);

  const chooseProvider = useCallback(
    (picked: GitProvider) => {
      setChosenExplicitly(true);
      select(picked);
    },
    [select],
  );

  const noteRemoteUrl = useCallback(
    (remoteUrl: string) => {
      if (chosenExplicitly) return;
      const detected = detectGitProviderFromRemoteUrl(remoteUrl);
      if (detected === null) {
        // Text that is no remote URL yet leaves the selection as it was.
        if (remoteNeedsProviderChoice(remoteUrl)) setAwaitingChoice(true);
        return;
      }
      // A recognized server this one has turned off is still self-hosted: the user picks another.
      const available = availability[detected]?.available !== false;
      setAwaitingChoice(!available);
      if (available) select(detected);
    },
    [chosenExplicitly, availability, select],
  );

  // The answer about which providers this server offers can arrive after a pasted URL already named
  // one: a provider it turns off then stops counting as chosen, exactly as if the answer had come first.
  const suggestedProviderUnavailable = availability[selection.provider]?.available === false;

  return {
    provider: selection.provider,
    providerUnchosen: (awaitingChoice || suggestedProviderUnavailable) && !chosenExplicitly,
    chooseProvider,
    noteRemoteUrl,
    tokenKind: selection.tokenKind,
    chooseTokenKind,
  };
}
