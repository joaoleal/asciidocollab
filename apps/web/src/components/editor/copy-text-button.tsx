'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';

interface CopyTextButtonProperties {
  /** Reads the text at the moment it is copied. */
  getText: () => string;
}

/** Puts a text on the clipboard and says whether that worked, for text that has nowhere else to go. */
export function CopyTextButton({ getText }: CopyTextButtonProperties) {
  const [outcome, setOutcome] = useState<'idle' | 'copied' | 'failed'>('idle');
  const labels = { idle: 'Copy text', copied: 'Copied', failed: 'Copying failed, try again' };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText());
      setOutcome('copied');
    } catch {
      setOutcome('failed');
    }
  };

  return <Button size="compact" variant="outline" onClick={() => void copy()}>{labels[outcome]}</Button>;
}
