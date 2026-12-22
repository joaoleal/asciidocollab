import { useRef } from 'react';
import { render } from '@testing-library/react';
import { useFlipOnRemoval } from '@/hooks/use-flip-on-removal';
import { placeBox, recordAnimations, setReducedMotion } from '../helpers/motion';

const HEIGHT = 50;

/** A list of 50 px rows; each render lays the rows out in order, as a browser would. */
function List({ keys }: { keys: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  useFlipOnRemoval(list, keys);
  return (
    <div
      ref={(element) => {
        list.current = element;
        if (element === null) return;
        placeBox(element, { left: 0, top: 0, width: 100, height: HEIGHT * keys.length });
        for (const [index, child] of [...element.children].entries()) {
          placeBox(child, { left: 0, top: index * HEIGHT, width: 100, height: HEIGHT });
        }
      }}
    >
      {keys.map((key) => (
        <div key={key} data-flip-key={key} />
      ))}
    </div>
  );
}

describe('useFlipOnRemoval', () => {
  let animations: ReturnType<typeof recordAnimations>;
  beforeEach(() => {
    animations = recordAnimations();
  });
  afterEach(() => animations.restore());

  test('when one row leaves, the rows after it slide up into its place on transforms only', () => {
    const { rerender, container } = render(<List keys={['a', 'b', 'c', 'd']} />);
    rerender(<List keys={['a', 'c', 'd']} />);

    expect(animations.calls.map((call) => (call.element instanceof HTMLElement ? call.element.dataset.flipKey : undefined))).toEqual(['c', 'd']);
    for (const call of animations.calls) {
      expect(call.keyframes).toEqual([{ transform: `translateY(${HEIGHT}px)` }, { transform: 'translateY(0)' }]);
    }
    expect(container.querySelector('[data-flip-key="a"]')).not.toBeNull();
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
