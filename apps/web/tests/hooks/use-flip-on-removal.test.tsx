import { useRef } from 'react';
import { render } from '@testing-library/react';
import { useFlipOnRemoval } from '@/hooks/use-flip-on-removal';
import { placeBox, recordAnimations, setReducedMotion } from '../helpers/motion';

const HEIGHT = 50;

/**
 * Row heights by key, read each time a row is measured. A test changes one without re-rendering, as
 * a card does when it opens its own replies.
 */
let heights: Map<string, number>;

/** Lays `element`'s keyed rows out top to bottom from `heights`, measured when asked, as a browser would. */
function layOut(element: HTMLElement) {
  placeBox(element, { left: 0, top: 0, width: 100, height: 1000 });
  const rows = () => element.querySelectorAll<HTMLElement>(':scope > *');
  for (const child of rows()) {
    child.getBoundingClientRect = () => {
      let top = 0;
      for (const sibling of rows()) {
        if (sibling === child) break;
        top += heights.get(sibling.dataset.flipKey ?? '') ?? HEIGHT;
      }
      const height = heights.get(child.dataset.flipKey ?? '') ?? HEIGHT;
      return DOMRect.fromRect({ x: 0, y: top, width: 100, height });
    };
  }
}

/** Keys the hook renders; every render records what it rendered. */
let renders: string[][];

/** A list whose rows the hook decides. */
function List({ keys }: { keys: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  const shown = useFlipOnRemoval(list, keys, (key) => key);
  renders.push([...shown]);
  return (
    <div
      ref={(element) => {
        list.current = element;
        if (element !== null) layOut(element);
      }}
    >
      {shown.map((key) => (
        <div key={key} data-flip-key={key} />
      ))}
    </div>
  );
}

/** The `data-flip-key` of each animated row, in call order. */
function animatedKeys(animations: ReturnType<typeof recordAnimations>) {
  return animations.calls.map((call) => (call.element instanceof HTMLElement ? call.element.dataset.flipKey : undefined));
}

describe('useFlipOnRemoval', () => {
  let animations: ReturnType<typeof recordAnimations>;
  beforeEach(() => {
    animations = recordAnimations();
    heights = new Map();
    renders = [];
  });
  afterEach(() => animations.restore());

  test('when one row leaves, the rows after it slide up into its place on transforms only', () => {
    const { rerender, container } = render(<List keys={['a', 'b', 'c', 'd']} />);
    rerender(<List keys={['a', 'c', 'd']} />);

    expect(animatedKeys(animations)).toEqual(['c', 'd']);
    for (const call of animations.calls) {
      expect(call.keyframes).toEqual([{ transform: `translateY(${HEIGHT}px)` }, { transform: 'translateY(0)' }]);
    }
    expect(container.querySelector('[data-flip-key="b"]')).toBeNull();
  });

  test('measures where the rows are when the row leaves, not where they were at the last render', () => {
    const { rerender } = render(<List keys={['a', 'b', 'c']} />);
    heights.set('a', 200);
    rerender(<List keys={['a', 'c']} />);

    expect(animatedKeys(animations)).toEqual(['c']);
    expect(animations.calls[0].keyframes[0]).toEqual({ transform: `translateY(${HEIGHT}px)` });
  });

  test('a render that changes no key measures nothing and renders the list as given', () => {
    const { rerender } = render(<List keys={['a', 'b']} />);
    const measured = jest.fn();
    for (const row of document.querySelectorAll('[data-flip-key]')) {
      const original = row.getBoundingClientRect.bind(row);
      row.getBoundingClientRect = () => {
        measured();
        return original();
      };
    }
    renders = [];
    rerender(<List keys={['a', 'b']} />);
    expect(measured).not.toHaveBeenCalled();
    expect(renders).toEqual([['a', 'b']]);
  });

  test('renders an addition or several removals at once without moving anything', () => {
    const { rerender } = render(<List keys={['a', 'b', 'c']} />);
    rerender(<List keys={['a', 'b', 'c', 'd']} />);
    rerender(<List keys={['d']} />);
    expect(animations.calls).toHaveLength(0);
  });

  test('does not move anything under Reduce Motion', () => {
    const restore = setReducedMotion(true);
    const { rerender } = render(<List keys={['a', 'b', 'c']} />);
    rerender(<List keys={['a', 'c']} />);
    expect(animations.calls).toHaveLength(0);
    restore();
  });
});
