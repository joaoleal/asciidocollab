import { act, renderHook } from '@testing-library/react';
import { ANIMATED_CHANGE_LIMIT, CHANGE_BURST_MS, FLASH_WAIT_MS, ROW_LEAVE_MS, useTreeMotion } from '@/components/file-tree/tree-flash';
import type { FileTreeNode } from '@/components/file-tree/types';
import { recordAnimations } from '../../helpers/motion';

/** A node under `parentId`, with optional children. */
function node(id: string, parentId: string | null, children: FileTreeNode[] = []): FileTreeNode {
  return { id, name: id, type: children.length > 0 ? 'folder' : 'file', path: `/${id}`, parentId, children };
}

/** A project root holding `children`. */
function root(...children: FileTreeNode[]): FileTreeNode {
  return node('root', null, children);
}

/** Mounts the hook on `tree`, with no rows laid out. */
function mount(tree: FileTreeNode | null) {
  const container = { current: null };
  return renderHook(({ current }) => useTreeMotion(current, container), { initialProps: { current: tree } });
}

describe('useTreeMotion', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('the first tree renders without flashing anything', () => {
    const { result } = mount(root(node('a', 'root')));
    expect(result.current.motion.flashing.size).toBe(0);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a']);
  });

  test('a node that appears flashes, whoever added it; a folder added whole flashes once', () => {
    const { result, rerender } = mount(root(node('a', 'root')));
    const folder = node('chapters', 'root', [node('one', 'chapters'), node('two', 'chapters')]);
    rerender({ current: root(node('a', 'root'), node('b', 'root'), folder) });
    expect([...result.current.motion.flashing].toSorted()).toEqual(['b', 'chapters']);
  });

  test('more additions at once than the limit render without flashing', () => {
    const { result, rerender } = mount(root());
    const many = Array.from({ length: ANIMATED_CHANGE_LIMIT + 1 }, (_, index) => node(`f${index}`, 'root'));
    rerender({ current: root(...many) });
    expect(result.current.motion.flashing.size).toBe(0);
  });

  test('an upload that arrives one file per update still renders without flashing once past the limit', () => {
    const files: FileTreeNode[] = [];
    const { result, rerender } = mount(root());
    for (let index = 0; index < ANIMATED_CHANGE_LIMIT + 3; index++) {
      files.push(node(`f${index}`, 'root'));
      rerender({ current: root(...files) });
      act(() => jest.advanceTimersByTime(20));
    }
    expect(result.current.motion.flashing.size).toBe(0);

    // Once the burst is over, a single new file flashes again.
    act(() => jest.advanceTimersByTime(CHANGE_BURST_MS));
    rerender({ current: root(...files, node('later', 'root')) });
    expect([...result.current.motion.flashing]).toEqual(['later']);
  });

  test('updates that keep coming during a fade do not hold the removed row on screen', () => {
    const { result, rerender } = mount(root(node('a', 'root'), node('b', 'root')));
    rerender({ current: root(node('a', 'root')) });
    act(() => jest.advanceTimersByTime(ROW_LEAVE_MS - 50));
    rerender({ current: root(node('a', 'root'), node('c', 'root')) });
    act(() => jest.advanceTimersByTime(50));

    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a', 'c']);
  });

  test('a removed node fades out before it leaves the rendered tree', () => {
    const { result, rerender } = mount(root(node('a', 'root'), node('b', 'root')));
    rerender({ current: root(node('a', 'root')) });

    expect([...result.current.motion.leaving]).toEqual(['b']);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a', 'b']);

    act(() => jest.advanceTimersByTime(ROW_LEAVE_MS));
    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a']);
  });

  test('a second removal during a fade keeps the first row fading, and both leave together', () => {
    const { result, rerender } = mount(root(node('a', 'root'), node('b', 'root'), node('c', 'root')));
    rerender({ current: root(node('b', 'root'), node('c', 'root')) });
    act(() => jest.advanceTimersByTime(ROW_LEAVE_MS / 2));
    rerender({ current: root(node('c', 'root')) });

    expect([...result.current.motion.leaving].toSorted()).toEqual(['a', 'b']);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a', 'b', 'c']);
    act(() => jest.advanceTimersByTime(ROW_LEAVE_MS));
    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['c']);
  });

  test('a row restored during its fade stops fading', () => {
    const { result, rerender } = mount(root(node('a', 'root'), node('b', 'root')));
    rerender({ current: root(node('a', 'root')) });
    rerender({ current: root(node('a', 'root'), node('b', 'root')) });
    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.children.map((child) => child.id)).toEqual(['a', 'b']);
  });

  test('removing a folder fades its rows too, and counts as one removal', () => {
    const folder = node('chapters', 'root', Array.from({ length: ANIMATED_CHANGE_LIMIT + 3 }, (_, index) => node(`c${index}`, 'chapters')));
    const { result, rerender } = mount(root(node('a', 'root'), folder));
    rerender({ current: root(node('a', 'root')) });
    expect(result.current.motion.leaving.has('chapters')).toBe(true);
    expect(result.current.motion.leaving.has('c0')).toBe(true);
  });

  test('more removals at once than the limit render at once', () => {
    const many = Array.from({ length: ANIMATED_CHANGE_LIMIT + 1 }, (_, index) => node(`f${index}`, 'root'));
    const { result, rerender } = mount(root(...many));
    rerender({ current: root() });
    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.children).toEqual([]);
  });

  test('a different project renders at once', () => {
    const { result, rerender } = mount(root(node('a', 'root')));
    rerender({ current: node('other-root', null, [node('x', 'other-root')]) });
    expect(result.current.motion.flashing.size).toBe(0);
    expect(result.current.motion.leaving.size).toBe(0);
    expect(result.current.shownTree?.id).toBe('other-root');
  });

  test('an explicit flash, as for a rename, clears when settled or when its row never appears', () => {
    const { result } = mount(root(node('a', 'root')));
    act(() => result.current.motion.flash('a'));
    act(() => result.current.motion.flash('hidden'));
    act(() => result.current.motion.settle('a'));
    expect([...result.current.motion.flashing]).toEqual(['hidden']);
    act(() => jest.advanceTimersByTime(FLASH_WAIT_MS));
    expect(result.current.motion.flashing.size).toBe(0);
  });

  test('after a removal, the rows below slide up from where they were', () => {
    const animations = recordAnimations();
    const container = document.createElement('div');
    document.body.append(container);
    /** Renders one row per node, 30 px apart, as the tree would. */
    const layOut = (tree: FileTreeNode | null) => {
      container.replaceChildren(...(tree?.children ?? []).map((child) => {
        const row = document.createElement('div');
        row.dataset.nodeId = child.id;
        return row;
      }));
    };
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const index = this.dataset.nodeId === undefined ? 0 : [...container.children].indexOf(this);
      return DOMRect.fromRect({ x: 0, y: index * 30, width: 200, height: 30 });
    };
    try {
      const reference = { current: container };
      const { result, rerender } = renderHook(({ current }) => {
        const motion = useTreeMotion(current, reference);
        layOut(motion.shownTree);
        return motion;
      }, { initialProps: { current: root(node('a', 'root'), node('b', 'root'), node('c', 'root')) } });
      rerender({ current: root(node('a', 'root'), node('c', 'root')) });
      expect(result.current.motion.leaving.has('b')).toBe(true);
      act(() => jest.advanceTimersByTime(ROW_LEAVE_MS));

      expect(animations.calls).toHaveLength(1);
      expect(animations.calls[0].element instanceof HTMLElement ? animations.calls[0].element.dataset.nodeId : undefined).toBe('c');
      expect(animations.calls[0].keyframes[0]).toEqual({ transform: 'translateY(30px)' });
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
      animations.restore();
      container.remove();
    }
  });
});

