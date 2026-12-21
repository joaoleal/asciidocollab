/**
 * @file The account page's section registry. It stays out of the client module that renders the
 * sections because the server page resolves `?section=` before rendering, and the server cannot call
 * what a client module exports.
 */
import type { NavigableSection } from '@/components/settings/section-nav';

/** The account page's sections, in the order the navigation lists them. */
export const ACCOUNT_SECTIONS = [
  { id: 'profile', label: 'Profile' },
  { id: 'password', label: 'Password' },
  { id: 'email', label: 'Email' },
  { id: 'agents', label: 'Connected agents' },
] as const satisfies readonly NavigableSection<string>[];

/** One of the account page's section ids. */
export type AccountSectionId = (typeof ACCOUNT_SECTIONS)[number]['id'];

/**
 * Reads `?section=` into a known section, falling back to the profile for anything else.
 *
 * @param requested - The query value, if any.
 * @returns The section to show.
 */
export function resolveAccountSection(requested: string | undefined): AccountSectionId {
  return ACCOUNT_SECTIONS.find((section) => section.id === requested)?.id ?? 'profile';
}
