import { render, act } from '@testing-library/react';
import { GRAMMAR_LOAD_PATIENCE_MS, useEditorMount } from '@/hooks/use-editor-mount';
import type { GrammarDialect } from '@/lib/codemirror/harper/dialect';

jest.mock('@/lib/codemirror/asciidoc-language', () => ({ asciidoc: () => [] }));
jest.mock('@/lib/create-harper-worker', () => ({ createHarperEngine: () => ({}) }));

/** The engine as this suite drives it: it stays on `loading` until a test finishes its warm-up. */
const engine = { status: 'loading', listeners: new Set<() => void>(), finish: (): void => undefined, dialectChanges: 0, dialectFails: false, dialectsSent: [] as string[], holdDialect: false };
jest.mock('@/lib/codemirror/harper/harper-worker-client', () => ({
  ...(jest.requireActual('@/lib/codemirror/harper/harper-worker-client') as object),
  createHarperWorkerClient: () => ({
    getStatus: () => engine.status,
    onStatusChange: (listener: () => void) => {
      engine.listeners.add(listener);
      return () => engine.listeners.delete(listener);
    },
    isReady: () => engine.status === 'ready',
    setDialect: async (dialect: string) => {
      engine.dialectChanges += 1;
      engine.dialectsSent.push(dialect);
      if (engine.holdDialect) await new Promise<never>(() => undefined);
      if (engine.dialectFails) throw new Error('worker busy');
    },
    warmUp: () => new Promise<void>((resolve) => { engine.finish = resolve; }),
    lint: async () => [],
    resetWords: async () => undefined,
    importIgnoredLints: async () => undefined,
    dispose: async () => undefined,
  }),
}));

/** Whether each spell-check source the editor installed was switched on, oldest first. */
const spellcheckers: boolean[] = [];
jest.mock('@/lib/codemirror/editor-spellcheck-linter', () => ({
  ...(jest.requireActual('@/lib/codemirror/editor-spellcheck-linter') as object),
  createSpellcheckLinter: (_ignored: unknown, _language: unknown, enabled: boolean) => {
    spellcheckers.push(enabled);
    return [];
  },
}));

const noop = (): void => undefined;

/** How many live grammar sources the editor installed (a view starts with an inert one). */
let grammarLinters = 0;
jest.mock('@/lib/codemirror/editor-grammar-linter', () => ({
  ...(jest.requireActual('@/lib/codemirror/editor-grammar-linter') as object),
  createGrammarLinter: (deps: unknown) => {
    if (deps !== null) grammarLinters += 1;
    return [];
  },
}));

function Harness({ grammarEnabled, remountKey, dialect }: { grammarEnabled: boolean; remountKey?: string; dialect?: GrammarDialect }): React.JSX.Element {
  const result = useEditorMount({
    content: 'Plan the utilisation.\n',
    canEdit: true,
    includePaths: [],
    onDocChange: noop,
    onCursorChange: noop,
    onOutlineChange: noop,
    spellcheckEnabled: true,
    grammarEnabled,
    grammarLanguageIsEnglish: true,
    remountKey,
    ...(dialect && { grammarDialect: dialect }),
  });
  return <div ref={result.containerReference} />;
}

/** Moves the engine to its final status, as the end of its warm-up does. */
async function finishWarmUp(status: 'ready' | 'failed'): Promise<void> {
  await act(async () => {
    engine.status = status;
    for (const listener of engine.listeners) listener();
    engine.finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('the fallback spell checker', () => {
  beforeEach(() => {
    engine.status = 'loading';
    engine.listeners.clear();
    engine.dialectChanges = 0;
    engine.dialectFails = false;
    engine.dialectsSent = [];
    engine.holdDialect = false;
    spellcheckers.length = 0;
    grammarLinters = 0;
  });

  it('stays off while the grammar engine loads and once it runs', async () => {
    await act(async () => { render(<Harness grammarEnabled />); });
    expect(spellcheckers).not.toContain(true);
    await finishWarmUp('ready');
    expect(spellcheckers).not.toContain(true);
  });

  it('checks again in a view rebuilt after a reconnection', async () => {
    const { rerender } = render(<Harness grammarEnabled remountKey="room" />);
    await act(async () => { await Promise.resolve(); });
    await finishWarmUp('ready');
    const installed = grammarLinters;

    await act(async () => { rerender(<Harness grammarEnabled />); });
    await act(async () => { rerender(<Harness grammarEnabled remountKey="room" />); });
    await finishWarmUp('ready');
    expect(grammarLinters).toBeGreaterThan(installed);
  });

  it('covers for a grammar engine that is still loading after a while, until it runs', async () => {
    jest.useFakeTimers();
    try {
      await act(async () => { render(<Harness grammarEnabled />); });
      expect(spellcheckers).not.toContain(true);
      await act(async () => { jest.advanceTimersByTime(GRAMMAR_LOAD_PATIENCE_MS); });
      expect(spellcheckers.at(-1)).toBe(true);
      engine.status = 'ready';
      engine.finish();
      await act(async () => { await jest.runOnlyPendingTimersAsync(); });
      expect(spellcheckers.at(-1)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps covering for a still-loading engine after the view is rebuilt', async () => {
    jest.useFakeTimers();
    try {
      const { rerender } = render(<Harness grammarEnabled remountKey="room" />);
      await act(async () => { jest.advanceTimersByTime(GRAMMAR_LOAD_PATIENCE_MS); });
      expect(spellcheckers.at(-1)).toBe(true);
      await act(async () => { rerender(<Harness grammarEnabled />); });
      await act(async () => { rerender(<Harness grammarEnabled remountKey="room" />); });
      expect(spellcheckers.at(-1)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stays off when grammar checking is switched back on after the engine has been running a while', async () => {
    jest.useFakeTimers();
    try {
      const { rerender } = render(<Harness grammarEnabled />);
      engine.status = 'ready';
      engine.finish();
      await act(async () => { await jest.runOnlyPendingTimersAsync(); });
      await act(async () => { jest.advanceTimersByTime(GRAMMAR_LOAD_PATIENCE_MS * 2); });
      await act(async () => { rerender(<Harness grammarEnabled={false} />); });
      expect(spellcheckers.at(-1)).toBe(true);
      await act(async () => { rerender(<Harness grammarEnabled />); });
      expect(spellcheckers.at(-1)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('covers for a loading engine on time even when the file changes while it waits', async () => {
    jest.useFakeTimers();
    try {
      const { rerender } = render(<Harness grammarEnabled remountKey="first" />);
      await act(async () => { jest.advanceTimersByTime(GRAMMAR_LOAD_PATIENCE_MS - 1000); });
      await act(async () => { rerender(<Harness grammarEnabled remountKey="second" />); });
      await act(async () => { jest.advanceTimersByTime(1000); });
      expect(spellcheckers.at(-1)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the engine\'s settings, and so its cached results, when only the file changes', async () => {
    const { rerender } = render(<Harness grammarEnabled remountKey="first" />);
    await act(async () => { await Promise.resolve(); });
    await finishWarmUp('ready');
    await act(async () => { rerender(<Harness grammarEnabled remountKey="second" />); });
    await finishWarmUp('ready');
    expect(engine.dialectChanges).toBe(0);
  });

  it('tries a dialect change again on the next file when the engine refused it', async () => {
    const { rerender } = render(<Harness grammarEnabled remountKey="first" dialect="en-US" />);
    await act(async () => { await Promise.resolve(); });
    await finishWarmUp('ready');
    engine.dialectFails = true;
    await act(async () => { rerender(<Harness grammarEnabled remountKey="first" dialect="en-GB" />); });
    await finishWarmUp('ready');
    engine.dialectFails = false;
    await act(async () => { rerender(<Harness grammarEnabled remountKey="second" dialect="en-GB" />); });
    await finishWarmUp('ready');
    expect(engine.dialectChanges).toBe(2);
  });

  it('sends the dialect switched back to while the switch away is still pending', async () => {
    const { rerender } = render(<Harness grammarEnabled dialect="en-US" />);
    await act(async () => { await Promise.resolve(); });
    await finishWarmUp('ready');
    engine.holdDialect = true;
    await act(async () => { rerender(<Harness grammarEnabled dialect="en-GB" />); });
    await act(async () => { rerender(<Harness grammarEnabled dialect="en-US" />); });
    expect(engine.dialectsSent).toEqual(['en-GB', 'en-US']);
  });

  it('takes over when the grammar engine fails to load', async () => {
    await act(async () => { render(<Harness grammarEnabled />); });
    await finishWarmUp('failed');
    expect(spellcheckers.at(-1)).toBe(true);
  });

  it('runs from the start when grammar checking is off', async () => {
    await act(async () => { render(<Harness grammarEnabled={false} />); });
    expect(spellcheckers.at(-1)).toBe(true);
  });
});
