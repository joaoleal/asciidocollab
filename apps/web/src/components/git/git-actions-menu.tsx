'use client';

import { Fragment } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** One entry of the {@link GitActionsMenu}. */
export interface GitMenuAction {
  /** Stable React key. */
  key: string;
  /** Visible text of the entry. */
  label: string;
  /**
   * The entry's accessible name when it must carry more than the visible text (e.g. a commit count),
   * matching the name the same action has as a toolbar button.
   */
  accessibleLabel?: string;
  /** Icon shown before the label. */
  icon: LucideIcon;
  /** Called when the entry is chosen. */
  onSelect: () => void;
  /** Greys the entry out; `hint` should then say why. */
  disabled?: boolean;
  /** A short second line under the label — why it is disabled, or what it will do. */
  hint?: string;
  /** Draws a separator above this entry, to group related actions. */
  separatorBefore?: boolean;
  /** Extra classes for the icon (e.g. a spin while pending). */
  iconClassName?: string;
}

/** Props for {@link GitActionsMenu}. */
export interface GitActionsMenuProperties {
  /** The entries, in display order. The menu renders nothing when there are none. */
  actions: readonly GitMenuAction[];
}

/**
 * The "Git" dropdown of the editor header's git cluster: every git action that is not the one primary
 * action shown as a button (Check for updates, History, Preview push, Discard changes, and Commit,
 * Push or Pull when another one of them is primary). Keeping them here is what lets the header fit at
 * laptop widths without clipping anything. The trigger is named "Git actions" at every width; its
 * "Git" text appears only at the widest breakpoint.
 *
 * @param props - The entries to list.
 * @returns The menu, or null when there is nothing to list.
 */
export function GitActionsMenu({ actions }: GitActionsMenuProperties): React.JSX.Element | null {
  if (actions.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0 gap-1 px-2"
          aria-label="Git actions"
          title="Git actions"
        >
          <span className="hidden 2xl:inline">Git</span>
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[14rem]">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <Fragment key={action.key}>
              {action.separatorBefore && <DropdownMenuSeparator />}
              <DropdownMenuItem
                disabled={action.disabled}
                onSelect={action.onSelect}
                aria-label={action.accessibleLabel ?? action.label}
                className="flex items-start gap-2"
              >
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${action.iconClassName ?? ''}`} aria-hidden="true" />
                <span className="flex flex-col">
                  <span>{action.label}</span>
                  {action.hint && <span className="text-xs text-muted-foreground">{action.hint}</span>}
                </span>
              </DropdownMenuItem>
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
