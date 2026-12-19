'use client';
import type { ReactNode } from 'react';
import { SegmentedControl } from '@/components/ui/segmented-control';

/** One selectable sub-view of a panel view. */
export interface PanelViewTab<Id extends string> {
  /** The sub-view id reported to `onChange`. */
  id: Id;
  /** The user-facing label. */
  label: string;
  /** Optional test id kept stable across restyles (e2e specs select on it). */
  testId?: string;
}

interface PanelViewTabsProperties<Id extends string> {
  /** Accessible name for the tablist. */
  label: string;
  /** The ordered tabs. */
  tabs: readonly PanelViewTab<Id>[];
  /** The currently selected tab id. */
  active: Id;
  /**
   * Called with the newly selected tab id.
   *
   * @param id - The tab the user activated.
   */
  onChange: (id: Id) => void;
  /** Extra controls rendered at the right edge of the same row. */
  children?: ReactNode;
}

/**
 * The control row a panel view puts UNDER its {@link PanelViewHeader} when it has mutually exclusive
 * sub-views: an ARIA tablist of small text tabs on a bottom-bordered row, at the same type scale as
 * every other piece of panel chrome.
 *
 * The row is deliberately separate from the header rather than standing in for it — the sub-view
 * labels are long enough ("All comments & tasks") that they would crowd the title out at the panel's
 * minimum width, so the header keeps announcing the view and this row switches within it.
 *
 * @param properties - The tabs, the active id, and the change handler.
 * @returns The control row element.
 */
export function PanelViewTabs<Id extends string>({ label, tabs, active, onChange, children }: PanelViewTabsProperties<Id>) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
      <div className="min-w-0 flex-1">
        <SegmentedControl
          kind="tabs"
          layout="fill"
          label={label}
          options={tabs.map((tab) => ({ value: tab.id, label: tab.label, testId: tab.testId }))}
          value={active}
          onChange={onChange}
        />
      </div>
      {children && <div className="ml-auto flex items-center gap-0.5">{children}</div>}
    </div>
  );
}
