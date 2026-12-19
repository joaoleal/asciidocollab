import { fireEvent, render, screen } from '@testing-library/react';
import { Text } from '@codemirror/state';
import { drawConnectorGutter, MergeConnectorGutter, type ConnectorHunk } from '@/components/git/merge-connector-gutter';
import type { ConnectorPane } from '@/lib/codemirror/merge-connectors';

/** A pane of 20-px lines whose document starts `documentTop` px down the screen. */
function fakePane(lines: number, documentTop: number): ConnectorPane {
  const doc = Text.of(Array.from({ length: lines }, (_, index) => `line ${index + 1}`));
  return {
    state: { doc },
    documentTop,
    lineBlockAt(position: number) {
      const top = (doc.lineAt(position).number - 1) * 20;
      return { top, bottom: top + 20 };
    },
  };
}

const HUNKS: ConnectorHunk[] = [
  { index: 0, conflictNumber: 1, tone: 0, active: true, unresolved: true },
  { index: 1, conflictNumber: 2, tone: 1, active: false, unresolved: true },
  { index: 2, conflictNumber: null, tone: null, active: false, unresolved: false },
];

function renderGutter(side: 'left' | 'right' = 'left') {
  const onActivate = jest.fn();
  const onTake = jest.fn();
  render(
    <MergeConnectorGutter
      side={side}
      hunks={HUNKS}
      take={{ sideName: 'yours', sideHeading: 'Yours — main', onTake }}
      containerRef={null}
      onActivate={onActivate}
    />,
  );
  const element = screen.getByTestId(`merge-connectors-${side}`);
  element.getBoundingClientRect = () => new DOMRect(0, 100, 24, 200);
  return { element, onActivate, onTake };
}

describe('MergeConnectorGutter', () => {
  it('offers an arrow only for conflicts still undecided, named after the side it takes', async () => {
    const { onTake } = renderGutter();
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Use yours for conflict 1',
      'Use yours for conflict 2',
    ]);
    const second = screen.getByRole('button', { name: 'Use yours for conflict 2' });
    fireEvent.keyDown(second, { key: 'Tab' });
    fireEvent.focus(second);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Use Yours — main (left pane) for conflict 2');
    fireEvent.click(second);
    expect(onTake).toHaveBeenCalledWith(1);
  });

  it('colours each ribbon from its conflict token, and a merged change from the info token', () => {
    const { element } = renderGutter();
    const paths = element.querySelectorAll('path[data-hunk]');
    expect(paths[0].getAttribute('style')).toContain('var(--syntax-link)');
    expect(paths[1].getAttribute('style')).toContain('var(--syntax-keyword)');
    expect(paths[2].getAttribute('style')).toContain('var(--info)');
  });
});

describe('MergeConnectorGutter between two versions of a file', () => {
  it('joins removed red to added green, with nothing to take', () => {
    const plain = { conflictNumber: null, active: false, unresolved: false };
    render(
      <MergeConnectorGutter
        side="left"
        hunks={[
          { index: 0, tone: 'changed', ...plain },
          { index: 1, tone: 'removed', ...plain },
          { index: 2, tone: 'added', ...plain },
        ]}
        containerRef={null}
      />,
    );

    const element = screen.getByTestId('merge-connectors-left');
    const [changed, removed, added] = element.querySelectorAll('path[data-hunk]');
    const stops = [...element.querySelectorAll('linearGradient')].map((fade) =>
      [...fade.querySelectorAll('stop')].map((stop) => stop.getAttribute('style')),
    );
    for (const [from, to] of stops) {
      expect(from).toContain('--diff-removed');
      expect(to).toContain('--diff-added');
    }
    expect(changed.getAttribute('style')).toContain('url(#');
    expect(removed.getAttribute('style')).toContain('var(--diff-removed)');
    expect(added.getAttribute('style')).toContain('var(--diff-added)');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('drawConnectorGutter', () => {
  it('draws each region in view, skips one scrolled out of the gutter, and levels each arrow with its outer region', () => {
    const { element } = renderGutter('left');
    // The left pane has scrolled 40 px; the result has not. Region 1 sits far below the gutter.
    const left = fakePane(40, 60);
    const right = fakePane(40, 100);
    const regions = [
      { left: { from: left.state.doc.line(3).from, to: left.state.doc.line(4).from }, right: { from: 0, to: right.state.doc.line(2).from } },
      { left: { from: left.state.doc.line(30).from, to: left.state.doc.line(31).from }, right: { from: right.state.doc.line(30).from, to: right.state.doc.line(31).from } },
      { left: { from: left.state.doc.line(5).from, to: left.state.doc.line(5).from }, right: { from: right.state.doc.line(5).from, to: right.state.doc.line(6).from } },
    ];

    drawConnectorGutter(element, 'left', left, right, (index) => regions[index]);

    const paths = element.querySelectorAll('path[data-hunk]');
    // Region 0: left lines 3 (top 40−40 = 0 … 20), right line 1 (0 … 20).
    expect(paths[0].getAttribute('d')).toBe('M0 0C12 0 12 0 24 0L24 20C12 20 12 20 0 20Z');
    expect(paths[1].getAttribute('d')).toBe('');
    expect(paths[2].getAttribute('d')).toMatch(/^M0 /);

    const [first, second] = element.querySelectorAll<HTMLElement>('[data-hunk-action]');
    expect(first.style.transform).toBe('translateY(1px)');
    expect(first.style.visibility).toBe('visible');
    expect(second.style.visibility).toBe('hidden');
  });

  it('leaves a ribbon undrawn when its region no longer exists', () => {
    const { element } = renderGutter('right');
    drawConnectorGutter(element, 'right', fakePane(5, 100), fakePane(5, 100), () => undefined);
    for (const path of element.querySelectorAll('path[data-hunk]')) expect(path.getAttribute('d')).toBe('');
  });
});
