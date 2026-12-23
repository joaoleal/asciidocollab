import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CommentComposer } from '@/components/review/composer';

const anchor = { quote: { prefix: '', exact: 'x', suffix: '' }, lineHint: 1 };
const CANDIDATES = {
  members: [
    { id: 'u1', displayName: 'Ana', avatarKey: null, email: 'ana@example.com' },
    { id: 'u2', displayName: 'Ana Silva', avatarKey: null, email: 'silva@example.com' },
  ],
  agents: [{ grantId: 'g1', agentName: 'Writer', userName: 'Ana' }],
};
const fetchMock = jest.fn();

function answer(data: unknown, ok = true): Partial<Response> {
  return { ok, status: ok ? 200 : 500, json: async () => (ok ? { data } : { error: { code: 'INTERNAL', message: 'boom' } }) };
}

/** The text field, with `value` typed into it. */
function type(value: string): HTMLTextAreaElement {
  const field = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(field, { target: { value } });
  field.setSelectionRange(value.length, value.length);
  fireEvent.select(field);
  return field;
}

/** The bodies sent with a write. */
function written(): unknown[] {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)));
}

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url: string) => answer(url.includes('/mention-candidates') ? CANDIDATES : {}));
  globalThis.fetch = fetchMock;
});

describe('naming someone in a comment', () => {
  it('lists people and agents apart while a name is typed, and sends whom the text names', async () => {
    render(<CommentComposer mode="new" projectId="p1" documentId="d1" anchor={anchor} />);
    const field = type('Hello @wri');
    const list = await screen.findByRole('listbox', { name: 'People and AI agents' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/mention-candidates?q=wri');
    expect(within(within(list).getByRole('group', { name: 'People' })).getAllByRole('option')).toHaveLength(2);
    fireEvent.click(within(within(list).getByRole('group', { name: 'AI agents' })).getByRole('option', { name: 'Writer for Ana' }));
    expect(field).toHaveValue('Hello @Writer for Ana ');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toEqual([{ kind: 'comment', body: 'Hello @Writer for Ana', anchor, mentions: [{ grantId: 'g1' }] }]));
  });

  it('is operated with the keyboard: arrows move, Enter picks, Escape closes only the list', async () => {
    const onCancel = jest.fn();
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" onCancel={onCancel} />);
    const field = type('@an');
    await screen.findByRole('listbox');
    expect(field).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Ana' }).id);
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(field).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Ana Silva' }).id);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('@Ana Silva ');
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(written()).toEqual([{ body: '@Ana Silva', mentions: [{ userId: 'u2' }] }]));
  });

  it('puts the caret behind the picked name at once, so the next key lands there', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('Ask @ana to look');
    field.setSelectionRange(8, 8);
    fireEvent.select(field);
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('Ask @Ana  to look');
    expect(field.selectionStart).toBe('Ask @Ana '.length);
    expect(field).toHaveFocus();
  });

  it('forgets someone whose name was taken out of the text again', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('@Ana ');
    type('@Ana Silva, look');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toHaveLength(1));
    expect(written()).toEqual([{ body: '@Ana Silva, look', mentions: [{ userId: 'u1' }] }]);
    type('nobody');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]).toEqual({ body: 'nobody' });
  });

  it('takes a longer name for another one: it is still being typed, and names nobody picked before', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('@Ana ');
    const asked = fetchMock.mock.calls.length;
    type('@Anabel');
    await waitFor(() => expect(String(fetchMock.mock.calls[asked]?.[0])).toContain('q=Anabel'));
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toEqual([{ body: '@Anabel' }]));
  });

  it('never picks somebody the name typed meanwhile does not fit, however fast Enter follows', async () => {
    const people = ['Adam', 'Ana'].map((displayName) => ({ id: displayName, displayName, avatarKey: null, email: `${displayName}@example.com` }));
    fetchMock.mockImplementation(async (url: string) => answer(url.includes('/mention-candidates') ? { members: people, agents: [] } : {}));
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@A');
    await screen.findByRole('option', { name: 'Adam' });
    type('@Ana');
    expect(screen.getAllByRole('option').map(({ textContent }) => textContent)).toEqual(['Ana']);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('@Ana ');
    type('@A');
    await screen.findByRole('option', { name: 'Adam' });
    type('@Ax');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('tells a hyphenated name from the shorter one picked before, and still names whose something is', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    type('@Ana-Maria, look');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toEqual([{ body: '@Ana-Maria, look' }]));

    type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    type("@Ana's section");
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]).toEqual({ body: "@Ana's section", mentions: [{ userId: 'u1' }] });
  });

  it('keeps offering names while one that starts like a picked one is typed out', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@ana');
    await screen.findByRole('listbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    type('@Ana and');
    expect(screen.queryByRole('listbox')).toBeNull();
    for (const value of ['@Ana and @An', '@Ana and @Ana', '@Ana and @Ana ', '@Ana and @Ana S']) type(value);
    fireEvent.click(await screen.findByRole('option', { name: 'Ana Silva' }));
    expect(field).toHaveValue('@Ana and @Ana Silva ');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toHaveLength(1));
    expect(written()).toEqual([{ body: '@Ana and @Ana Silva', mentions: [{ userId: 'u2' }, { userId: 'u1' }] }]);
  });

  it('tells two people of the same name apart, and names the one picked last or both', async () => {
    const members = ['one', 'two'].map((id) => ({ id, displayName: 'Ana Silva', avatarKey: null, email: `${id}@example.com` }));
    fetchMock.mockImplementation(async (url: string) => answer(url.includes('/mention-candidates') ? { members, agents: [] } : {}));
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const pick = async (value: string, email: string) => {
      type(value);
      fireEvent.click(await screen.findByRole('option', { name: `Ana Silva ${email}` }));
    };
    await pick('@ana', 'one@example.com');
    await pick('@ana', 'two@example.com');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toEqual([{ body: '@Ana Silva', mentions: [{ userId: 'two' }] }]));

    await pick('@ana', 'one@example.com');
    await pick('@Ana Silva and @ana', 'two@example.com');
    fireEvent.click(screen.getByTestId('review-composer-submit'));
    await waitFor(() => expect(written()).toHaveLength(2));
    expect(written()[1]).toEqual({ body: '@Ana Silva and @Ana Silva', mentions: [{ userId: 'one' }, { userId: 'two' }] });
  });

  it('opens for no address: an @ inside a word names nobody', async () => {
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    type('mail ana@example.com');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers nobody while an item is edited, because editing asks nobody', async () => {
    render(<CommentComposer mode="edit" projectId="p1" itemId="i1" initialBody="" />);
    type('@an');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the server refuses', () => fetchMock.mockResolvedValue(answer(null, false))],
    ['the network fails', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('says so when %s, and the comment can still be written', async (_case, fail) => {
    fail();
    render(<CommentComposer mode="reply" projectId="p1" rootId="r1" />);
    const field = type('@an');
    expect(await screen.findByText('The names could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field).toHaveValue('@an');
    expect(screen.getByTestId('review-composer-submit')).toBeEnabled();
  });
});
