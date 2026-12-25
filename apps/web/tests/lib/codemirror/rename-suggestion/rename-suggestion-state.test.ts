/*
 * @jest-environment jsdom
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renameSymbol as renameSymbolRequest, type RenameSymbolResult, type SymbolUsage } from '@/lib/api/projects';
import { REFUSED_DURING_GIT_MESSAGE } from '@/lib/git/refused-during-git';
import {
  renameSuggestion,
  suggestionField,
  type RenameSuggestionConfig,
} from '@/lib/codemirror/rename-suggestion/rename-suggestion-state';
import {
  applyRequestEffect,
  dismissRequestEffect,
  setSuggestionEffect,
  undoRequestEffect,
  contentChangedRefreshEffect,
} from '@/lib/codemirror/rename-suggestion/rename-suggestion-effects';

const u = (
  fileNodeId: string,
  kind: string,
  from: number,
  definitionKind: 'section' | 'anchor' | 'attribute' = 'attribute',
): SymbolUsage => ({
  fileNodeId,
  path: `${fileNodeId}.adoc`,
  kind,
  ...(kind === 'definition' && { definitionKind }),
  range: { from, to: from + 5 },
});

/** find-usages: `edition` has a def in F + two xrefs in G; a name given via `collideFor` collides. */
function makeConfig(overrides: Partial<RenameSuggestionConfig> = {}): {
  config: RenameSuggestionConfig;
  findSymbolUsages: jest.Mock;
  renameSymbol: jest.Mock;
} {
  const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> => {
    if (name === 'edition') return [u('F', 'definition', 0), u('G', 'xref', 5), u('G', 'xref', 20)];
    return [];
  });
  const renameSymbol = jest.fn(
    async (): Promise<RenameSymbolResult> => ({ rewrittenFiles: 1, updatedReferences: 2, warnings: [] }),
  );
  const config: RenameSuggestionConfig = {
    getProjectId: () => 'p1',
    getFileNodeId: () => 'F',
    findSymbolUsages,
    renameSymbol,
    settleMs: 2000,
    leaveMs: 5000,
    ...overrides,
  };
  return { config, findSymbolUsages, renameSymbol };
}

function mount(document_: string, config: RenameSuggestionConfig): EditorView {
  return new EditorView({
    state: EditorState.create({ doc: document_, extensions: [renameSuggestion(config)] }),
    parent: document.body,
  });
}

const shown = (view: EditorView) => view.state.field(suggestionField);
const flush = async () => {
  for (let index = 0; index < 10; index++) await Promise.resolve();
};

/** Establish the baseline (cursor on `:edition:`), then rename it to `release`. */
function beginRename(view: EditorView, to = 'release'): void {
  view.dispatch({ selection: { anchor: 4 } }); // baseline captured: oldName = 'edition'
  view.dispatch({ changes: { from: 1, to: 8, insert: to }, selection: { anchor: 4 } });
}

describe('rename suggestion state machine', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  test('shows a suggestion 2s after a settled attribute rename', async () => {
    const { config, findSymbolUsages } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view);
    expect(shown(view)).toBeNull(); // nothing yet — still within the settle window
    await jest.advanceTimersByTimeAsync(2000);
    const s = shown(view);
    expect(s?.status).toBe('visible');
    expect(s?.usageCount).toBe(2);
    expect(s?.fileCount).toBe(1);
    expect(findSymbolUsages).toHaveBeenCalledWith('p1', 'edition', 'attribute');
    expect(findSymbolUsages).toHaveBeenCalledWith('p1', 'release', 'attribute');
    view.destroy();
  });

  test('the default settle shows the suggestion after 1s', async () => {
    const { config } = makeConfig({ settleMs: undefined }); // fall back to the built-in default
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(999);
    expect(shown(view)).toBeNull(); // still within the 1s settle window
    await jest.advanceTimersByTimeAsync(1);
    expect(shown(view)?.status).toBe('visible');
    view.destroy();
  });

  test('re-editing the name resets the 2s timer', async () => {
    const { config } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(1000);
    expect(shown(view)).toBeNull();
    view.dispatch({ changes: { from: 8, to: 8, insert: 'x' }, selection: { anchor: 9 } }); // keep typing
    await jest.advanceTimersByTimeAsync(1000);
    expect(shown(view)).toBeNull(); // only 1s since the last change
    await jest.advanceTimersByTimeAsync(1000);
    expect(shown(view)?.status).toBe('visible');
    view.destroy();
  });

  test('suppresses when the old name has no other occurrences', async () => {
    const findSymbolUsages = jest.fn(async () => [u('F', 'definition', 0)]);
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('no heading suggestion when the id only appears as an unrelated same-title section in another file', async () => {
    // Two independent files each headed `== Section title` derive the same auto-id `_section_title`,
    // with no xref to it. Renaming one heading must not offer a phantom refactor for the other — the
    // rename never rewrites another file's section heading.
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === '_section_title' ? [u('F', 'definition', 0, 'section'), u('B', 'definition', 50, 'section')] : [],
    );
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount('== Section title\n\nbody\n', config);
    view.dispatch({ selection: { anchor: 5 } }); // baseline captured on the heading: oldName = _section_title
    view.dispatch({ changes: { from: 16, to: 16, insert: 'x' }, selection: { anchor: 17 } }); // retitle
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)).toBeNull();
    expect(findSymbolUsages).toHaveBeenCalledWith('p1', '_section_title', 'anchor');
    view.destroy();
  });

  test('still offers a heading rename when a real xref to its id exists', async () => {
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === '_section_title' ? [u('F', 'definition', 0, 'section'), u('B', 'xref', 50)] : [],
    );
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount('== Section title\n\nbody\n', config);
    view.dispatch({ selection: { anchor: 5 } });
    view.dispatch({ changes: { from: 16, to: 16, insert: 'x' }, selection: { anchor: 17 } });
    await jest.advanceTimersByTimeAsync(2000);
    const s = shown(view);
    expect(s?.status).toBe('visible');
    expect(s?.usageCount).toBe(1);
    view.destroy();
  });

  test('a heading rename whose new id collides with an explicit anchor still blocks apply', async () => {
    // The new derived id `_section_titlex` is already held by an explicit `[[...]]` anchor elsewhere —
    // a real collision the rename WOULD rewrite, so Apply must stay blocked (unlike a coincidental
    // same-id section heading, which is not a collision).
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> => {
      if (name === '_section_title') return [u('F', 'definition', 0, 'section'), u('B', 'xref', 50)];
      if (name === '_section_titlex') return [u('C', 'definition', 80, 'anchor')];
      return [];
    });
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount('== Section title\n\nbody\n', config);
    view.dispatch({ selection: { anchor: 5 } });
    view.dispatch({ changes: { from: 16, to: 16, insert: 'x' }, selection: { anchor: 17 } });
    await jest.advanceTimersByTimeAsync(2000);
    const heading = shown(view);
    expect(heading?.status).toBe('visible');
    expect(heading?.collision).toBe(true);
    view.destroy();
  });

  test('blocks apply when the new name collides with an existing same-kind symbol', async () => {
    const findSymbolUsages = jest.fn(async (_p: string, name: string) =>
      name === 'edition' ? [u('F', 'definition', 0), u('G', 'xref', 5)] : [u('H', 'definition', 0)],
    );
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    const s = shown(view);
    expect(s?.status).toBe('visible');
    expect(s?.collision).toBe(true);
    view.destroy();
  });

  test('reverting the name to the original clears the suggestion', async () => {
    const { config } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');
    view.dispatch({ changes: { from: 1, to: 8, insert: 'edition' }, selection: { anchor: 4 } });
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('keeps the open offer and updates it in place when the author types on to a different name', async () => {
    // The offer reads `edition → release`; the author then types on to `releases`. Instead of
    // flashing the dialog closed, it stays open and its new name updates at once — so Apply can never
    // rewrite references to a name the definition no longer carries — and the project-wide lookup
    // re-runs to refresh the counts when the settle fires (feature 033).
    const { config } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view); // doc is now `:release:` with the offer pending
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.candidate.newName).toBe('release');
    expect(shown(view)?.revalidating).toBe(false);
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } }); // `:releases:`
    expect(shown(view)?.candidate.newName).toBe('releases'); // dialog stays open, name updated in place
    expect(shown(view)?.revalidating).toBe(true); // collision not yet re-confirmed for the new name
    await jest.advanceTimersByTimeAsync(2000); // the re-run settle refreshes it
    expect(shown(view)?.status).toBe('visible');
    expect(shown(view)?.candidate.newName).toBe('releases');
    expect(shown(view)?.revalidating).toBe(false); // re-confirmed → Apply re-enabled
    view.destroy();
  });

  test('Apply is blocked while the offer is revalidating a freshly-typed name', async () => {
    const { config, renameSymbol } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } }); // `:releases:`
    expect(shown(view)?.revalidating).toBe(true);
    view.dispatch({ effects: applyRequestEffect.of(null) }); // click Apply mid-revalidation
    await flush();
    expect(renameSymbol).not.toHaveBeenCalled(); // the stale-collision window cannot fire a rename
    view.destroy();
  });

  test('losing edit rights hides an already-open offer', async () => {
    let canEdit = true;
    const { config } = makeConfig({ getCanEdit: () => canEdit });
    const view = mount(':edition:\n\nbody text here\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');
    canEdit = false; // role downgraded while the offer is open
    view.dispatch({ selection: { anchor: 15 } }); // any change re-runs tracking
    await flush(); // the clear is dispatched from a microtask (never during the update)
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('a downgrade after Apply keeps the Undo affordance (only live offers are hidden)', async () => {
    let canEdit = true;
    const { config, renameSymbol } = makeConfig({ getCanEdit: () => canEdit });
    const view = mount(':edition:\n\nbody text here\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(shown(view)?.status).toBe('applied');

    canEdit = false; // role downgraded after the rename was applied
    view.dispatch({ selection: { anchor: 15 } }); // re-runs tracking
    await flush();
    expect(shown(view)?.status).toBe('applied'); // Undo affordance preserved

    view.dispatch({ effects: undoRequestEffect.of(null) }); // ...but the undo WRITE is blocked
    await flush();
    expect(renameSymbol).toHaveBeenCalledTimes(1); // only the forward apply, no undo call
    view.destroy();
  });

  test.each([
    ['at the end of the document', 'Text.\n\n:edition:'],
    ['with text after it', 'Text.\n\n:edition:\nMore text here.\n'],
  ])('makes no offer for a definition %s that is deleted during the lookup', async (_where, document_) => {
    const answers: ((usages: SymbolUsage[]) => void)[] = [];
    const findSymbolUsages = jest.fn(() => new Promise<SymbolUsage[]>((resolve) => answers.push(resolve)));
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(document_, config);
    view.dispatch({ selection: { anchor: 10 } });
    view.dispatch({ changes: { from: 8, to: 15, insert: 'release' }, selection: { anchor: 10 } });
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ changes: { from: 7, to: 16 } });
    answers[0]([u('F', 'definition', 7), u('G', 'xref', 5)]);
    await flush();
    answers[1]([]);
    await flush();
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('a failed collision lookup clears the revalidating offer instead of leaving it stuck', async () => {
    // findSymbolUsages resolves for the old name but rejects for the freshly-typed new name.
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> => {
      if (name === 'edition') return [u('F', 'definition', 0), u('G', 'xref', 5)];
      if (name === 'boom') throw new Error('rate limited');
      return [];
    });
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    beginRename(view); // → :release:, offer pending
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');
    view.dispatch({ changes: { from: 1, to: 8, insert: 'boom' }, selection: { anchor: 4 } }); // :boom:
    expect(shown(view)?.revalidating).toBe(true);
    await jest.advanceTimersByTimeAsync(2000); // settle → collision lookup rejects
    await flush();
    expect(shown(view)).toBeNull(); // cleared, not stuck disabled in 'checking…'
    view.destroy();
  });

  test('typing back to a dismissed name clears the revalidating offer (not stuck)', async () => {
    const { config } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view); // → :release:
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ effects: dismissRequestEffect.of(null) }); // dismiss 'release'
    await flush();
    expect(shown(view)).toBeNull();

    view.dispatch({ changes: { from: 1, to: 8, insert: 'other' }, selection: { anchor: 4 } }); // :other:
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.candidate.newName).toBe('other'); // a fresh, non-dismissed offer
    view.dispatch({ changes: { from: 1, to: 6, insert: 'release' }, selection: { anchor: 4 } }); // back to dismissed
    expect(shown(view)?.revalidating).toBe(true); // field keeps it open in-place first
    await flush(); // track sees the dismissed name and clears it via microtask
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('typing on from a colliding name clears the stale collision immediately (no false warning)', async () => {
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> => {
      if (name === 'edition') return [u('F', 'definition', 0), u('G', 'xref', 5)];
      if (name === 'taken') return [u('H', 'definition', 0)]; // collides
      return [];
    });
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    view.dispatch({ selection: { anchor: 4 } });
    view.dispatch({ changes: { from: 1, to: 8, insert: 'taken' }, selection: { anchor: 4 } }); // :taken:
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.collision).toBe(true); // 'taken' already exists
    view.dispatch({ changes: { from: 6, to: 6, insert: 'x' }, selection: { anchor: 7 } }); // :takenx:
    expect(shown(view)?.collision).toBe(false); // stale collision cleared at once, not carried over
    expect(shown(view)?.revalidating).toBe(true);
    view.destroy();
  });

  test('an offer whose definitionRange is past the document end does not crash the decoration', () => {
    const view = mount(':edition:\n', makeConfig().config);
    // Simulate an async offer captured before a deletion shrank the doc: an out-of-bounds range.
    expect(() =>
      view.dispatch({
        effects: setSuggestionEffect.of({
          candidate: { kind: 'attribute', oldName: 'edition', newName: 'release', definitionRange: { from: 9999, to: 10_006 } },
          usageCount: 2,
          fileCount: 1,
          status: 'visible',
          collision: false,
          revalidating: false,
        }),
      }),
    ).not.toThrow();
    view.destroy();
  });

  test('editing on after Apply does not overwrite the Undo affordance with a fresh offer', async () => {
    // find-usages returns hits for both the old and the applied new name, so the post-apply session's
    // lookup is NOT suppressed and would otherwise emit a fresh 'visible' offer over the applied one.
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === 'edition' || name === 'release'
        ? [u('F', 'definition', 0), u('G', 'xref', 5)]
        : [],
    );
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(shown(view)?.status).toBe('applied');

    // Keep editing the just-renamed definition (`:release:` → `:release2:`).
    view.dispatch({ changes: { from: 8, to: 8, insert: '2' }, selection: { anchor: 9 } }); // new session
    view.dispatch({ changes: { from: 9, to: 9, insert: '2' }, selection: { anchor: 10 } }); // arms settle
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('applied'); // Undo affordance preserved, not clobbered
    view.destroy();
  });

  test('hides 5s after leaving the definition, but a return within the window keeps it', async () => {
    const { config } = makeConfig();
    const view = mount(':edition:\n\nbody text here\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ selection: { anchor: 15 } }); // cursor onto the body line (off the definition)
    await jest.advanceTimersByTimeAsync(4000);
    expect(shown(view)?.status).toBe('visible'); // still within the 5s window
    view.dispatch({ selection: { anchor: 4 } }); // return to the definition → cancels disappearance
    await jest.advanceTimersByTimeAsync(5000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ selection: { anchor: 15 } }); // leave again
    await jest.advanceTimersByTimeAsync(5000);
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('apply rewrites via the reused endpoint and undo reverses it', async () => {
    const { config, renameSymbol } = makeConfig();
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenCalledWith('p1', {
      symbolKind: 'attribute',
      oldName: 'edition',
      newName: 'release',
      definitionAlreadyRenamed: true,
      renamedDefinitionIsSection: false,
    });
    expect(shown(view)?.status).toBe('applied');

    view.dispatch({ effects: undoRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenLastCalledWith('p1', { symbolKind: 'attribute', oldName: 'release', newName: 'edition', continuesRename: true });
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('applying a heading rename flags the definition as a section and offers no undo', async () => {
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === '_section_title' ? [u('F', 'definition', 0, 'section'), u('B', 'xref', 50)] : [],
    );
    const { config, renameSymbol } = makeConfig({ findSymbolUsages });
    const view = mount('== Section title\n\nbody\n', config);
    view.dispatch({ selection: { anchor: 5 } });
    view.dispatch({ changes: { from: 16, to: 16, insert: 'x' }, selection: { anchor: 17 } });
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenCalledWith('p1', {
      symbolKind: 'anchor',
      oldName: '_section_title',
      newName: '_section_titlex',
      definitionAlreadyRenamed: true,
      renamedDefinitionIsSection: true,
    });
    expect(shown(view)?.status).toBe('applied');

    // Undo would leave references dangling (the tool never retyped the heading), so it is a no-op.
    view.dispatch({ effects: undoRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenCalledTimes(1); // no reverse rename issued
    view.destroy();
  });

  test('no suggestion for a read-only / observer editor (getCanEdit false)', async () => {
    const { config } = makeConfig({ getCanEdit: () => false });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('a failed apply leaves the offer visible (not stranded) and never rejects', async () => {
    const renameSymbol = jest.fn(async () => {
      throw new Error('rate limited');
    });
    const { config } = makeConfig({ renameSymbol });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenCalled();
    expect(shown(view)?.status).toBe('visible'); // still offered for retry, not stuck in 'applied'
    view.destroy();
  });

  test('a content-changed refresh re-queries usages and updates the visible offer count', async () => {
    // A collaborator adds a reference to the old name live: the reported count must rise before Apply.
    let editionUsages: SymbolUsage[] = [u('F', 'definition', 0), u('G', 'xref', 5), u('G', 'xref', 20)];
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === 'edition' ? editionUsages : [],
    );
    const { config } = makeConfig({ findSymbolUsages, refreshMs: 100 });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.usageCount).toBe(2); // two xrefs in G (the definition in F is excluded)

    // A collaborator live-adds another reference in a third file; a content-changed frame arrives.
    editionUsages = [...editionUsages, u('H', 'xref', 3)];
    const callsBefore = findSymbolUsages.mock.calls.length;
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();

    expect(findSymbolUsages.mock.calls.length).toBeGreaterThan(callsBefore); // re-queried
    expect(shown(view)?.usageCount).toBe(3); // count rose to include the collaborator's new reference
    view.destroy();
  });

  test('a content-changed refresh withdraws the offer when the last occurrence is removed', async () => {
    let editionUsages: SymbolUsage[] = [u('F', 'definition', 0), u('G', 'xref', 5)];
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> =>
      name === 'edition' ? editionUsages : [],
    );
    const { config } = makeConfig({ findSymbolUsages, refreshMs: 100 });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    // The only other occurrence is removed live → nothing left to rename → the offer is suppressed.
    editionUsages = [u('F', 'definition', 0)];
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();

    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('a content-changed refresh does not disturb an applied offer', async () => {
    const { config } = makeConfig({ refreshMs: 100 });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(shown(view)?.status).toBe('applied');

    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();

    expect(shown(view)?.status).toBe('applied'); // the Undo affordance is preserved
    view.destroy();
  });

  test('a burst of content-changed frames costs one re-query, not one per frame', async () => {
    // Every keystroke a collaborator makes sends a frame. Querying per frame would spend the
    // detection rate-limit budget on answers that are obsolete before they arrive.
    const { config, findSymbolUsages } = makeConfig({ refreshMs: 100 });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    const callsBefore = findSymbolUsages.mock.calls.length;

    for (let index = 0; index < 3; index++) {
      view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
      await jest.advanceTimersByTimeAsync(20); // well inside the debounce window
    }
    await jest.advanceTimersByTimeAsync(100);
    await flush();

    // One evaluate: the old name's usages plus the new name's collision check.
    expect(findSymbolUsages.mock.calls.length - callsBefore).toBe(2);
    view.destroy();
  });

  test('a refresh that lands after the offer is gone re-queries nothing', async () => {
    const { config, findSymbolUsages } = makeConfig({ refreshMs: 100 });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);

    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    view.dispatch({ effects: setSuggestionEffect.of(null) }); // the author dismissed it meanwhile
    const callsBefore = findSymbolUsages.mock.calls.length;
    await jest.advanceTimersByTimeAsync(100);
    await flush();

    expect(findSymbolUsages.mock.calls.length).toBe(callsBefore);
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('moving to a different definition drops the offer at once', async () => {
    // The offer is anchored to one definition line. Left on screen while the cursor sits on another
    // definition, Apply would rewrite a symbol the author is no longer looking at.
    const { config } = makeConfig();
    const view = mount(':edition:\n:colour:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ selection: { anchor: 13 } }); // inside `:colour:` on the second line
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('offers nothing until the project and file are known', async () => {
    // The extension is mounted with the editor, which can be ahead of the ids it needs; a lookup with
    // no project id would search nothing and report a confident "no usages".
    const { config, findSymbolUsages } = makeConfig({ getProjectId: () => undefined });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    await flush();

    expect(shown(view)).toBeNull();
    expect(findSymbolUsages).not.toHaveBeenCalled();
    view.destroy();
  });

  test('a failed usage lookup leaves no offer stuck, and the next edit tries again', async () => {
    // Rate limit or network: the lookup cannot confirm the rename is worth offering, so nothing is
    // shown — but detection must re-arm, or one failure would end suggestions for the session.
    let failing = true;
    const findSymbolUsages = jest.fn(async (_p: string, name: string): Promise<SymbolUsage[]> => {
      if (failing) throw new Error('rate limited');
      return name === 'edition' ? [u('F', 'definition', 0), u('G', 'xref', 5), u('G', 'xref', 20)] : [];
    });
    const { config } = makeConfig({ findSymbolUsages });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    await flush();
    expect(shown(view)).toBeNull();

    failing = false;
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } });
    await jest.advanceTimersByTimeAsync(2000);
    await flush();
    expect(shown(view)?.status).toBe('visible');
    view.destroy();
  });
});

describe('applying an offer the editor has moved on from', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  /** An offer over `:edition:` proposing `release`, installed without going through detection. */
  const OFFER = {
    candidate: {
      kind: 'attribute' as const,
      oldName: 'edition',
      newName: 'release',
      definitionRange: { from: 0, to: 9 },
    },
    usageCount: 2,
    fileCount: 1,
    status: 'visible' as const,
    collision: false,
    revalidating: false,
  };

  /** Mounts `:edition:` with the caret on the definition and the offer above already open. */
  function mountWithOffer(config: RenameSuggestionConfig): EditorView {
    const view = mount(':edition:\n', config);
    view.dispatch({ selection: { anchor: 4 } });
    view.dispatch({ effects: setSuggestionEffect.of(OFFER) });
    return view;
  }

  test('drops the offer instead of rewriting when the definition no longer reads the new name', async () => {
    // The author reverted or re-edited the definition after the offer appeared. Applying now would
    // rewrite every reference to a name no definition carries — a project-wide dangling reference.
    const { config, renameSymbol } = makeConfig();
    const view = mountWithOffer(config);

    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();

    expect(renameSymbol).not.toHaveBeenCalled();
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('refuses to write once edit rights are gone, leaving the offer alone', async () => {
    let canEdit = true;
    const { config, renameSymbol } = makeConfig({ getCanEdit: () => canEdit });
    const view = mountWithOffer(config);

    canEdit = false; // downgraded to observer between the offer appearing and the click
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();

    expect(renameSymbol).not.toHaveBeenCalled();
    view.destroy();
  });

  test('refuses to write when the project id is no longer known', async () => {
    let projectId: string | undefined = 'p1';
    const { config, renameSymbol } = makeConfig({ getProjectId: () => projectId });
    const view = mountWithOffer(config);

    projectId = undefined; // the project unloaded underneath the open editor
    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();

    expect(renameSymbol).not.toHaveBeenCalled();
    view.destroy();
  });

  test('an editor torn down mid-rename never touches the destroyed view', async () => {
    // The rewrite is a network round trip; the author can close the file inside it. Dispatching the
    // applied state onto a destroyed view would throw out of a promise nothing is awaiting.
    let settle: (() => void) | undefined;
    const renameSymbol = jest.fn(
      () =>
        new Promise<RenameSymbolResult>((resolve) => {
          settle = () => resolve({ rewrittenFiles: 1, updatedReferences: 2, warnings: [] });
        }),
    );
    const { config } = makeConfig({ renameSymbol });
    const view = mount(':edition:\n', config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');

    view.dispatch({ effects: applyRequestEffect.of(null) });
    await flush();
    expect(renameSymbol).toHaveBeenCalled();

    view.destroy();
    settle?.();
    await expect(flush()).resolves.toBeUndefined();
  });
});

const widget = () => document.querySelector('[data-testid="rename-suggestion"]');
const failureText = () => document.querySelector('[data-testid="rename-suggestion-failure"]')?.textContent;
const press = async (name: 'apply' | 'undo' | 'dismiss') => {
  document.querySelector<HTMLButtonElement>(`[data-testid="rename-suggestion-${name}"]`)!.click();
  await flush();
};

describe('a rename the server does not carry out', () => {
  const NAME_TAKEN = 'Cannot rename to "release": an attribute with that name already exists';
  const UNREACHABLE = 'The server could not be reached. Check your connection and try again.';
  const originalFetch = globalThis.fetch;
  const mockFetch = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    mockFetch.mockReset();
    globalThis.fetch = mockFetch;
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  const succeeds = () =>
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: { rewrittenFiles: 1, updatedReferences: 2, warnings: [] } }),
    });
  const refuses = (status: number, code: string, message: string) =>
    mockFetch.mockResolvedValueOnce({ ok: false, status, json: async () => ({ error: { code, message } }) });
  const refusesDuringGit = () => refuses(409, 'git_operation_in_progress', 'Another git operation is running.');

  /** Opens the offer `edition → release` in an editor whose renames go through the real request. */
  async function openOffer(
    document_ = ':edition:\n\nbody text here\n',
    overrides: Partial<RenameSuggestionConfig> = {},
  ): Promise<EditorView> {
    const { config } = makeConfig({ renameSymbol: renameSymbolRequest, refreshMs: 100, ...overrides });
    const view = mount(document_, config);
    beginRename(view);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.status).toBe('visible');
    return view;
  }

  test('says nothing about a failure when the rename succeeds', async () => {
    succeeds();
    const view = await openOffer();
    await press('apply');
    expect(shown(view)?.status).toBe('applied');
    expect(failureText()).toBeUndefined();
    view.destroy();
  });

  test('says that git is changing the files, and a retry applies the rename', async () => {
    refusesDuringGit();
    succeeds();
    const view = await openOffer();

    await press('apply');
    expect(failureText()).toBe(REFUSED_DURING_GIT_MESSAGE);
    expect(widget()?.textContent).toContain('edition');
    expect(document.querySelector('[data-testid="rename-suggestion-apply"]')?.textContent).toBe('Retry');

    await press('apply');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(shown(view)?.status).toBe('applied');
    expect(failureText()).toBeUndefined();
    view.destroy();
  });

  test('passes on the reason when the name has been taken meanwhile', async () => {
    refuses(400, 'INVALID_SYMBOL_RENAME', NAME_TAKEN);
    const view = await openOffer();
    await press('apply');
    expect(failureText()).toBe(NAME_TAKEN);
    view.destroy();
  });

  test('says that the server could not be reached', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const view = await openOffer();
    await press('apply');
    expect(failureText()).toBe(UNREACHABLE);
    view.destroy();
  });

  test.each([
    ['an answer without a reason', 502],
    ['a server fault', 500],
  ])('asks to try again after %s', async (_case, status) => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status,
      json: async () => {
        throw new SyntaxError('not JSON');
      },
    });
    const view = await openOffer();
    await press('apply');
    expect(failureText()).toBe('The references could not be renamed. Try again in a moment.');
    view.destroy();
  });

  test('can be dismissed', async () => {
    refusesDuringGit();
    const view = await openOffer();
    await press('apply');
    await press('dismiss');
    expect(widget()).toBeNull();
    view.destroy();
  });

  test('stays on screen when the cursor has left the definition', async () => {
    // Pressing the button often happens right after clicking elsewhere, so the offer may be about to hide.
    refusesDuringGit();
    const view = await openOffer();
    view.dispatch({ selection: { anchor: 15 } });
    await press('apply');
    view.dispatch({ selection: { anchor: 16 } });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(failureText()).toBe(REFUSED_DURING_GIT_MESSAGE);
    view.destroy();
  });

  test('is shown even when the answer takes longer than an abandoned offer stays open', async () => {
    let loseConnection!: (reason: Error) => void;
    mockFetch.mockImplementationOnce(() => new Promise((_resolve, reject) => { loseConnection = reject; }));
    const view = await openOffer();
    view.dispatch({ selection: { anchor: 15 } });
    await press('apply');
    view.dispatch({ selection: { anchor: 16 } });
    await jest.advanceTimersByTimeAsync(10_000);
    loseConnection(new TypeError('Failed to fetch'));
    await flush();
    expect(failureText()).toBe(UNREACHABLE);
    view.destroy();
  });

  test('survives the file changes git makes, and the counts still follow them', async () => {
    let usages: SymbolUsage[] = [u('F', 'definition', 0), u('G', 'xref', 5)];
    const view = await openOffer(undefined, {
      findSymbolUsages: async (_project, name) => (name === 'edition' ? usages : []),
    });
    refusesDuringGit();
    await press('apply');

    usages = [...usages, u('H', 'xref', 3)];
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();
    expect(shown(view)?.usageCount).toBe(2);
    expect(failureText()).toBe(REFUSED_DURING_GIT_MESSAGE);
    view.destroy();
  });

  test('survives a refresh that cannot reach the server either', async () => {
    let online = true;
    const view = await openOffer(undefined, {
      findSymbolUsages: async (_project, name) => {
        if (!online) throw new TypeError('Failed to fetch');
        return name === 'edition' ? [u('F', 'definition', 0), u('G', 'xref', 5)] : [];
      },
    });
    online = false;
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await press('apply');

    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();
    expect(failureText()).toBe(UNREACHABLE);
    view.destroy();
  });

  test('goes away once the author types another name', async () => {
    refusesDuringGit();
    const view = await openOffer();
    await press('apply');
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } });
    expect(shown(view)?.candidate.newName).toBe('releases');
    expect(failureText()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)?.revalidating).toBe(false);
    expect(failureText()).toBeUndefined();
    view.destroy();
  });

  test('says nothing about the old name when the author typed another one while waiting', async () => {
    let loseConnection!: (reason: Error) => void;
    mockFetch.mockImplementationOnce(() => new Promise((_resolve, reject) => { loseConnection = reject; }));
    const view = await openOffer();
    await press('apply');
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } });
    loseConnection(new TypeError('Failed to fetch'));
    await flush();
    expect(failureText()).toBeUndefined();
    view.destroy();
  });

  test('explains a refused undo and keeps the button for another try', async () => {
    succeeds();
    refusesDuringGit();
    succeeds();
    const view = await openOffer();
    await press('apply');

    await press('undo');
    expect(shown(view)?.status).toBe('applied');
    expect(failureText()).toBe(REFUSED_DURING_GIT_MESSAGE);

    await press('undo');
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('sends one undo for a double click', async () => {
    succeeds();
    succeeds();
    const view = await openOffer();
    await press('apply');
    view.dispatch({ effects: undoRequestEffect.of(null) });
    view.dispatch({ effects: undoRequestEffect.of(null) });
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(shown(view)).toBeNull();
    view.destroy();
  });
});

const answer = (rewrittenFiles: number, ...warnings: string[]): RenameSymbolResult => ({ rewrittenFiles, updatedReferences: rewrittenFiles, warnings });
const leftTexts = () => [...document.querySelectorAll('[data-testid="rename-suggestion-left"] li')].map((item) => item.textContent);

/** Opens the offer `edition → release` with the server's answers to come, in order. */
async function openOffer(answers: Array<RenameSymbolResult | Error>, overrides: Partial<RenameSuggestionConfig> = {}) {
  const renameSymbol = jest.fn(async (): Promise<RenameSymbolResult> => {
    const next = answers.shift();
    if (next === undefined) throw new Error('no answer prepared');
    if (next instanceof Error) throw next;
    return next;
  });
  const { config } = makeConfig({ renameSymbol, refreshMs: 100, ...overrides });
  const view = mount(':edition:\n:colour:\n\nbody text here\n', config);
  beginRename(view);
  await jest.advanceTimersByTimeAsync(2000);
  expect(shown(view)?.status).toBe('visible');
  return { view, renameSymbol };
}
/** The collaboration server puts the old name back into the open document. */
const definitionComesBack = (view: EditorView) => view.dispatch({ changes: { from: 1, to: 8, insert: 'edition' } });

describe('a rename that left some places unchanged', () => {
  const TYPING = '1 place in chapters/01-welcome.adoc was left unchanged: someone was typing there.';
  const UNCONFIRMED = 'Could not rename in chapters/02-setup.adoc: the collaboration server did not confirm the change.';

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    document.body.innerHTML = '';
  });


  test('names each place and why, and still offers the undo', async () => {
    const { view } = await openOffer([answer(2, TYPING, UNCONFIRMED)]);
    await press('apply');
    expect(widget()?.textContent).toContain('Some places need a look:');
    expect(leftTexts()).toEqual([TYPING, UNCONFIRMED]);
    view.dispatch({ selection: { anchor: 25 } });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(leftTexts()).toEqual([TYPING, UNCONFIRMED]);
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    view.destroy();
  });

  test('does not say it was renamed when nothing was, and can be tried again', async () => {
    const { view } = await openOffer([answer(0, UNCONFIRMED), answer(1)]);
    await press('apply');
    expect(shown(view)?.status).toBe('unconfirmed');
    expect(widget()?.textContent).not.toContain('Renamed');
    expect(failureText()).toBe('The rename could not be completed.');
    expect(leftTexts()).toEqual([UNCONFIRMED]);

    await press('apply');
    expect(widget()?.textContent).toContain('Renamed');
    expect(failureText()).toBeUndefined();
    expect(leftTexts()).toEqual([]);
    view.destroy();
  });

  test('keeps the places to check when a retry or undo fails', async () => {
    const { view } = await openOffer([answer(0, UNCONFIRMED), new TypeError('Failed to fetch'), new TypeError('Failed to fetch')]);
    await press('apply');
    await press('apply');
    expect(failureText()).toContain('could not be reached');
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    await press('undo');
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    view.destroy();
  });

  test('says that no use was left when the server found none', async () => {
    const { view } = await openOffer([answer(0)]);
    await press('apply');
    expect(widget()?.textContent).toContain('No use of edition is left to rename');
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    view.destroy();
  });

  test.each<[string, Record<string, SymbolUsage[]>]>([
    ['all of it was made', {}],
    ['a part of it was made', { edition: [u('G', 'xref', 5)] }],
    ['a default got the new name', { edition: [u('G', 'xref', 5)], release: [u('F', 'definition', 0), u('H', 'definition', 7)] }],
  ])('keeps the reasons and the undo of a rename that was not confirmed, also when %s', async (_case, after) => {
    let uses: Record<string, SymbolUsage[]> = { edition: [u('H', 'definition', 7), u('G', 'xref', 5)] };
    const { view } = await openOffer([answer(0, UNCONFIRMED), new TypeError('Failed to fetch'), answer(2)], {
      findSymbolUsages: async (_project, name) => uses[name] ?? [],
    });
    await press('apply');
    uses = after;
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    view.dispatch({ selection: { anchor: 25 } });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    await press('apply'); // a second try that fails takes neither button away
    expect(failureText()).toContain('could not be reached');
    await press('undo');
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('offers another try but no undo for a heading that was not confirmed', async () => {
    const renameSymbol = jest.fn(async () => answer(0, UNCONFIRMED));
    const { config } = makeConfig({ renameSymbol, findSymbolUsages: async (_project, name) => (name === '_intro' ? [u('G', 'xref', 5)] : []) });
    const view = mount('== Intro\n', config);
    view.dispatch({ selection: { anchor: 5 } });
    view.dispatch({ changes: { from: 3, to: 8, insert: 'Overview' }, selection: { anchor: 5 } });
    await jest.advanceTimersByTimeAsync(2000);
    await press('apply');
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    expect(document.querySelector('[data-testid="rename-suggestion-apply"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).toBeNull();
    view.destroy();
  });

  test('stays open after an undo that left a place, and undoes the rest on another try', async () => {
    const { view, renameSymbol } = await openOffer([answer(3), answer(2, TYPING), answer(0, TYPING), answer(1)]);
    await press('apply');
    await press('undo');
    definitionComesBack(view);
    expect(widget()?.textContent).toContain('Undone');
    expect(leftTexts()).toEqual([TYPING]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(leftTexts()).toEqual([TYPING]);

    // The definition reads the old name again, so the server is asked for the other places only.
    await press('undo');
    expect(renameSymbol).toHaveBeenLastCalledWith('p1', expect.objectContaining({ oldName: 'release', newName: 'edition', definitionAlreadyRenamed: true }));
    expect(widget()?.textContent).toContain('Undone');
    expect(leftTexts()).toEqual([TYPING]);

    await press('undo');
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('keeps the rename when an undo changed nothing', async () => {
    const { view, renameSymbol } = await openOffer([answer(3), answer(0, UNCONFIRMED), answer(3)]);
    await press('apply');
    await press('undo');
    expect(shown(view)?.status).toBe('applied');
    expect(failureText()).toBe('The undo could not be completed.');
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    await press('undo');
    expect(renameSymbol).toHaveBeenLastCalledWith('p1', { symbolKind: 'attribute', oldName: 'release', newName: 'edition', continuesRename: true });
    expect(shown(view)).toBeNull();
    view.destroy();
  });

  test('explains a refused second try of an undo beside the places that are left', async () => {
    const { view } = await openOffer([answer(3), answer(2, TYPING), new TypeError('Failed to fetch')]);
    await press('apply');
    await press('undo');
    await press('undo');
    expect(failureText()).toContain('could not be reached');
    expect(leftTexts()).toEqual([TYPING]);
    view.destroy();
  });

  test('makes way for a new offer when the author renames the definition again after a partial undo', async () => {
    const { view } = await openOffer([answer(3), answer(2, TYPING)], {
      findSymbolUsages: async (_project, name) => (name === 'edition' ? [u('G', 'xref', 5)] : []),
    });
    await press('apply');
    await press('undo');
    definitionComesBack(view);
    view.dispatch({ selection: { anchor: 5 } });
    view.dispatch({ changes: { from: 1, to: 8, insert: 'version' }, selection: { anchor: 5 } });
    expect(widget()).toBeNull();
    view.destroy();
  });

  test('is told also when another offer opened while the undo ran', async () => {
    let finish!: (result: RenameSymbolResult) => void;
    const { view, renameSymbol } = await openOffer([answer(3)]);
    await press('apply');
    renameSymbol.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await press('undo');
    view.dispatch({
      effects: setSuggestionEffect.of({
        candidate: { kind: 'attribute', oldName: 'colour', newName: 'color', definitionRange: { from: 10, to: 18 } },
        usageCount: 1, fileCount: 1, status: 'visible', collision: false, revalidating: false,
      }),
    });
    finish(answer(2, TYPING));
    await flush();
    expect(leftTexts()).toEqual([TYPING]);
    view.destroy();
  });

  test('keeps the undo when a retry finds another name in the definition', async () => {
    const { view, renameSymbol } = await openOffer([answer(0, UNCONFIRMED)]);
    await press('apply');
    view.dispatch({ changes: { from: 8, to: 8, insert: 's' }, selection: { anchor: 9 } });
    await press('apply');
    expect(renameSymbol).toHaveBeenCalledTimes(1);
    expect(failureText()).toBe('The definition does not read “release” any more.');
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    view.destroy();
  });

  test('an undo knows the old attribute name in another letter case', async () => {
    const { view, renameSymbol } = await openOffer([answer(3), answer(2)]);
    await press('apply');
    view.dispatch({ changes: { from: 1, to: 8, insert: 'Edition' } });
    await press('undo');
    expect(renameSymbol).toHaveBeenLastCalledWith('p1', expect.objectContaining({ definitionAlreadyRenamed: true }));
    view.destroy();
  });

  test('is told also when the box was closed while the undo ran', async () => {
    let finish!: (result: RenameSymbolResult) => void;
    const { view, renameSymbol } = await openOffer([answer(3)]);
    await press('apply');
    renameSymbol.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await press('undo');
    await press('dismiss');
    finish(answer(2, TYPING));
    await flush();
    expect(leftTexts()).toEqual([TYPING]);
    view.destroy();
  });
  test('keeps the places a rename left apart from an undo that failed', async () => {
    const { view } = await openOffer([answer(2, TYPING), new TypeError('Failed to fetch'), answer(0, UNCONFIRMED)]);
    await press('apply');
    await press('undo');
    expect(widget()?.textContent).toMatch(/^Renamed.*need a look:.*typing there\..*could not be reached/);
    await press('undo');
    expect(widget()?.textContent).toMatch(/^Renamed.*need a look:.*typing there\..*The undo could not be completed\..*02-setup/);
    view.destroy();
  });

  test('is told also when the change shows up before the server fails to confirm it', async () => {
    let finish!: (result: RenameSymbolResult) => void;
    let uses: SymbolUsage[] = [u('F', 'definition', 0), u('G', 'xref', 5)];
    const { view, renameSymbol } = await openOffer([], {
      findSymbolUsages: async (_project, name) => (name === 'edition' ? uses : []),
    });
    renameSymbol.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await press('apply');
    uses = [];
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await flush();
    finish(answer(0, UNCONFIRMED));
    await flush();
    expect(leftTexts()).toEqual([UNCONFIRMED]);
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    view.destroy();
  });

  test('comes back at the definition when the text above it changed after the box was closed', async () => {
    let finish!: (result: RenameSymbolResult) => void;
    const { view, renameSymbol } = await openOffer([answer(3)]);
    await press('apply');
    renameSymbol.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await press('undo');
    await press('dismiss');
    view.dispatch({ changes: { from: 0, insert: 'A line above.\n\n' } });
    view.dispatch({ changes: { from: 16, to: 23, insert: 'edition' } });
    finish(answer(2, TYPING));
    await flush();
    const at = shown(view)!.candidate.definitionRange;
    expect(view.state.doc.lineAt(at.to).text).toBe(':edition:');
    renameSymbol.mockResolvedValueOnce(answer(1));
    await press('undo');
    expect(renameSymbol).toHaveBeenLastCalledWith('p1', expect.objectContaining({ definitionAlreadyRenamed: true }));
    view.destroy();
  });
  test('stays after a partial undo when the cursor goes to another definition on the line', async () => {
    const renameSymbol = jest.fn<Promise<RenameSymbolResult>, []>().mockResolvedValueOnce(answer(2)).mockResolvedValueOnce(answer(1, TYPING));
    const { config } = makeConfig({ renameSymbol, findSymbolUsages: async (_project, name) => (name === 'intro' ? [u('G', 'xref', 5)] : []) });
    const view = mount('[[intro]][[start]]\n', config);
    view.dispatch({ selection: { anchor: 4 } });
    view.dispatch({ changes: { from: 2, to: 7, insert: 'opening' }, selection: { anchor: 4 } });
    await jest.advanceTimersByTimeAsync(2000);
    await press('apply');
    await press('undo');
    view.dispatch({ changes: { from: 2, to: 9, insert: 'intro' } });
    view.dispatch({ selection: { anchor: 13 } });
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'A line by someone else.' } });
    expect(leftTexts()).toEqual([TYPING]);
    view.destroy();
  });
  test('a retry asks the definition itself when the cursor is elsewhere', async () => {
    const { view, renameSymbol } = await openOffer([answer(0, UNCONFIRMED)]);
    await press('apply');
    view.dispatch({ changes: { from: 1, to: 8, insert: 'version' } });
    view.dispatch({ selection: { anchor: 25 } });
    await press('apply');
    expect(renameSymbol).toHaveBeenCalledTimes(1);
    expect(failureText()).toBe('The definition does not read “release” any more.');
    view.destroy();
  });

  test('stays when the author goes to another definition, until that one has an offer', async () => {
    const { view } = await openOffer([answer(2, TYPING)], {
      findSymbolUsages: async (_project, name) => (name === 'edition' || name === 'colour' ? [u('G', 'xref', 5)] : []),
    });
    await press('apply');
    view.dispatch({ selection: { anchor: 12 } });
    expect(leftTexts()).toEqual([TYPING]);
    view.dispatch({ changes: { from: 11, to: 17, insert: 'color' }, selection: { anchor: 12 } });
    expect(leftTexts()).toEqual([TYPING]);
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)).toMatchObject({ status: 'visible', candidate: { oldName: 'colour', newName: 'color' } });
    view.destroy();
  });
  test.each<['apply' | 'undo', RenameSymbolResult[]]>([
    ['apply', [answer(0, UNCONFIRMED)]],
    ['undo', [answer(3), answer(2, TYPING)]],
  ])('another definition renamed during a second %s gets its offer', async (button, answers) => {
    const { view, renameSymbol } = await openOffer(answers, {
      findSymbolUsages: async (_project, name) => (name === 'edition' || name === 'colour' ? [u('G', 'xref', 5)] : []),
    });
    await press('apply');
    if (button === 'undo') await press('undo');
    let finish!: (result: RenameSymbolResult) => void;
    renameSymbol.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await press(button);
    view.dispatch({ selection: { anchor: 12 } });
    view.dispatch({ changes: { from: 11, to: 17, insert: 'color' }, selection: { anchor: 12 } });
    // The undo ends when the offer is there, the rename while the name is being typed.
    if (button === 'undo') await jest.advanceTimersByTimeAsync(2000);
    finish(answer(1));
    await flush();
    await jest.advanceTimersByTimeAsync(2000);
    expect(shown(view)).toMatchObject({ status: 'visible', candidate: { oldName: 'colour', newName: 'color' } });
    view.destroy();
  });

  test('stays when the author goes to another definition after a retry failed', async () => {
    const { view } = await openOffer([answer(0, UNCONFIRMED), new TypeError('Failed to fetch')]);
    await press('apply');
    await press('apply');
    view.dispatch({ selection: { anchor: 12 } });
    expect(failureText()).toContain('could not be reached');
    expect(document.querySelector('[data-testid="rename-suggestion-undo"]')).not.toBeNull();
    view.destroy();
  });

  test('a lookup that ends after the rename does not replace its undo, also when the definition moved', async () => {
    let answerLookup: (() => void) | undefined;
    let slow = false;
    const { config } = makeConfig({
      renameSymbol: async () => answer(3),
      refreshMs: 100,
      findSymbolUsages: async (_project, name) => {
        if (slow) await new Promise<void>((resolve) => { answerLookup = resolve; });
        slow = false;
        return name === 'edition' ? [u('G', 'xref', 5)] : [];
      },
    });
    const view = mount('= Book\n:edition:\n', config);
    view.dispatch({ selection: { anchor: 10 } });
    view.dispatch({ changes: { from: 8, to: 15, insert: 'release' }, selection: { anchor: 10 } });
    await jest.advanceTimersByTimeAsync(2000);
    slow = true;
    view.dispatch({ effects: contentChangedRefreshEffect.of(null) });
    await jest.advanceTimersByTimeAsync(100);
    await press('apply');
    view.dispatch({ changes: { from: 6, insert: '\nAda' } });
    answerLookup?.();
    await flush();
    expect(shown(view)?.status).toBe('applied');
    view.destroy();
  });
});
