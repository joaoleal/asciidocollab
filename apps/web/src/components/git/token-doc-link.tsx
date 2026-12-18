/**
 * A per-provider "where do I get this?" link shown under the Access token field in the git
 * connect/initialize/import dialogs. The remote URL and token are the two things a person has to
 * supply by hand, and the token is the one they most often don't know how to create — so this points
 * straight at the selected provider's official page for generating the exact credential this form
 * asks for. Keyed off the same `provider` the picker already drives, so it follows the
 * selection with no extra state; until a provider is picked there is no guide to name, so it asks
 * for one instead of pointing at a provider the user may not use. The guide each provider points at lives in its descriptor
 * (`@/lib/git/git-provider-descriptors`).
 */
import { ExternalLink } from 'lucide-react';
import type { GitProvider } from '@asciidocollab/shared';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

/** Props for {@link TokenDocLink}. */
export interface TokenDocLinkProperties {
  /** The currently selected provider, whose token guide the link points to; null while none is chosen. */
  provider: GitProvider | null;
}

/**
 * The helper line under the Access token input. Opens the provider's guide in a new tab — the visible
 * external-link glyph plus a screen-reader-only "opens in a new tab" spell that out, and
 * `rel="noopener noreferrer"` keeps the opened page from reaching back through `window.opener`.
 */
export function TokenDocLink({ provider }: TokenDocLinkProperties) {
  if (provider === null) {
    return <p className="text-xs text-muted-foreground">Need a token? Choose a provider first to see how to create one.</p>;
  }
  const { href, label } = GIT_PROVIDER_DESCRIPTORS[provider].tokenGuide;
  return (
    <p className="text-xs text-muted-foreground">
      Need a token?{' '}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 rounded-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
      >
        Read {label}
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    </p>
  );
}
