'use client';

import type { ReactElement } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** One of the two answers a card offers. */
export interface DecisionButton {
  /** Its accessible name, which says what is answered. */
  label: string;
  /** Names the button for end-to-end tests. */
  testId: string;
  /** Whether this answer is on its way. */
  busy?: boolean;
  /** Sends the answer. */
  onClick: () => void;
}

/** Properties for {@link DecisionButtons}. */
export interface DecisionButtonsProperties {
  /** Accepting, where it is possible for this person and item. */
  accept: DecisionButton | null;
  /** Turning the item down. */
  reject: DecisionButton;
  /** Why neither can be pressed now, or false. */
  wait: string | false;
}

function decision(text: string, icon: ReactElement, { label, testId, busy = false, onClick }: DecisionButton, wait: string | false) {
  return (
    <Button size="compact" variant="outline" icon={icon} aria-label={label} busy={busy} disabledReason={busy ? false : wait} data-testid={testId} onClick={onClick}>
      {text}
    </Button>
  );
}

/**
 * The tick and the cross that answer something waiting for review. Every card uses these, with the words
 * the editor's own bar shows, so an answer looks the same wherever it is given.
 *
 * @param props - The answers offered and why they may have to wait.
 * @returns The buttons, for the row they are placed in.
 */
export function DecisionButtons({ accept, reject, wait }: DecisionButtonsProperties) {
  return (
    <>
      {accept !== null && decision('Accept', <Check />, accept, wait)}
      {decision('Reject', <X />, reject, wait)}
    </>
  );
}
