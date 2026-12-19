/**
 * The unmodified Simple Icons brand mark for each `GitProvider`, rendered monochrome via
 * `fill="currentColor"` so it inherits the surrounding button/label color (and flips with it on
 * selected/unselected state) instead of sitting as a fixed full-color logo. Path data is copied
 * verbatim from https://github.com/simple-icons/simple-icons (`icons/{github,gitlab,bitbucket}.svg`)
 * and held in each provider's descriptor; Bitbucket Data Center shares the Bitbucket mark.
 */
import type { GitProvider } from '@asciidocollab/shared';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

/** Props for {@link ProviderIcon}. */
export interface ProviderIconProperties {
  /** Which brand mark to render. */
  provider: GitProvider;
  /** Sizing/spacing classes for the `<svg>`; defaults to matching the surrounding `text-sm` label. */
  className?: string;
}

/**
 * A single provider's brand glyph as inline SVG. Always `aria-hidden` — the visible text label
 * next to it (the descriptor's `label`, shown by the provider picker) carries the accessible
 * name, so the mark is decorative and needs no `<title>` or alt text of its own.
 */
export function ProviderIcon({ provider, className = 'h-4 w-4' }: ProviderIconProperties) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d={GIT_PROVIDER_DESCRIPTORS[provider].iconPath} />
    </svg>
  );
}
