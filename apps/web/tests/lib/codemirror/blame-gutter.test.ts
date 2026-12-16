/* @jest-environment jsdom */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  blameAuthorStyle,
  blameExtension,
  blameLinesField,
  blameTooltip,
  formatBlameDate,
  setBlameCommitOpenerEffect,
  setBlameLinesEffect,
  type BlameCommitReference,
  type BlameLineInfo,
} from '@/lib/codemirror/blame-gutter';

describe('formatBlameDate', () => {
  test('reduces an ISO 8601 timestamp to its calendar-date portion', () => {
    expect(formatBlameDate('2026-08-24T10:15:00.000Z')).toBe('2026-08-24');
  });

  test('handles a bare date with no time component', () => {
    expect(formatBlameDate('2026-01-02')).toBe('2026-01-02');
  });

  test('returns an empty string for an unparseable value', () => {
    expect(formatBlameDate('not-a-date')).toBe('');
  });
});

describe('blameAuthorStyle', () => {
  test('returns a distinct style for a known vs. unknown author', () => {
    expect(blameAuthorStyle(true).className).not.toBe(blameAuthorStyle(false).className);
  });

  test('never returns a hardcoded hex or rgb color', () => {
    for (const hasAuthor of [true, false]) {
      const { className } = blameAuthorStyle(hasAuthor);
      expect(className).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(className).not.toMatch(/rgb\(/);
    }
  });
});

describe('blameTooltip', () => {
  test('joins author, date, short hash, and message with a middot separator', () => {
    expect(blameTooltip('Ada Lovelace', '2026-08-24', 'abc1234def', 'Fix the intro')).toBe(
      'Ada Lovelace · 2026-08-24 · abc1234 · Fix the intro',
    );
  });

  test('omits the message segment when the commit summary is empty', () => {
    expect(blameTooltip('Ada Lovelace', '2026-08-24', 'abc1234def', '')).toBe('Ada Lovelace · 2026-08-24 · abc1234');
  });
});

/** One line's blame info, with every field defaulted so a test states only what it cares about. */
function lineInfo(overrides: Partial<BlameLineInfo> = {}): BlameLineInfo {
  return {
    authorLabel: 'Ada Lovelace',
    hasAuthor: true,
    dateLabel: '2026-08-24',
    message: 'Fix the intro',
    tooltip: 'Ada Lovelace · 2026-08-24 · abc1234 · Fix the intro',
    ...overrides,
  };
}

/**
 * Mounts the field-backed blame extension and pushes an initial per-line map (or null) via the
 * out-of-band effect, mirroring how the live editor feeds the gutter.
 */
function mount(document_: string, lines: Map<number, BlameLineInfo> | null) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    state: EditorState.create({ doc: document_, extensions: [blameExtension()] }),
    parent,
  });
  view.dispatch({ effects: setBlameLinesEffect.of(lines) });
  return { view, parent };
}

function markers(view: EditorView): HTMLElement[] {
  return [...view.dom.querySelectorAll<HTMLElement>('.cm-blame-gutter .cm-gutterElement')];
}

/**
 * The blame map as the field holds it after an edit, keyed by CURRENT line number. Read directly
 * because that keying is the defect: the rendered cells look identical whether a marker sits on the
 * line it describes or on the one above it, so only the keys distinguish carried blame from stale.
 */
function carriedLines(view: EditorView): Map<number, BlameLineInfo> {
  const lines = view.state.field(blameLinesField);
  if (!lines) throw new Error('expected the blame field to hold a map');
  return lines;
}

/** Builds a per-line map from a callback, for the common one-marker-per-line cases. */
function linesFrom(count: number, build: (lineNumber: number) => BlameLineInfo | null): Map<number, BlameLineInfo> {
  const map = new Map<number, BlameLineInfo>();
  for (let lineNumber = 1; lineNumber <= count; lineNumber++) {
    const info = build(lineNumber);
    if (info) map.set(lineNumber, info);
  }
  return map;
}

describe('blameGutter', () => {
  test('renders no marker content while the backing field holds no blame map', () => {
    const { view, parent } = mount('first line\nsecond line', null);
    expect(markers(view)).toHaveLength(0);
    view.destroy();
    parent.remove();
  });

  test('renders the author label, date, and tooltip (incl. commit message) for each blamed line', () => {
    const { view, parent } = mount(
      'first line\nsecond line',
      linesFrom(2, (lineNumber) =>
        lineInfo({
          authorLabel: `Author ${lineNumber}`,
          dateLabel: `2026-08-0${lineNumber}`,
          message: `Commit ${lineNumber}`,
          tooltip: `Author ${lineNumber} · 2026-08-0${lineNumber} · abc1234 · Commit ${lineNumber}`,
        }),
      ),
    );

    const cells = markers(view);
    expect(cells[0]).toHaveTextContent('Author 1');
    expect(cells[0]).toHaveTextContent('2026-08-01');
    expect(cells[0].querySelector('span')?.title).toBe('Author 1 · 2026-08-01 · abc1234 · Commit 1');
    expect(cells[1]).toHaveTextContent('Author 2');

    view.destroy();
    parent.remove();
  });

  test('renders no marker content for a line it has no blame for', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, (lineNumber) => (lineNumber === 1 ? lineInfo() : null)));

    const cells = markers(view);
    expect(cells).toHaveLength(1);
    expect(cells[0]).toHaveTextContent('Ada Lovelace');

    view.destroy();
    parent.remove();
  });

  test('styles a resolved author differently from an unresolved one', () => {
    const { view, parent } = mount(
      'first line\nsecond line',
      linesFrom(2, (lineNumber) =>
        lineNumber === 1 ? lineInfo() : lineInfo({ authorLabel: 'Unknown author', hasAuthor: false }),
      ),
    );

    const cells = markers(view);
    expect(cells[0].querySelector('span')?.className).toContain('text-foreground');
    expect(cells[1].querySelector('span')?.className).toContain('italic');

    view.destroy();
    parent.remove();
  });

  test('toggling blame off (a null map) clears every marker live', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, () => lineInfo()));
    expect(markers(view)).toHaveLength(2);

    view.dispatch({ effects: setBlameLinesEffect.of(null) });

    expect(markers(view)).toHaveLength(0);

    view.destroy();
    parent.remove();
  });

  test('replacing the map (a file switch / refetch) rerenders the markers from the new data', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, () => lineInfo({ authorLabel: 'Ada Lovelace' })));
    expect(markers(view)[0]).toHaveTextContent('Ada Lovelace');

    view.dispatch({ effects: setBlameLinesEffect.of(linesFrom(2, () => lineInfo({ authorLabel: 'Grace Hopper' }))) });

    expect(markers(view)[0]).toHaveTextContent('Grace Hopper');

    view.destroy();
    parent.remove();
  });

  test('leaves a line marker in place when an edit elsewhere leaves its blame info unchanged', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, () => lineInfo()));
    const before = markers(view)[0].firstElementChild;

    // An edit confined to line 2 says nothing about line 1, whose marker must not even be rebuilt.
    view.dispatch({ changes: { from: 15, insert: 'x' } });

    expect(markers(view)[0].firstElementChild).toBe(before);
    expect(markers(view)[0]).toHaveTextContent('Ada Lovelace');

    view.destroy();
    parent.remove();
  });

  test('drops a line’s blame once an edit rewrites it rather than crediting the old author', () => {
    const { view, parent } = mount(
      'first line\nsecond line',
      linesFrom(2, (lineNumber) => lineInfo({ authorLabel: `Author ${lineNumber}` })),
    );

    // Typing at the head of line 1: its text is no longer what the recorded commit wrote.
    view.dispatch({ changes: { from: 0, insert: 'x' } });

    expect(carriedLines(view).get(1)).toBeUndefined();
    const cells = markers(view);
    // The only surviving marker is line 2's, still showing line 2's own author.
    expect(cells).toHaveLength(1);
    expect(cells[0]).toHaveTextContent('Author 2');
    expect(cells[0]).not.toHaveTextContent('Author 1');

    view.destroy();
    parent.remove();
  });

  test('moves each line’s blame down with its text when an inserted line shifts the file', () => {
    const { view, parent } = mount(
      'first line\nsecond line\nthird line',
      linesFrom(3, (lineNumber) =>
        lineInfo({
          authorLabel: `Author ${lineNumber}`,
          dateLabel: `2026-08-0${lineNumber}`,
          tooltip: `Author ${lineNumber} · 2026-08-0${lineNumber} · abc1234 · Commit ${lineNumber}`,
        }),
      ),
    );

    // The reported reproduction: Return at the very top of the file. Every line below moves down one,
    // and the map used to stay put — so line 2 wore line 1's author for the rest of the session.
    view.dispatch({ changes: { from: 0, insert: '\n' } });

    const carried = carriedLines(view);
    // The new blank line 1 has no author; the three moved lines each still carry their own.
    expect([...carried.keys()]).toEqual([2, 3, 4]);
    expect(carried.get(2)?.authorLabel).toBe('Author 1');
    expect(carried.get(3)?.authorLabel).toBe('Author 2');
    expect(carried.get(4)?.tooltip).toBe('Author 3 · 2026-08-03 · abc1234 · Commit 3');
    expect(markers(view)[0]).toHaveTextContent('Author 1');

    view.destroy();
    parent.remove();
  });

  test('deleting a line does not slide the line below it onto the deleted line’s blame', () => {
    const { view, parent } = mount(
      'first line\nsecond line\nthird line',
      linesFrom(3, (lineNumber) => lineInfo({ authorLabel: `Author ${lineNumber}` })),
    );

    // Remove line 2 entirely, trailing newline included: line 3's text becomes line 2.
    view.dispatch({ changes: { from: 11, to: 23 } });

    const carried = carriedLines(view);
    expect([...carried.keys()]).toEqual([1, 2]);
    expect(carried.get(1)?.authorLabel).toBe('Author 1');
    // Line 2 is now the untouched third line, so it keeps ITS author — not the deleted line's.
    expect(carried.get(2)?.authorLabel).toBe('Author 3');

    view.destroy();
    parent.remove();
  });

  test('a map delivered with an edit is used as-is, not reconciled against that same edit', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, () => lineInfo({ authorLabel: 'Ada Lovelace' })));

    // A refetch that lands in the same transaction as a change was computed for the NEW text.
    view.dispatch({
      changes: { from: 0, insert: 'x' },
      effects: setBlameLinesEffect.of(linesFrom(2, () => lineInfo({ authorLabel: 'Grace Hopper' }))),
    });

    const cells = markers(view);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toHaveTextContent('Grace Hopper');

    view.destroy();
    parent.remove();
  });
});

describe('opening a blamed commit from the gutter', () => {
  const COMMIT: BlameCommitReference = {
    hash: 'abc1234def5678abc1234def5678abc1234def56',
    message: 'Fix the intro',
    authoredAt: '2026-08-24T10:00:00.000Z',
    authorName: 'Ada',
    lineNumber: 2,
    lineText: 'second line',
  };

  test('clicking a line that carries its commit hands that commit to the opener', () => {
    const { view, parent } = mount('first line\nsecond line', linesFrom(2, () => lineInfo({ commit: COMMIT })));
    const opened: BlameCommitReference[] = [];
    view.dispatch({ effects: setBlameCommitOpenerEffect.of((commit) => opened.push(commit)) });

    const cell = markers(view)[1].querySelector<HTMLElement>('[role="button"]');
    expect(cell?.getAttribute('aria-label')).toBe('Open commit abc1234 by Ada Lovelace');
    cell?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(opened).toEqual([COMMIT]);
    view.destroy();
    parent.remove();
  });

  test('a line with no commit is not offered as a link, and clicking with no opener installed does nothing', () => {
    const { view, parent } = mount('first line', linesFrom(1, () => lineInfo()));
    expect(markers(view)[0].querySelector('[role="button"]')).toBeNull();
    view.destroy();
    parent.remove();

    const second = mount('first line', linesFrom(1, () => lineInfo({ commit: COMMIT })));
    const cell = markers(second.view)[0].querySelector<HTMLElement>('[role="button"]');
    // Clicking with no opener installed is a harmless no-op.
    expect(() => cell?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))).not.toThrow();
    second.view.destroy();
    second.parent.remove();
  });
});
