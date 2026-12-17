import type { ReactElement } from 'react';
import { IconButton } from '@/components/ui/button';

interface EditorToolbarButtonProperties {
  icon: ReactElement;
  label: string;
  shortcut: string;
  onClick: () => void;
  /** Why the button cannot be used right now; disables it and shows as its tooltip. */
  disabledReason?: string | false;
  /**
   * When set, marks the button as a disclosure trigger: reflects the open state via
   * `aria-expanded` and applies the active (pressed) affordance while true.
   */
  active?: boolean;
}

/** Icon button of the editor toolbar; its tooltip shows the label and the shortcut. */
export function EditorToolbarButton({ icon, label, shortcut, onClick, disabledReason, active }: EditorToolbarButtonProperties) {
  return (
    <IconButton
      size="toolbar"
      label={label}
      tooltip={shortcut ? `${label}  ${shortcut}` : label}
      icon={icon}
      onClick={onClick}
      disabledReason={disabledReason}
      aria-expanded={active}
    />
  );
}
