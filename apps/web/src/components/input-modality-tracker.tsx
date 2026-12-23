'use client';

import { useEffect } from 'react';
import { trackInputModality } from '@/lib/motion/input-modality';

/**
 * Keeps `<html data-input>` naming the input the user last acted with, so overlays opened from the
 * keyboard skip their animation. Renders nothing; mount it once at the root.
 *
 * @returns Nothing.
 */
export function InputModalityTracker(): null {
  useEffect(() => trackInputModality(document.documentElement), []);
  return null;
}
