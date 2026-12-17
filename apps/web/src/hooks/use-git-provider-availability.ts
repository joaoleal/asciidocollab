'use client';

import { useEffect, useState } from 'react';
import type { GitProvider, GitProviderAvailabilityDto } from '@asciidocollab/shared';
import { getGitProviders } from '@/lib/api/git';
import type { GitProviderAvailabilityMap } from './use-git-provider-selection';

/**
 * Reads, once per mount, which providers this server lets a connection use — so a form can show an
 * unavailable provider as such before the user types anything into it. Until the answer arrives, and
 * if it never does, every provider is offered: the server still refuses an unusable connection on
 * submit, so a failed read costs a later refusal, never a wrongly hidden provider.
 *
 * @returns Each provider's availability, keyed by provider; a provider left out is available.
 */
export function useGitProviderAvailability(): GitProviderAvailabilityMap {
  const [availability, setAvailability] = useState<GitProviderAvailabilityMap>({});

  useEffect(() => {
    let active = true;
    getGitProviders()
      .then((result) => {
        if (!active) return;
        const byProvider: Partial<Record<GitProvider, GitProviderAvailabilityDto>> = {};
        for (const entry of result.providers) byProvider[entry.provider] = entry;
        setAvailability(byProvider);
      })
      .catch(() => {
        // Keep offering every provider; see above.
      });
    return () => {
      active = false;
    };
  }, []);

  return availability;
}
