import { act, fireEvent, render, screen } from '@testing-library/react';
import { SuggestionComposer } from '@/components/review/suggestion-composer';

const TARGET = { fileId: 'f1', anchor: { relPos: 'AAEC', quote: { prefix: '', exact: 'old', suffix: '' }, lineHint: 3 } };
const fetchMock = jest.fn();
const onSubmitted = jest.fn();
const onCancel = jest.fn();

beforeEach(() => {
  for (const mock of [fetchMock, onSubmitted, onCancel]) mock.mockReset();
  globalThis.fetch = fetchMock;
  render(<SuggestionComposer projectId="p1" target={TARGET} onSubmitted={onSubmitted} onCancel={onCancel} />);
});

function write(name: RegExp, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
}

async function submit() {
  await act(async () => fireEvent.click(screen.getByTestId('suggestion-composer-submit')));
}

describe('SuggestionComposer', () => {
  it('starts from the selected text and sends the changed one with the reason', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: 's1' }) });
    expect(screen.getByRole('textbox', { name: 'Suggested text' })).toHaveValue('old');
    write(/Suggested text/, ' new\n');
    write(/Reason/, ' Clearer. ');
    await submit();
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/projects/p1/suggestions');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ ...TARGET, text: ' new\n', rationale: 'Clearer.' });
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it('sends nothing while the text is unchanged, and an empty text as a deletion', async () => {
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Suggested text' }), { key: 'Enter', ctrlKey: true });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: 's1' }) });
    write(/Suggested text/, '');
    expect(screen.getByTestId('suggestion-composer-submit')).toHaveTextContent('Suggest deleting it');
    await act(async () => fireEvent.keyDown(screen.getByRole('textbox', { name: 'Suggested text' }), { key: 'Enter', ctrlKey: true }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ ...TARGET, text: '' });
  });

  it.each([
    ['the server refuses', { ok: false, status: 403, json: async () => ({ error: { code: 'forbidden', message: 'You may not edit.' } }) }, 'You may not edit.'],
    ['the network fails', new Error('offline'), 'offline'],
  ])('keeps the text and says why when %s', async (_case, failure, message) => {
    if (failure instanceof Error) fetchMock.mockRejectedValueOnce(failure);
    else fetchMock.mockResolvedValueOnce(failure);
    write(/Suggested text/, 'new');
    await submit();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('textbox', { name: 'Suggested text' })).toHaveValue('new');
    expect(screen.getByTestId('suggestion-composer-submit')).toBeEnabled();
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it('closes with Escape', () => {
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Suggested text' }), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
