import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { SuggestionDto } from '@asciidocollab/shared';
import { SuggestionBulkBar } from '@/components/review/suggestion-bulk-bar';
import { SuggestionCard, type SuggestionCardProperties } from '@/components/review/suggestion-card';
import { HostedSuggestionNotice } from '@/components/review/suggestion-decisions';
import { API_BASE_URL } from '@/lib/api/base-url';
import { pickOption } from '../../helpers/select';
import { DecisionsPage, suggestionDto, untrusted } from '../../helpers/suggestions';

const RLO = String.fromCodePoint(0x20_2E);
const fetchMock = jest.fn();

/** The body of the last request. */
function sent(): unknown {
  return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
}

function answer(body: unknown): Partial<Response> {
  return { ok: true, status: 200, json: async () => body };
}

const NOTHING = { accepted: [], acceptedFiles: [], outdated: [], skipped: [] };

function show(suggestion: SuggestionDto, more: Partial<SuggestionCardProperties> = {}, canDecide = true) {
  render(
    <DecisionsPage canDecide={canDecide}>
      <SuggestionCard suggestion={suggestion} {...more} />
    </DecisionsPage>,
  );
}

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(answer(NOTHING));
  globalThis.fetch = fetchMock;
});

describe('SuggestionCard', () => {
  it('shows the agent, whom it acts for, who asked, the proposal, the reason and the words that change', () => {
    show(suggestionDto({ askedBy: 'Vera' }), { showFile: true });
    const card = screen.getByRole('group', { name: 'Suggestion of Writer' });
    expect(within(card).getByRole('img', { name: 'AI agent Writer for Eddie' })).toBeInTheDocument();
    expect(card).toHaveTextContent('asked by Vera');
    expect(card).toHaveTextContent('docs/install.adoc, line 7');
    expect(card).toHaveTextContent('Clearer words');
    expect(card).toHaveTextContent('Easier to read.');
    expect(within(card).getByText('old').closest('del')).not.toBeNull();
    expect(within(card).getByText('new').closest('ins')).not.toBeNull();
  });

  it('shows a person as the author of their own suggestion, with its own reason', () => {
    show(suggestionDto({ author: { displayName: 'Vera', kind: 'person' }, actsFor: null, proposal: null, grantId: null, rationale: untrusted('Typo.') }));
    const card = screen.getByRole('group', { name: 'Suggestion of Vera' });
    expect(within(card).queryByTestId('agent-badge')).toBeNull();
    expect(card).toHaveTextContent('Typo.');
    expect(within(card).queryByRole('button', { name: 'Reject with a reason' })).toBeNull();
  });

  it('leads to the comment it answers', () => {
    const onSelect = jest.fn();
    show(suggestionDto({ answersThreadId: 't1' }), { answers: { id: 't1', body: 'Please shorten this' }, onSelect });
    fireEvent.click(screen.getByRole('button', { name: 'Answers “Please shorten this”' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('t1');
  });

  it('reads nothing an agent sends as markup, and names characters nobody can see', () => {
    show(suggestionDto({ rationale: untrusted('<b>bold</b> *strong*'), text: untrusted(`The new${RLO} text`) }));
    expect(screen.getByTestId('suggestion-rationale')).toHaveTextContent('<b>bold</b> *strong*');
    expect(screen.getByRole('img', { name: 'Right-to-left override (U+202E)' })).toHaveTextContent('RLO');
  });

  it('collapses a change over three lines to its size and first lines until it is opened', () => {
    show(suggestionDto({ expected: untrusted('a\nb\nc\nd'), text: untrusted('a\nB\nc\nd\nlast') }));
    expect(screen.getByText('Replaces 4 lines with 5')).toBeInTheDocument();
    expect(screen.queryByText(/last/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByRole('group', { name: 'Suggested text' }).textContent).toBe('a\nB\nc\nd\nlast');
    expect(screen.getByRole('group', { name: 'Old text' }).textContent).toBe('a\nb\nc\nd');
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText(/last/)).toBeNull();
  });

  it('accepts and rejects exactly the version shown, in one press', async () => {
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/projects/p1/suggestions/accept');
    expect(sent()).toEqual({ items: [{ id: 's1', updatedAt: '2026-12-20T12:00:00.000Z' }] });
    fetchMock.mockResolvedValue(answer({ rejected: ['s1'], skipped: [] }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reject suggestion' })));
    expect(sent()).toEqual({ items: [{ id: 's1', updatedAt: '2026-12-20T12:00:00.000Z' }] });
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('1 suggestion rejected.');
  });

  it('sends a reason with a rejection, and lets the person think again', async () => {
    fetchMock.mockResolvedValue(answer({ rejected: ['s1'], skipped: [] }));
    show(suggestionDto());
    fireEvent.click(screen.getByRole('button', { name: 'Reject with a reason' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Reason for the agent' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reject with a reason' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason for the agent' }), { target: { value: 'Keep the old name.' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reject' })));
    expect(sent()).toMatchObject({ reason: 'Keep the old name.' });
  });

  it.each([
    ['the text now there', 'The odd text', 'The odd text'],
    ['that its place is gone', null, 'no longer in the file'],
  ])('marks a suggestion whose text changed as outdated with %s, and offers no accept', (_case, currentText, expected) => {
    show(suggestionDto(), { currentText });
    expect(screen.getByTestId('suggestion-outdated')).toHaveTextContent(expected);
    expect(screen.queryByRole('button', { name: 'Accept suggestion' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject suggestion' })).toBeEnabled();
  });

  it('says why a suggestion is outdated although its text did not change, and where to look when nobody knows', () => {
    show(suggestionDto({ outcome: 'OUTDATED' }), { currentText: 'The old text' });
    expect(screen.getByTestId('suggestion-outdated')).toHaveTextContent('waited too long');
    show(suggestionDto({ id: 's2', outcome: 'OUTDATED' }));
    expect(screen.getAllByTestId('suggestion-outdated')[1]).toHaveTextContent('Open the file');
  });

  it('shows the text an accept found in place of the expected one', async () => {
    fetchMock.mockResolvedValue(answer({ ...NOTHING, outdated: [{ id: 's1', current: 'The odd text' }] }));
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getByTestId('suggestion-current')).toHaveTextContent('The odd text');
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('0 suggestions applied, 1 outdated because the text changed.');
  });

  it('shows viewers everything but the controls', () => {
    show(suggestionDto(), {}, false);
    expect(screen.getByRole('group', { name: 'Suggestion of Writer' })).toHaveTextContent('Easier to read.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('waits while somebody else is accepting it', () => {
    show(suggestionDto({ outcome: 'ACCEPTING' }));
    expect(screen.getByRole('button', { name: 'Accept suggestion' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Reject suggestion' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('moves the focus to the next card of its own list with a decision', async () => {
    render(
      <DecisionsPage>
        <section>
          <SuggestionCard suggestion={suggestionDto()} />
          <SuggestionCard suggestion={suggestionDto({ id: 's2', author: { displayName: 'Next', kind: 'agent' } })} />
        </section>
        <section>
          <SuggestionCard suggestion={suggestionDto({ id: 's3', author: { displayName: 'Elsewhere', kind: 'agent' } })} />
        </section>
      </DecisionsPage>,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Accept suggestion' });
    await act(async () => fireEvent.click(first));
    expect(screen.getByRole('group', { name: 'Suggestion of Next' })).toHaveFocus();
    await act(async () => fireEvent.click(second));
    expect(screen.getByRole('group', { name: 'Suggestion of Writer' })).toHaveFocus();
  });
});

describe('a suggestion about a whole file', () => {
  const PNG = { mediaType: 'image/png' };

  it('shows the image it replaces beside the new one, both from the served addresses, and no text change', () => {
    show(suggestionDto({ op: 'REPLACE_BINARY', fileId: 'f9', filePath: 'images/cover.png', line: null, expected: untrusted(''), text: null, image: { ...PNG, replacedFileId: 'f9' } }));
    const card = screen.getByRole('group', { name: 'Suggestion of Writer' });
    expect(within(card).getByRole('img', { name: 'Current image' })).toHaveAttribute('src', `${API_BASE_URL}/projects/p1/assets/f9`);
    expect(within(card).getByRole('img', { name: 'New image' })).toHaveAttribute('src', `${API_BASE_URL}/projects/p1/suggestions/s1/image`);
    expect(within(card).getByTestId('suggestion-file-path')).toHaveTextContent('images/cover.png');
    expect(card).toHaveTextContent('New content for');
    expect(card.querySelector('del, ins')).toBeNull();
  });

  it('shows a new image alone, under its path with every character visible', () => {
    show(suggestionDto({ op: 'ADD_BINARY', fileId: null, filePath: `images/cover${RLO}gnp.png`, line: null, expected: untrusted(''), text: null, image: { ...PNG, replacedFileId: null } }));
    const card = screen.getByRole('group', { name: 'Suggestion of Writer' });
    expect(within(card).getByRole('img', { name: 'New image' })).toHaveAttribute('src', `${API_BASE_URL}/projects/p1/suggestions/s1/image`);
    expect(within(card).queryByRole('img', { name: 'Current image' })).toBeNull();
    expect(within(within(card).getByTestId('suggestion-file-path')).getByRole('img', { name: 'Right-to-left override (U+202E)' })).toBeInTheDocument();
    expect(card).toHaveTextContent('New file');
  });

  it('says a binary that is no image has no picture to show', () => {
    show(suggestionDto({ op: 'ADD_BINARY', fileId: null, filePath: 'files/data.zip', line: null, expected: untrusted(''), text: null, image: null }));
    const card = screen.getByRole('group', { name: 'Suggestion of Writer' });
    expect(card.querySelector('img')).toBeNull();
    expect(card).toHaveTextContent('Not an image, so there is nothing to show.');
  });

  it('shows a new text file under its path with every character visible, and its whole text as added', () => {
    show(suggestionDto({ op: 'CREATE_FILE', fileId: null, filePath: `appendix${RLO}.adoc`, line: null, expected: untrusted(''), text: untrusted('= Appendix') }));
    const card = screen.getByRole('group', { name: 'Suggestion of Writer' });
    expect(within(within(card).getByTestId('suggestion-file-path')).getByRole('img', { name: 'Right-to-left override (U+202E)' })).toBeInTheDocument();
    expect(card).toHaveTextContent('New file');
    expect(within(card).getByText('= Appendix').closest('ins')).not.toBeNull();
  });

  it('counts an accepted file as applied, with no Undo for it', async () => {
    fetchMock.mockResolvedValue(answer({ ...NOTHING, acceptedFiles: [{ id: 's1', fileId: 'f7', path: 'appendix.adoc' }] }));
    render(
      <DecisionsPage>
        <SuggestionCard suggestion={suggestionDto({ op: 'CREATE_FILE', fileId: null, filePath: 'appendix.adoc', line: null, expected: untrusted(''), text: untrusted('= Appendix') })} />
        <HostedSuggestionNotice />
      </DecisionsPage>,
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('1 suggestion applied.');
    expect(screen.queryByTestId('suggestion-undo')).toBeNull();
  });

  it('says why a file suggestion no longer applies, without talking of text in a file', async () => {
    fetchMock.mockResolvedValue(answer({ ...NOTHING, outdated: [{ id: 's1', current: null }] }));
    show(suggestionDto({ op: 'REPLACE_BINARY', fileId: 'f9', filePath: 'images/cover.png', line: null, expected: untrusted(''), text: null, image: { ...PNG, replacedFileId: 'f9' } }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getByTestId('suggestion-outdated')).toHaveTextContent('Outdated: the file changed, its path was taken, or the new content expired.');
    expect(screen.getByTestId('suggestion-outdated')).not.toHaveTextContent('no longer in the file');
    expect(screen.queryByRole('button', { name: 'Accept suggestion' })).toBeNull();
  });
});

describe('the notice of a decision', () => {
  const APPLIED = { accepted: [{ id: 's1', fileId: 'f1', range: 'AAEC', text: 'The new text', replaced: 'The old text' }], acceptedFiles: [], outdated: [], skipped: [{ id: 's9', reason: 'missing' }] };

  it('undoes the accept with the ranges it kept', async () => {
    fetchMock.mockResolvedValueOnce(answer(APPLIED)).mockResolvedValueOnce(answer({ undone: 1, left: [] }));
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('1 suggestion applied, 1 skipped because they changed or are gone.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(fetchMock.mock.calls[1]?.[0]).toContain('/projects/p1/suggestions/undo-accept');
    expect(sent()).toEqual({ changes: [{ fileId: 'f1', range: 'AAEC', expected: 'The new text', replacement: 'The old text' }] });
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('1 change taken back.');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close notice' }));
    expect(screen.queryByTestId('suggestion-notice')).toBeNull();
  });

  it.each([
    ['the server refuses', { ok: false, status: 409, json: async () => ({ error: { code: 'git_operation_in_progress', message: 'Git is busy.' } }) }, 'Git is busy.'],
    ['the network fails', new Error('offline'), 'offline'],
  ])('says so when %s, and the card can be pressed again', async (_case, failure, message) => {
    if (failure instanceof Error) fetchMock.mockRejectedValueOnce(failure);
    else fetchMock.mockResolvedValueOnce(failure);
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Accept suggestion' })).toBeEnabled();
  });

  it('has no Close from the moment an undo starts, since the decisions wait for it', async () => {
    const undone = Promise.withResolvers<Partial<Response>>();
    fetchMock.mockResolvedValueOnce(answer(APPLIED)).mockReturnValueOnce(undone.promise);
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('Undoing');
    expect(screen.queryByRole('button', { name: 'Close notice' })).toBeNull();
    await act(async () => undone.resolve(answer({ undone: 1, left: [] })));
    expect(screen.getByRole('button', { name: 'Close notice' })).toBeInTheDocument();
  });

  it('says the undo is still running while the server asks to wait', async () => {
    const limited = { ok: false, status: 429, json: async () => ({ error: { code: 'RATE_LIMITED', message: 'Too many requests', retryAfter: 60 } }) };
    fetchMock.mockResolvedValueOnce(answer(APPLIED)).mockResolvedValueOnce(limited);
    show(suggestionDto());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(screen.getByTestId('suggestion-notice')).toHaveTextContent('Undoing: 0 of 1 change taken back. Keep this page open until the rest is done.');
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('button', { name: 'Close notice' })).toBeNull();
  });

  it('stands in the dialog that hosts it, and only there', async () => {
    fetchMock.mockResolvedValueOnce(answer(APPLIED));
    render(
      <DecisionsPage>
        <div data-testid="dialog">
          <HostedSuggestionNotice />
          <SuggestionCard suggestion={suggestionDto()} />
        </div>
      </DecisionsPage>,
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' })));
    expect(screen.getAllByTestId('suggestion-notice')).toHaveLength(1);
    expect(within(screen.getByTestId('dialog')).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });
});

/** The ids of the last request. */
function sentIds(): string[] {
  const body = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
  return body.items.map((item: { id: string }) => item.id);
}

describe('SuggestionBulkBar', () => {
  const OTHER = { id: 'pr2', title: untrusted('Shorter'), rationale: untrusted('') };
  const SHOWN = [
    suggestionDto({ id: 's1' }),
    suggestionDto({ id: 's2' }),
    suggestionDto({ id: 's3', proposal: OTHER, outcome: 'OUTDATED' }),
    suggestionDto({ id: 's4', proposal: OTHER }),
  ];

  function showBar(suggestions: SuggestionDto[], canDecide = true) {
    render(
      <DecisionsPage canDecide={canDecide}>
        <SuggestionBulkBar suggestions={suggestions} />
      </DecisionsPage>,
    );
  }

  it('accepts every open one shown and rejects outdated ones too, without asking again', async () => {
    showBar(SHOWN);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept 3' })));
    expect(sentIds()).toEqual(['s1', 's2', 's4']);
    fetchMock.mockResolvedValue(answer({ rejected: [], skipped: [] }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reject 4' })));
    expect(sentIds()).toEqual(['s1', 's2', 's3', 's4']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps to one proposal when asked to', async () => {
    showBar(SHOWN);
    pickOption(screen.getByRole('combobox', { name: 'Which suggestions' }), 'Shorter (2)');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept 1' })));
    expect(sentIds()).toEqual(['s4']);
  });

  it('is not there for viewers or for a single suggestion', () => {
    showBar(SHOWN, false);
    showBar(SHOWN.slice(0, 1));
    expect(screen.queryByTestId('suggestion-bulk-bar')).toBeNull();
  });
});
