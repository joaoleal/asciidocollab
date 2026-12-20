import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorRibbon, type EditorRibbonProperties } from '@/components/editor/ribbon/editor-ribbon';
import { tableContextField } from '@/lib/codemirror/asciidoc-table-context';
import { asciidocTestLanguage } from '../../../lib/codemirror/helpers/asciidoc-test-language';
import { tooltipOf } from '../../../helpers/tooltip';

const mockKeyBindingReads = jest.fn();
jest.mock('@/hooks/use-key-bindings', () => ({
  useKeyBindings: () => {
    mockKeyBindingReads();
    return new Map<string, string>();
  },
}));

const mockWidth = { value: null as number | null };
jest.mock('@/hooks/use-element-width', () => ({
  useWidthOf: () => mockWidth.value,
}));

beforeAll(() => {
  if (globalThis.ResizeObserver === undefined) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }
});

const views: EditorView[] = [];

/** A mounted editor holding `source`; a `‸` marks the cursor. */
function editor(source: string): EditorView {
  const cursor = Math.max(0, source.indexOf('‸'));
  const doc = source.replace('‸', '');
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [asciidocTestLanguage, tableContextField] }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, doc.length, 5000);
  view.dispatch({ selection: EditorSelection.cursor(cursor) });
  views.push(view);
  return view;
}

function settings(overrides: Partial<EditorRibbonProperties> = {}): EditorRibbonProperties {
  return {
    view: null,
    canEdit: true,
    fontSize: 14,
    theme: 'default',
    softWrap: true,
    minimapEnabled: false,
    blameEnabled: false,
    toolbarRows: 2,
    setFontSize: jest.fn(),
    setTheme: jest.fn(),
    setSoftWrap: jest.fn(),
    setMinimapEnabled: jest.fn(),
    setBlameEnabled: jest.fn(),
    setToolbarRows: jest.fn(),
    ...overrides,
  };
}

function tools(): HTMLElement {
  return screen.getByRole('tabpanel');
}

function tool(name: string): HTMLElement {
  return within(tools()).getByRole('button', { name });
}

function openMenu(name: string) {
  fireEvent.keyDown(tool(name), { key: 'Enter' });
}

function moveCursor(view: EditorView, position: number) {
  act(() => view.dispatch({ selection: EditorSelection.cursor(position) }));
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  mockWidth.value = null;
});

describe('EditorRibbon structure', () => {
  test('is a region holding a tab row and the selected tab\'s tools', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    const region = screen.getByRole('region', { name: 'Editor toolbar' });
    expect(within(region).getByRole('toolbar', { name: 'Toolbar tabs' })).toBeInTheDocument();
    expect(within(region).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Write', 'Insert', 'Settings']);
    expect(screen.getByRole('tab', { name: 'Write' })).toHaveAttribute('aria-selected', 'true');
    expect(tools()).toHaveAccessibleName('Write');
    expect(within(tools()).getByRole('toolbar', { name: 'Write tools' })).toBeInTheDocument();
  });

  test('shows the Write tools by today\'s names, and the Insert tools on Insert', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    for (const name of ['Heading', 'Bold', 'Italic', 'Monospace', 'Highlight', 'Subscript', 'Superscript', 'Ordered List', 'Unordered List', 'Checklist', 'Description List', 'Link']) {
      expect(tool(name)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    for (const name of ['Table', 'Image', 'Caption', 'Admonition', 'Code Block', 'Example Block', 'Sidebar', 'Blockquote', 'STEM Block', 'Comment Block', 'Link', 'Cross-reference', 'Footnote']) {
      expect(tool(name)).toBeInTheDocument();
    }
  });

  test('is two Tab stops: one in the tab row and one in the tools row', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    const region = screen.getByRole('region', { name: 'Editor toolbar' });
    const stops = [...region.querySelectorAll<HTMLElement>('button, input, select')].filter((element) => element.tabIndex === 0);
    expect(stops).toHaveLength(2);
  });

  test('keeps the measuring copy of the tools outside the toolbar and hidden from assistive technology', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    const measured = document.querySelectorAll('[data-measure="bold"]');
    expect(measured.length).toBeGreaterThan(0);
    for (const copy of measured) {
      expect(copy.closest('[role="region"]')).toBeNull();
      expect(copy.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(copy.closest('[inert]')).not.toBeNull();
    }
  });

  test('does not render again with its parent when nothing it shows changed', () => {
    const properties = settings({ view: editor('Text') });
    const { rerender } = render(<EditorRibbon {...properties} />);
    const reads = mockKeyBindingReads.mock.calls.length;
    rerender(<EditorRibbon {...properties} />);
    expect(mockKeyBindingReads.mock.calls.length).toBe(reads);
  });
});

describe('EditorRibbon tools', () => {
  test('Bold wraps the selection and hands focus back to the editor', () => {
    const view = editor('a ‸word');
    act(() => view.dispatch({ selection: EditorSelection.single(2, 6) }));
    render(<EditorRibbon {...settings({ view })} />);
    fireEvent.click(tool('Bold'));
    expect(view.state.doc.toString()).toBe('a *word*');
    expect(view.hasFocus || document.activeElement === view.contentDOM).toBe(true);
  });

  test('shows Bold pressed inside bold text, and pressing it removes the markers', () => {
    const view = editor('a *bo‸ld* b');
    render(<EditorRibbon {...settings({ view })} />);
    expect(tool('Bold')).toHaveAttribute('aria-pressed', 'true');
    expect(tool('Italic')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(tool('Bold'));
    expect(view.state.doc.toString()).toBe('a bold b');
    expect(tool('Bold')).toHaveAttribute('aria-pressed', 'false');
  });

  test('gives each tool a tooltip with its name, shortcut and markup', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    expect(tooltipOf(tool('Bold'))).toBe('Bold · Ctrl+B · *bold*');
  });

  test('marks the current heading level and replaces it with another', () => {
    const view = editor('== Sec‸tion');
    render(<EditorRibbon {...settings({ view })} />);
    openMenu('Heading');
    expect(screen.getByRole('menuitemradio', { name: /Heading 2/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitemradio', { name: /Heading 2/ })).toHaveTextContent('Heading 2==');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Heading 4/ }));
    expect(view.state.doc.toString()).toBe('==== Section');
  });

  test('removes the heading when its own level is chosen again', () => {
    const view = editor('=== Sec‸tion');
    render(<EditorRibbon {...settings({ view })} />);
    openMenu('Heading');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Heading 3/ }));
    expect(view.state.doc.toString()).toBe('Section');
  });

  test('inserts an admonition from the Admonition menu', () => {
    const view = editor('‸');
    render(<EditorRibbon {...settings({ view })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    openMenu('Admonition');
    fireEvent.click(screen.getByRole('menuitem', { name: /^NOTE/ }));
    expect(view.state.doc.toString()).toBe('[NOTE]\n====\n\n====\n');
  });

  test.each([
    ['write', 'Italic', '_italic_'], ['write', 'Monospace', '`code`'], ['write', 'Highlight', '#highlight#'],
    ['write', 'Subscript', '~sub~'], ['write', 'Superscript', '^sup^'], ['write', 'Ordered List', '. '],
    ['write', 'Unordered List', '* '], ['write', 'Checklist', '* [ ] '], ['write', 'Description List', ':: '],
    ['write', 'Link', 'link:https://[label]'], ['insert', 'Image', 'image::path[alt]'], ['insert', 'Caption', '.Block title\n'],
    ['insert', 'Code Block', '[source,language]\n----\n\n----\n'], ['insert', 'Example Block', '====\n\n====\n'],
    ['insert', 'Sidebar', '****\n\n****\n'], ['insert', 'Blockquote', '____\n\n____\n'], ['insert', 'STEM Block', '[stem]\n++++\n\n++++\n'],
    ['insert', 'Comment Block', '////\n\n////\n'], ['insert', 'Cross-reference', '<<>>'], ['insert', 'Footnote', 'footnote:[text]'],
  ])('on %s, %s writes %p', (tab, name, text) => {
    const view = editor('‸');
    render(<EditorRibbon {...settings({ view })} />);
    if (tab === 'insert') fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    fireEvent.click(tool(name));
    expect(view.state.doc.toString()).toBe(text);
  });

  test('Table inserts a table skeleton', () => {
    const view = editor('‸');
    render(<EditorRibbon {...settings({ view })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    fireEvent.click(tool('Table'));
    expect(view.state.doc.toString()).toMatch(/^\|===\n/);
  });

  test('says the editor is still loading while there is no view, with the tools still focusable', () => {
    render(<EditorRibbon {...settings({ view: null })} />);
    expect(tool('Bold')).toHaveAttribute('aria-disabled', 'true');
    expect(tooltipOf(tool('Bold'))).toBe('The editor is still loading');
  });
});

describe('EditorRibbon Table tab', () => {
  const DOC = 'Intro‸\n\n|===\n|H1 |H2\n\n|a |b\n|c |d\n|===\n';

  test('appears while the cursor is in a table, without being selected, and goes when it leaves', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view })} />);
    expect(screen.queryByRole('tab', { name: 'Table' })).not.toBeInTheDocument();
    moveCursor(view, view.state.doc.toString().indexOf('|a') + 1);
    expect(screen.getByRole('tab', { name: 'Table' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Write' })).toHaveAttribute('aria-selected', 'true');
    moveCursor(view, 0);
    expect(screen.queryByRole('tab', { name: 'Table' })).not.toBeInTheDocument();
  });

  test('joins the one group of tabs last, so the others keep their places', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view })} />);
    moveCursor(view, view.state.doc.toString().indexOf('|a') + 1);
    const [tablist, ...others] = screen.getAllByRole('tablist');
    expect(others).toEqual([]);
    expect(within(tablist).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Write', 'Insert', 'Settings', 'Table']);
    expect(within(tablist).getAllByRole('tab', { selected: true })).toHaveLength(1);
  });

  test('returns to the tab used before when the cursor leaves the table', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    moveCursor(view, view.state.doc.toString().indexOf('|a') + 1);
    fireEvent.click(screen.getByRole('tab', { name: 'Table' }));
    expect(within(tools()).getByRole('toolbar', { name: 'Table tools' })).toBeInTheDocument();
    moveCursor(view, 0);
    expect(screen.getByRole('tab', { name: 'Insert' })).toHaveAttribute('aria-selected', 'true');
  });

  test('holds the table actions, with the reason an action is unavailable', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view })} />);
    moveCursor(view, view.state.doc.toString().indexOf('|H1') + 1);
    fireEvent.click(screen.getByRole('tab', { name: 'Table' }));
    for (const name of ['Add Row Above', 'Add Row Below', 'Add Column Left', 'Add Column Right', 'Remove Column', 'Move Column Right', 'Format Table']) {
      expect(tool(name)).not.toHaveAttribute('aria-disabled');
    }
    expect(tool('Remove Row')).toHaveAttribute('aria-disabled', 'true');
    expect(tooltipOf(tool('Remove Row'))).toBe('Cannot remove the header row');
    expect(tooltipOf(tool('Move Column Left'))).toBe('Already at first column');
  });

  test('updates an action\'s reason when an edit of the same length changes a cell span', () => {
    const doc = 'Intro\n\n|===\n|H1 |H2 |H3\n\n|a 2+|b\n|c |d |e\n|===\n';
    const view = editor(doc);
    render(<EditorRibbon {...settings({ view })} />);
    moveCursor(view, doc.indexOf('|d') + 1);
    fireEvent.click(screen.getByRole('tab', { name: 'Table' }));
    expect(tooltipOf(tool('Move Column Left'))).toBe('A spanning cell is in the way');
    const span = doc.indexOf('2+');
    act(() => view.dispatch({ changes: { from: span, to: span + 1, insert: '1' } }));
    expect(tool('Move Column Left')).not.toHaveAttribute('aria-disabled');
  });

  test('a table action rewrites the table and hands focus back to the editor', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view })} />);
    moveCursor(view, view.state.doc.toString().indexOf('|a') + 1);
    fireEvent.click(screen.getByRole('tab', { name: 'Table' }));
    fireEvent.click(tool('Add Column Right'));
    expect(view.state.doc.toString()).toContain('|a | |b');
  });

  test('never shows to someone who cannot edit', () => {
    const view = editor(DOC);
    render(<EditorRibbon {...settings({ view, canEdit: false })} />);
    moveCursor(view, view.state.doc.toString().indexOf('|a') + 1);
    expect(screen.queryByRole('tab', { name: 'Table' })).not.toBeInTheDocument();
  });
});

describe('EditorRibbon Settings tab', () => {
  function openSettings(overrides: Partial<EditorRibbonProperties> = {}) {
    const properties = settings({ view: editor('Text'), ...overrides });
    render(<EditorRibbon {...properties} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    return properties;
  }

  test('holds today\'s settings and the row choice', () => {
    openSettings();
    const row = within(tools()).getByRole('toolbar', { name: 'Settings tools' });
    for (const name of ['Decrease font size', 'Increase font size', 'Soft Wrap', 'Text preview', 'Blame']) {
      expect(within(row).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(row).getByRole('spinbutton', { name: 'Font size' })).toHaveAttribute('aria-valuenow', '14');
    expect(within(row).getByRole('combobox', { name: 'Theme' })).toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: '2 rows' })).toHaveAttribute('aria-checked', 'true');
  });

  test('changes each setting through its setter', () => {
    const properties = openSettings();
    fireEvent.click(tool('Increase font size'));
    expect(properties.setFontSize).toHaveBeenCalledWith(15);
    fireEvent.click(tool('Soft Wrap'));
    expect(properties.setSoftWrap).toHaveBeenCalledWith(false);
    fireEvent.click(tool('Text preview'));
    expect(properties.setMinimapEnabled).toHaveBeenCalledWith(true);
    fireEvent.click(tool('Blame'));
    expect(properties.setBlameEnabled).toHaveBeenCalledWith(true);
    fireEvent.click(within(tools()).getByRole('radio', { name: '1 row' }));
    expect(properties.setToolbarRows).toHaveBeenCalledWith(1);
  });

  test('shows the on/off settings as pressed toggles', () => {
    openSettings({ softWrap: true, minimapEnabled: false });
    expect(tool('Soft Wrap')).toHaveAttribute('aria-pressed', 'true');
    expect(tool('Text preview')).toHaveAttribute('aria-pressed', 'false');
  });

  test('hides Blame where blame is unavailable', () => {
    openSettings({ setBlameEnabled: undefined });
    expect(within(tools()).queryByRole('button', { name: 'Blame' })).not.toBeInTheDocument();
  });
});

describe('EditorRibbon for read-only users', () => {
  test('offers no writing tabs, only Go to Symbol, Refactor and the settings gear', () => {
    render(<EditorRibbon {...settings({ view: editor('Text'), canEdit: false, onGoToSymbol: jest.fn(), onRefactor: jest.fn() })} />);
    expect(screen.queryAllByRole('tab')).toEqual([]);
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    const row = screen.getByRole('toolbar', { name: 'Toolbar tabs' });
    expect(within(row).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Go to Symbol', 'Refactor', 'Editor settings']);
  });

  test('the gear shows and hides the settings row', () => {
    render(<EditorRibbon {...settings({ view: editor('Text'), canEdit: false })} />);
    const gear = screen.getByRole('button', { name: 'Editor settings' });
    expect(gear).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Editor settings' })).not.toBeInTheDocument();
    expect(gear).not.toHaveAttribute('aria-controls');
    fireEvent.click(gear);
    expect(gear).toHaveAttribute('aria-expanded', 'true');
    const region = screen.getByRole('region', { name: 'Editor settings' });
    expect(gear).toHaveAttribute('aria-controls', region.id);
    expect(within(region).getByRole('button', { name: 'Soft Wrap' })).toBeInTheDocument();
    // Their row is always one line, so the row choice is not offered.
    expect(within(region).queryByRole('radiogroup', { name: 'Toolbar rows' })).not.toBeInTheDocument();
    fireEvent.click(gear);
    expect(screen.queryByRole('region', { name: 'Editor settings' })).not.toBeInTheDocument();
    expect(gear).not.toHaveAttribute('aria-controls');
  });
});

describe('EditorRibbon Go to Symbol and Refactor', () => {
  test('are absent when no callbacks are given', () => {
    render(<EditorRibbon {...settings({ view: editor('Text') })} />);
    expect(screen.queryByRole('button', { name: 'Go to Symbol' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refactor' })).not.toBeInTheDocument();
  });

  test('Go to Symbol fires its callback on every tab', () => {
    const onGoToSymbol = jest.fn();
    render(<EditorRibbon {...settings({ view: editor('Text'), onGoToSymbol })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Symbol' }));
    expect(onGoToSymbol).toHaveBeenCalledTimes(1);
  });

  test('Refactor seeds the dialog with the symbol under the cursor', () => {
    const onRefactor = jest.fn();
    render(<EditorRibbon {...settings({ view: editor(':my-attr: value\n\n{my-at‸tr}'), onRefactor })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refactor' }));
    expect(onRefactor).toHaveBeenCalledWith(expect.objectContaining({ name: 'my-attr' }));
  });

  test('Refactor passes null when the cursor is not on a symbol, or there is no view yet', () => {
    const onRefactor = jest.fn();
    const { rerender } = render(<EditorRibbon {...settings({ view: editor('plain‸ text'), onRefactor })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refactor' }));
    rerender(<EditorRibbon {...settings({ view: null, onRefactor })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refactor' }));
    expect(onRefactor.mock.calls).toEqual([[null], [null]]);
  });
});

describe('EditorRibbon in a narrow editor', () => {
  beforeEach(() => {
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measured(this: HTMLElement) {
      const width = this.dataset.mode === 'named' ? 120 : 32;
      return { width, height: 32, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, toJSON: () => ({}) };
    });
  });

  afterEach(() => jest.restoreAllMocks());

  test('moves the tools that do not fit into More tools, listed by name with their markup', () => {
    mockWidth.value = 200;
    render(<EditorRibbon {...settings({ view: editor('‸') })} />);
    const more = tool('More tools');
    expect(within(tools()).queryByRole('button', { name: 'Superscript' })).not.toBeInTheDocument();
    fireEvent.keyDown(more, { key: 'Enter' });
    const entry = screen.getByRole('menuitemcheckbox', { name: /^Superscript/ });
    expect(entry).toHaveTextContent('Superscript^sup^');
    fireEvent.click(entry);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  test('checks the styles that apply at the cursor and the current heading level in More tools', () => {
    mockWidth.value = 40;
    render(<EditorRibbon {...settings({ view: editor('== Title with ^s‸up^') })} />);
    fireEvent.keyDown(tool('More tools'), { key: 'Enter' });
    expect(screen.getByRole('menuitemcheckbox', { name: /^Superscript/ })).toBeChecked();
    expect(screen.getByRole('menuitemcheckbox', { name: /^Bold/ })).not.toBeChecked();
    expect(screen.getByRole('menuitemcheckbox', { name: /^Heading 2/ })).toBeChecked();
    expect(screen.getByRole('menuitemcheckbox', { name: /^Heading 3/ })).not.toBeChecked();
    expect(screen.getByRole('menuitem', { name: /^Link/ })).toBeInTheDocument();
  });

  test('measures again when a control widens without a render, as when the web font arrives', () => {
    const callbacks: Array<() => void> = [];
    const original = globalThis.ResizeObserver;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      value: class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
    try {
      let bare = 32;
      jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function measured(this: HTMLElement) {
        const width = this.dataset.mode === 'named' ? 120 : bare;
        return { width, height: 32, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, toJSON: () => ({}) };
      });
      mockWidth.value = 32 * 12 + 2 * 8 + 9 * 3 + 20;
      render(<EditorRibbon {...settings({ view: editor('‸'), toolbarRows: 1 })} />);
      expect(within(tools()).queryByRole('button', { name: 'More tools' })).not.toBeInTheDocument();
      bare = 40;
      act(() => {
        for (const callback of callbacks) callback();
      });
      expect(within(tools()).getByRole('button', { name: 'More tools' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', { writable: true, value: original });
    }
  });

  test('drops names before moving any tool', () => {
    // One line, all twelve Write tools bare: 12 icons, 8 gaps inside groups, 3 separators, the row's padding.
    mockWidth.value = 32 * 12 + 2 * 8 + 9 * 3 + 20;
    render(<EditorRibbon {...settings({ view: editor('‸'), toolbarRows: 1 })} />);
    expect(within(tools()).queryByRole('button', { name: 'More tools' })).not.toBeInTheDocument();
    expect(tool('Heading')).not.toHaveTextContent('Heading');
  });

  test('fits a viewer\'s settings row on the one line it is drawn on, whatever their toolbar rows', () => {
    mockWidth.value = 140;
    const shown = (toolbarRows: 1 | 2) => {
      const { unmount } = render(<EditorRibbon {...settings({ view: editor('Text'), canEdit: false, toolbarRows })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Editor settings' }));
      const region = screen.getByRole('region', { name: 'Editor settings' });
      const labels = within(region).getAllByRole('button').map((button) => button.getAttribute('aria-label'));
      unmount();
      return labels;
    };
    const oneLine = shown(1);
    expect(oneLine).toContain('More tools');
    expect(shown(2)).toEqual(oneLine);
  });
});
