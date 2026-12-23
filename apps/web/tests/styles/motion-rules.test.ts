/* @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const GLOBALS = readFileSync(path.resolve(__dirname, '../../src/styles/globals.css'), 'utf8');

/** The body of the `@media (prefers-reduced-motion: reduce)` block in the global stylesheet. */
function reducedMotionBlock(): string {
  const start = GLOBALS.indexOf('@media (prefers-reduced-motion: reduce)');
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let index = GLOBALS.indexOf('{', start); index < GLOBALS.length; index++) {
    if (GLOBALS[index] === '{') depth++;
    if (GLOBALS[index] === '}' && --depth === 0) return GLOBALS.slice(start, index + 1);
  }
  throw new Error('unterminated reduced-motion block');
}

describe('global motion rules', () => {
  test('an overlay takes no time from the keyboard, and pressing a pointer in it cannot replay its entrance', () => {
    // A stand-in for the Tailwind animation utility. jsdom ignores `@layer`, so it goes unlayered and
    // first; the keyboard rule must win on specificity alone, which it also does against the real layer.
    document.head.innerHTML = `<style>.motion-overlay { animation: overlay-in 1s; }\n${GLOBALS}</style>`;
    document.body.innerHTML = '<div id="menu" class="motion-overlay" data-state="open"></div>';
    const menu = document.querySelector<HTMLElement>('#menu');
    if (menu === null) throw new Error('menu not mounted');

    document.documentElement.dataset.input = 'pointer';
    expect(getComputedStyle(menu).getPropertyValue('animation')).toBe('overlay-in 1s');

    // Cut to nothing, but still the same animation: one that went to `none` would start over, and the open
    // dialog blink, the moment the user goes from typing in it to clicking its button.
    document.documentElement.dataset.input = 'keyboard';
    expect(getComputedStyle(menu).getPropertyValue('animation-duration')).toBe('0s');
    expect(getComputedStyle(menu).getPropertyValue('animation')).not.toBe('none');

    // The same while it closes: Radix unmounts it when its exit animation ends, and one that is taken away
    // by a key pressed mid-exit never does.
    menu.dataset.state = 'closed';
    expect(getComputedStyle(menu).getPropertyValue('animation-duration')).toBe('0s');
    expect(getComputedStyle(menu).getPropertyValue('animation')).not.toBe('none');
  });

  test('Reduce Motion removes the growth but keeps fades and spinners', () => {
    const block = reducedMotionBlock();
    expect(block).toMatch(/--motion-scale-from:\s*1;/);
    expect(block).not.toMatch(/animation\s*:/);
    expect(block).not.toMatch(/animate-spin/);
  });
});
