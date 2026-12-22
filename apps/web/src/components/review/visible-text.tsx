'use client';

import { Fragment } from 'react';
import { INVISIBLE_CHAR_CLASS, splitInvisible } from '@/lib/codemirror/invisible-char-marks';

/**
 * Shows untrusted text as it is, with characters nobody can see drawn by name.
 *
 * @param props - What to draw.
 * @param props.text - The characters to show; never read as HTML.
 * @returns Plain runs, with a named mark for each invisible character.
 */
export function VisibleText({ text }: { text: string }) {
  return splitInvisible(text).map(({ text: characters, mark }, index) =>
    mark === null ? (
      <Fragment key={index}>{characters}</Fragment>
    ) : (
      <span key={index} role="img" aria-label={mark.title} title={mark.title} className={INVISIBLE_CHAR_CLASS}>
        {mark.label}
      </span>
    ),
  );
}
