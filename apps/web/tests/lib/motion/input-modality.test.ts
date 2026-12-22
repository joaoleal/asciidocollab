/* @jest-environment jsdom */
import { prefersReducedMotion, trackInputModality } from '@/lib/motion/input-modality';
import { setReducedMotion } from '../../helpers/motion';

describe('trackInputModality', () => {
  test('records the keyboard on a key press and the pointer on a pointer press', () => {
    const root = document.documentElement;
    const stop = trackInputModality(root);
    globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(root.dataset.input).toBe('keyboard');
    globalThis.dispatchEvent(new Event('pointerdown'));
    expect(root.dataset.input).toBe('pointer');
    stop();
  });

  test('stops recording once stopped', () => {
    const root = document.documentElement;
    const stop = trackInputModality(root);
    globalThis.dispatchEvent(new Event('pointerdown'));
    stop();
    globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(root.dataset.input).toBe('pointer');
  });
});

describe('prefersReducedMotion', () => {
  test('follows the reduced-motion media query', () => {
    const restore = setReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    restore();
    const restoreFull = setReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    restoreFull();
  });
});
