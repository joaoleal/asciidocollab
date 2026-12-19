'use client';

import { Layers } from 'lucide-react';
import { IconButton } from '@/components/ui/button';

interface ShowIncludesControlProperties {
  /** Whether included file bodies are currently shown inline. */
  value: boolean;
  /**
   * Called when the user toggles the control.
   *
   * @param value - The new value (flipped from the current).
   */
  onChange: (value: boolean) => void;
}

/** Icon toggle in the preview header for showing/hiding included file bodies (029). */
export function ShowIncludesControl({ value, onChange }: ShowIncludesControlProperties) {
  return (
    <IconButton
      size="compact"
      label={value ? 'hide included files' : 'show included files'}
      tooltip={value ? 'Hide included files' : 'Show included files'}
      icon={<Layers />}
      pressed={value}
      data-testid="show-includes-toggle"
      onClick={() => onChange(!value)}
    />
  );
}
