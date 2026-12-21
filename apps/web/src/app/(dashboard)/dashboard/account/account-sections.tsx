'use client';

import { useState, type ReactNode } from 'react';
import { SectionNav } from '@/components/settings/section-nav';
import { ACCOUNT_SECTIONS, type AccountSectionId } from './account-section-registry';

/** Props of the account page's sectioned body. */
interface AccountSectionsProperties {
  /** The section `?section=` asked for. */
  initial: AccountSectionId;
  /** Each section's content, rendered only while it is the one selected. */
  panels: Readonly<Record<AccountSectionId, ReactNode>>;
}

/**
 * The account page's navigation and its selected section.
 *
 * A change rewrites `?section=` in place through the history API, which the App Router observes, so a
 * section can be linked to without a server round trip; the account sections hold no draft that a
 * change could lose, so no prompt is needed before it.
 */
export function AccountSections({ initial, panels }: AccountSectionsProperties) {
  const [current, setCurrent] = useState<AccountSectionId>(initial);

  function select(id: AccountSectionId) {
    setCurrent(id);
    const url = new URL(globalThis.location.href);
    url.searchParams.set('section', id);
    url.searchParams.delete('confirmed');
    globalThis.history.replaceState(null, '', url.toString());
  }

  return (
    <div className="flex flex-col gap-6 sm:flex-row">
      <SectionNav sections={ACCOUNT_SECTIONS} current={current} label="Account sections" basePath="/dashboard/account" onSelect={select} />
      <div className="min-w-0 flex-1 space-y-6">{panels[current]}</div>
    </div>
  );
}
