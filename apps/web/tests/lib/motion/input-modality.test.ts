/**
 * @jest-environment jsdom
 */
import { prefersReducedMotion, trackInputModality } from '@/lib/motion/input-modality';
import { setReducedMotion } from '../../helpers/motion';

describe('trackInputModality', () => {
  test('records the keyboard on a key press and the pointer on a pointer press', () => {
    const root = document.documentElement;
    const stop = trackInputModality(root);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(root.getAttribute('data-input')).toBe('keyboard');
    window.dispatchEvent(new Event('pointerdown'));
    expect(root.getAttribute('data-input')).toBe('pointer');
    stop();
  });

  test('stops recording once stopped', () => {
    const root = document.documentElement;
    const stop = trackInputModality(root);
    window.dispatchEvent(new Event('pointerdown'));
    stop();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(root.getAttribute('data-input')).toBe('pointer');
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
