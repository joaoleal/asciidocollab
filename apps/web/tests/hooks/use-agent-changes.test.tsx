import { act, renderHook, waitFor } from '@testing-library/react';
import * as Y from 'yjs';
import type { AgentChangeDto } from '@asciidocollab/shared';
import { useAgentChanges } from '@/hooks/use-agent-changes';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import { encodeRelativePositions } from '@/lib/review/anchor';
import { COLLAB_YTEXT_KEY } from '@/components/editor/editor-collab-extensions';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
  },
}));

const FILE = 'f1';
const CONTENT_CHANGED = { type: 'content-changed' as const, fileNodeId: FILE };

/** A shared document with a text. */
function shared(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText(COLLAB_YTEXT_KEY).insert(0, text);
  return doc;
}

/** The record of an agent's change to a stretch of the document. */
function record(doc: Y.Doc, from: number, to: number, id = 'c1'): AgentChangeDto {
  const text = doc.getText(COLLAB_YTEXT_KEY);
  const passage = encodeRelativePositions(Y.createRelativePositionFromTypeIndex(text, from), Y.createRelativePositionFromTypeIndex(text, to));
  return { id, relPos: passage, agentName: 'Writer', actsFor: 'Ana', appliedAt: '2026-12-20T10:00:00.000Z' };
}

/** Answers every fetch with the changes given. */
function serve(...changes: AgentChangeDto[]): jest.Mock {
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ changes }) });
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/** Runs the hook on a document. */
function run(doc: Y.Doc | null, fileNodeId: string | null = FILE) {
  return renderHook((props: { doc: Y.Doc | null; fileNodeId: string | null }) => useAgentChanges('p1', props.fileNodeId, props.doc), {
    initialProps: { doc, fileNodeId },
  });
}

describe('useAgentChanges', () => {
  it('reads the changes of the open file and finds their place in it', async () => {
    const doc = shared('One two three.');
    const fetchMock = serve(record(doc, 4, 7));
    const { result } = run(doc);
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0]).toMatchObject({ id: 'c1', from: 4, to: 7, agentName: 'Writer', actsFor: 'Ana' });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/projects/p1/files/f1/agent-changes');
  });

  it('finds the place again after someone edits the text', async () => {
    const doc = shared('One two three.');
    serve(record(doc, 4, 7));
    const { result } = run(doc);
    await waitFor(() => expect(result.current).toHaveLength(1));
    act(() => doc.getText(COLLAB_YTEXT_KEY).insert(0, 'Zero '));
    await waitFor(() => expect(result.current[0]).toMatchObject({ from: 9, to: 12 }));
  });

  it('leaves out what a person types where an agent only removed something', async () => {
    const doc = shared('One three.');
    const text = doc.getText(COLLAB_YTEXT_KEY);
    // The way the server anchors a stretch: neither end takes in what is typed beside it.
    const passage = encodeRelativePositions(Y.createRelativePositionFromTypeIndex(text, 4), Y.createRelativePositionFromTypeIndex(text, 4, -1));
    serve({ ...record(doc, 4, 4), relPos: passage });
    const { result } = run(doc);
    await waitFor(() => expect(result.current).toMatchObject([{ from: 4, to: 4 }]));
    act(() => text.insert(4, 'two '));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(result.current).toMatchObject([{ from: 4, to: 4 }]);
  });

  it('shows a change once the text it names has arrived', async () => {
    const source = shared('One two three.');
    const fetchMock = serve(record(source, 4, 7));
    const doc = new Y.Doc();
    const { result } = run(doc);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => undefined);
    expect(result.current).toEqual([]);
    act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(source)));
    await waitFor(() => expect(result.current).toHaveLength(1));
  });

  it('shows the latest read when an earlier one is answered after it', async () => {
    const doc = shared('One two three.');
    const answers: ((changes: AgentChangeDto[]) => void)[] = [];
    globalThis.fetch = jest.fn().mockImplementation(() => new Promise((resolve) => {
      answers.push((changes) => resolve({ ok: true, status: 200, json: async () => ({ changes }) }));
    }));
    const { result, rerender } = run(doc);
    act(() => eventHandlers.onAgentWorkChanged?.());
    await act(async () => answers[1]([record(doc, 4, 7, 'new')]));
    await act(async () => answers[0]([record(doc, 0, 3, 'old')]));
    expect(result.current.map(({ id }) => id)).toEqual(['new']);

    act(() => eventHandlers.onAgentWorkChanged?.());
    rerender({ doc, fileNodeId: 'f2' });
    await act(async () => answers[3]([record(doc, 8, 13, 'other-file')]));
    await act(async () => answers[2]([record(doc, 0, 3, 'late')]));
    expect(result.current.map(({ id }) => id)).toEqual(['other-file']);
  });

  it('gives the same list while no change moved, so the editor is not redrawn', async () => {
    const doc = shared('One two three.');
    const fetchMock = serve(record(doc, 4, 7));
    const { result } = run(doc);
    await waitFor(() => expect(result.current).toHaveLength(1));
    const shown = result.current;
    await act(async () => eventHandlers.onAgentWorkChanged?.());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(shown);
  });

  it('stops listening to the text once the file is closed', () => {
    const doc = shared('One two three.');
    serve(record(doc, 4, 7));
    const text = doc.getText(COLLAB_YTEXT_KEY);
    const observe = jest.spyOn(text, 'observe');
    const unobserve = jest.spyOn(text, 'unobserve');
    run(doc).unmount();
    expect(unobserve).toHaveBeenCalledWith(observe.mock.calls[0][0]);
  });

  it('leaves out a record that names no place', async () => {
    const doc = shared('One two three.');
    serve({ ...record(doc, 4, 7, 'broken'), relPos: 'AAAA' }, record(doc, 0, 3, 'good'));
    const { result } = run(doc);
    await waitFor(() => expect(result.current.map(({ id }) => id)).toEqual(['good']));
  });

  it('reads again when this file was saved, an agent moved on or the events were interrupted, not for another file', async () => {
    const doc = shared('One two three.');
    const fetchMock = serve();
    run(doc);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => eventHandlers.onContentChanged?.({ ...CONTENT_CHANGED, fileNodeId: 'f2' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => eventHandlers.onContentChanged?.(CONTENT_CHANGED));
    await act(async () => eventHandlers.onAgentWorkChanged?.());
    await act(async () => eventHandlers.onAgentsChanged?.());
    await act(async () => eventHandlers.onConnected?.());
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['the server answers with an error', () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) })],
    ['the network fails', () => Promise.reject(new Error('offline'))],
  ])('keeps the marks it has when %s', async (_case, answer) => {
    const doc = shared('One two three.');
    const fetchMock = serve(record(doc, 4, 7));
    const { result } = run(doc);
    await waitFor(() => expect(result.current).toHaveLength(1));
    fetchMock.mockImplementation(answer);
    await act(async () => eventHandlers.onContentChanged?.(CONTENT_CHANGED));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current).toHaveLength(1);
  });

  it('shows nothing when the first read fails', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    globalThis.fetch = fetchMock;
    const { result } = run(shared('One.'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current).toEqual([]);
  });

  it('drops one file’s marks when another is opened, and asks nothing without a shared document', async () => {
    const doc = shared('One two three.');
    const fetchMock = serve(record(doc, 4, 7));
    const { result, rerender } = run(doc);
    await waitFor(() => expect(result.current).toHaveLength(1));
    fetchMock.mockClear();
    rerender({ doc: null, fileNodeId: 'f2' });
    expect(result.current).toEqual([]);
    rerender({ doc, fileNodeId: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
