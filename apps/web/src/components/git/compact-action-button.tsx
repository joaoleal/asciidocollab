'use client';

import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Props for {@link CompactActionButton}. */
export interface CompactActionButtonProperties {
  /** Icon shown at every width — the whole button below the widest breakpoint. */
  icon: LucideIcon;
  /** Visible text, shown beside the icon only at the widest breakpoint. */
  label: string;
  /**
   * The button's accessible name and tooltip. Defaults to `label`; pass it when the name carries more
   * than the visible text (e.g. a commit count), or must stay stable while `label` changes (pending).
   */
  accessibleLabel?: string;
  /** Called when the button is activated. */
  onClick?: () => void;
  /** Disables the button (e.g. while its action is in flight). */
  disabled?: boolean;
  /** Visual style; the header's git actions are outlined unless they demand attention. */
  variant?: 'outline' | 'destructive' | 'ghost';
  /** Extra classes for the icon (e.g. a spin while pending). */
  iconClassName?: string;
  /** Tooltip text when it should say more than the name (e.g. why the button is disabled). */
  tooltip?: string;
}

/**
 * A header toolbar button that collapses to its icon below the `2xl` breakpoint, so a crowded editor
 * header (git actions, exports, Settings, Members) still fits at common laptop widths. The accessible
 * name never depends on the breakpoint: it is always set explicitly, and doubles as the tooltip that
 * replaces the hidden text.
 *
 * @param props - The icon, label, accessible name and click handler.
 * @returns The rendered button.
 */
export function CompactActionButton({
  icon: Icon,
  label,
  accessibleLabel,
  onClick,
  disabled,
  variant = 'outline',
  iconClassName = '',
  tooltip,
}: CompactActionButtonProperties): React.JSX.Element {
  const name = accessibleLabel ?? label;
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      className="shrink-0 px-2 2xl:px-3"
      onClick={onClick}
      disabled={disabled}
      aria-label={name}
      title={tooltip ?? name}
    >
      <Icon className={`h-4 w-4 2xl:mr-2 ${iconClassName}`} aria-hidden="true" />
      <span className="hidden 2xl:inline">{label}</span>
    </Button>
  );
}
