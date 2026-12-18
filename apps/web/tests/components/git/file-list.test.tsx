import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { FileList, FileListSection, FILE_ROW_HEIGHT, type FileListView } from '@/components/git/file-list';
import type { ChangeEntry, FileListEntry } from '@/components/git/pending-changes-model';

const ENTRIES: ChangeEntry[] = [
  { path: 'book/ch1/intro.adoc', kind: 'modified' },
  { path: 'book/ch2.adoc', kind: 'added' },
  { path: 'README.adoc', kind: 'deleted' },
];

/** A list with live selection state, the way a dialog holds it. */
function SelectableList({ entries = ENTRIES, view = 'tree' }: { entries?: ChangeEntry[]; view?: FileListView }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(entries.map((entry) => entry.path)));
  return (
    <>
      <FileList entries={entries} view={view} label="Changes" selection={{ selected, onChange: setSelected }} />
      <output data-testid="selected-count">{selected.size}</output>
    </>
  );
}

const tree = (name = 'Changes') => screen.getByRole('tree', { name });
const rows = () => within(tree()).getAllByRole('treeitem');
const focusedRow = () => {
  const id = tree().getAttribute('aria-activedescendant');
  return id === null ? null : document.querySelector(`[id="${id}"]`);
};

describe('FileList layout', () => {
  test('nests entries under their folders in the tree, with file icons and a status badge per entry', () => {
    render(<SelectableList />);

    expect(rows().map((row) => row.getAttribute('aria-level'))).toEqual(['1', '2', '3', '2', '1']);
    expect(within(tree()).getByTitle('Modified')).toBeInTheDocument();
    expect(within(tree()).getByTitle('Added')).toBeInTheDocument();
    expect(within(tree()).getByTitle('Deleted')).toBeInTheDocument();
  });

  test('lists every entry at one level in the flat list, by name alone', () => {
    render(<SelectableList view="list" />);

    expect(rows()).toHaveLength(3);
    expect(within(rows()[0]).getByText('intro.adoc')).toBeInTheDocument();
    expect(within(rows()[0]).queryByText('book/ch1')).not.toBeInTheDocument();
    expect(rows()[0]).toHaveAttribute('title', 'book/ch1/intro.adoc');
  });

  test('tells files of the same name apart in the flat list by the folder where they differ', () => {
    const entries: FileListEntry[] = [{ path: 'book/ch1/intro.adoc' }, { path: 'book/ch2/intro.adoc' }, { path: 'book/ch2/other.adoc' }];
    render(<FileList entries={entries} view="list" label="Changes" />);

    expect(rows().map((row) => row.textContent)).toEqual(['intro.adocch1', 'intro.adocch2', 'other.adoc']);
  });

  test('always draws its scrollbar while its rows overflow', () => {
    render(<SelectableList view="list" />);
    expect(tree()).toHaveClass('scroll-area', 'overflow-y-auto');
  });

  test('draws a whole-folder entry as one folder row that cannot be expanded', () => {
    const ignored: FileListEntry[] = [{ path: 'node_modules/', kind: 'ignored' }];
    render(<FileList entries={ignored} view="tree" label="Ignored" />);

    expect(within(tree('Ignored')).getByText('node_modules/')).toBeInTheDocument();
    expect(within(tree('Ignored')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(tree('Ignored')).getAllByRole('treeitem')).toHaveLength(1);
  });
});

/** Gives every element the height a pane of `height` px would give the list. */
function inPaneOf(height: number): void {
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
}

afterEach(() => jest.restoreAllMocks());

describe('FileList at scale', () => {
  test('mounts only a window of 10,000 rows, exactly as tall as the pane it is in', () => {
    inPaneOf(300);
    const many: ChangeEntry[] = Array.from({ length: 10_000 }, (_, index) => ({
      path: `src/file-${String(index).padStart(5, '0')}.adoc`,
      kind: 'modified',
    }));
    render(<FileList entries={many} view="list" label="Changes" />);

    expect(tree().style.height).toBe('300px');
    expect(rows().length).toBeLessThan(40);
  });

  test('has no border of its own, which would make a list that just fits scroll', () => {
    inPaneOf(3 * FILE_ROW_HEIGHT);
    render(<FileList entries={ENTRIES} view="list" label="Changes" />);

    expect(tree().style.height).toBe(`${3 * FILE_ROW_HEIGHT}px`);
    expect(tree().className).not.toMatch(/\bborder\b/);
  });
});

describe('FileList keyboard', () => {
  test('is a single tab stop: no row control is reachable by Tab', () => {
    render(<SelectableList />);

    for (const control of [...within(tree()).getAllByRole('checkbox'), ...within(tree()).getAllByRole('button')]) {
      expect(control).toHaveAttribute('tabindex', '-1');
    }
    expect(tree()).toHaveAttribute('tabindex', '0');
  });

  test('arrow keys move through the rows; Home and End jump to either end', () => {
    render(<SelectableList />);
    act(() => tree().focus());

    expect(focusedRow()).toHaveTextContent('book');
    fireEvent.keyDown(tree(), { key: 'ArrowDown' });
    expect(focusedRow()).toHaveTextContent('ch1');
    fireEvent.keyDown(tree(), { key: 'End' });
    expect(focusedRow()).toHaveTextContent('README.adoc');
    fireEvent.keyDown(tree(), { key: 'ArrowUp' });
    expect(focusedRow()).toHaveTextContent('ch2.adoc');
    fireEvent.keyDown(tree(), { key: 'Home' });
    expect(focusedRow()).toHaveTextContent('book');
  });

  test('Left collapses a folder (or goes to its parent), Right expands it', () => {
    render(<SelectableList />);
    act(() => tree().focus());

    fireEvent.keyDown(tree(), { key: 'ArrowLeft' });
    expect(rows()).toHaveLength(2);
    fireEvent.keyDown(tree(), { key: 'ArrowRight' });
    expect(rows()).toHaveLength(5);

    fireEvent.keyDown(tree(), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(), { key: 'ArrowDown' });
    expect(focusedRow()).toHaveTextContent('intro.adoc');
    fireEvent.keyDown(tree(), { key: 'ArrowLeft' });
    expect(focusedRow()).toHaveTextContent('ch1');
  });

  test('Space toggles the focused row, or every entry under a focused folder', () => {
    render(<SelectableList />);
    act(() => tree().focus());

    fireEvent.keyDown(tree(), { key: ' ' });
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1');
    fireEvent.keyDown(tree(), { key: 'End' });
    fireEvent.keyDown(tree(), { key: ' ' });
    expect(screen.getByTestId('selected-count')).toHaveTextContent('0');
  });

  test('Enter opens the focused entry', () => {
    const onActivate = jest.fn();
    render(<FileList entries={ENTRIES} view="list" label="Changes" onActivate={onActivate} />);
    act(() => tree().focus());

    fireEvent.keyDown(tree(), { key: 'ArrowDown' });
    fireEvent.keyDown(tree(), { key: 'Enter' });

    expect(onActivate).toHaveBeenCalledWith(ENTRIES[1]);
  });

  test('moving past the visible rows scrolls the list to keep the focused row in view', () => {
    inPaneOf(260);
    const many: ChangeEntry[] = Array.from({ length: 500 }, (_, index) => ({
      path: `f-${String(index).padStart(3, '0')}.adoc`,
      kind: 'modified',
    }));
    render(<FileList entries={many} view="list" label="Changes" />);
    act(() => tree().focus());

    fireEvent.keyDown(tree(), { key: 'End' });

    expect(focusedRow()).toHaveTextContent('f-499.adoc');
    expect(tree().scrollTop).toBe(500 * FILE_ROW_HEIGHT - 260);
  });
});

describe('FileList mouse', () => {
  test('clicking a row toggles its checkbox when the list has no other action', () => {
    render(<SelectableList view="list" />);

    fireEvent.click(within(rows()[2]).getByText('README.adoc'));

    expect(screen.getByRole('checkbox', { name: 'README.adoc' })).not.toBeChecked();
  });

  test('clicking a row opens it and marks it current when the list opens entries', () => {
    function Openable() {
      const [active, setActive] = useState<string | null>(null);
      return <FileList entries={ENTRIES} view="list" label="Changes" activePath={active} onActivate={(entry) => setActive(entry.path)} />;
    }
    render(<Openable />);

    fireEvent.click(screen.getByText('ch2.adoc'));

    expect(rows()[1]).toHaveAttribute('aria-current', 'true');
    expect(rows()[1]).toHaveAttribute('aria-selected', 'true');
  });

  test('keeps the current row in view, however far down the list it is', () => {
    inPaneOf(260);
    const many: ChangeEntry[] = Array.from({ length: 500 }, (_, index) => ({
      path: `f-${String(index).padStart(3, '0')}.adoc`,
      kind: 'modified',
    }));
    render(<FileList entries={many} view="list" label="Changes" activePath="f-300.adoc" />);

    expect(screen.getByText('f-300.adoc')).toBeInTheDocument();
    expect(tree().scrollTop).toBeGreaterThan(0);
  });
});

describe('FileList current row inside a collapsed folder', () => {
  test('expands the folders around the current file so it can be seen', () => {
    function Navigable() {
      const [active, setActive] = useState<string | null>(null);
      return (
        <>
          <FileList entries={ENTRIES} view="tree" label="Changes" activePath={active} onActivate={(entry) => setActive(entry.path)} />
          <button type="button" onClick={() => setActive('book/ch1/intro.adoc')}>
            jump
          </button>
        </>
      );
    }
    render(<Navigable />);

    fireEvent.click(screen.getByRole('button', { name: 'Collapse book' }));
    expect(screen.queryByText('intro.adoc')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'jump' }));

    expect(within(tree()).getByTitle('book/ch1/intro.adoc')).toHaveAttribute('aria-current', 'true');
  });
});

describe('FileListSection', () => {
  test('starts collapsed with its count in the header, and reports each opening', () => {
    const onExpandedChange = jest.fn();
    render(
      <FileListSection title="Resolved" count="3" onExpandedChange={onExpandedChange}>
        <p>inside</p>
      </FileListSection>,
    );
    const header = screen.getByRole('button', { name: 'Resolved (3)' });

    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('inside')).not.toBeInTheDocument();
    fireEvent.click(header);
    expect(screen.getByText('inside')).toBeInTheDocument();
    expect(onExpandedChange).toHaveBeenLastCalledWith(true);
  });
});

describe('FileList order', () => {
  const NUMBERED: FileListEntry[] = [
    { path: 'pages/page-1000.adoc' },
    { path: 'pages/page-10.adoc' },
    { path: 'pages/page-2.adoc' },
    { path: 'pages/page-100.adoc' },
  ];

  test('lists numbered files by number in the flat list, whatever order they arrived in', () => {
    render(<FileList entries={NUMBERED} view="list" label="Changes" />);

    expect(rows().map((row) => row.getAttribute('title'))).toEqual([
      'pages/page-2.adoc',
      'pages/page-10.adoc',
      'pages/page-100.adoc',
      'pages/page-1000.adoc',
    ]);
  });

  test('lists numbered files by number in the folder tree', () => {
    render(<FileList entries={NUMBERED} view="tree" label="Changes" />);

    expect(rows().slice(1).map((row) => row.getAttribute('title'))).toEqual([
      'pages/page-2.adoc',
      'pages/page-10.adoc',
      'pages/page-100.adoc',
      'pages/page-1000.adoc',
    ]);
  });
});
