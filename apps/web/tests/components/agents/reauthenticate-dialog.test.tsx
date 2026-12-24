import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReauthenticateDialog } from '@/components/agents/reauthenticate-dialog';
import { API_BASE_URL } from '@/lib/api/base-url';

const onOpenChange = jest.fn();
const onReauthenticated = jest.fn();

/**
 * Shows the dialog with a scripted answer from the server.
 *
 * @param answer - What the request resolves or rejects with.
 * @returns The fetch double.
 */
function renderDialog(answer: Partial<Response> | Error): jest.Mock {
  const fetchMock = jest.fn();
  if (answer instanceof Error) fetchMock.mockRejectedValue(answer);
  else fetchMock.mockResolvedValue(answer);
  globalThis.fetch = fetchMock;
  render(<ReauthenticateDialog open reason="Giving Writer more access needs your password." onOpenChange={onOpenChange} onReauthenticated={onReauthenticated} />);
  return fetchMock;
}

/** Types a password and sends it. */
function enter(password: string): void {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm password' }));
}

beforeEach(() => {
  onOpenChange.mockReset();
  onReauthenticated.mockReset();
});

describe('ReauthenticateDialog', () => {
  it('sends the password, then tells the caller and closes', async () => {
    const fetchMock = renderDialog({ ok: true, status: 200, json: async () => ({ reauthenticatedAt: '2026-12-20T12:00:00.000Z' }) });
    expect(screen.getByRole('dialog', { name: /enter your password again/i })).toHaveAccessibleDescription('Giving Writer more access needs your password.');
    enter('correct horse');
    await waitFor(() => expect(onReauthenticated).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_BASE_URL}/auth/reauthenticate`);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ password: 'correct horse' }) });
  });

  it('cannot be sent without a password', () => {
    const fetchMock = renderDialog({ ok: true, status: 200, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm password' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the password is wrong', { ok: false, status: 401, json: async () => ({ error: { code: 'INVALID_PASSWORD', message: 'The password is not right' } }) }, /The password is not right/],
    ['the network fails', new Error('offline'), /offline/],
  ])('says so and stays open when %s', async (_case, answer, message) => {
    renderDialog(answer);
    enter('wrong');
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(onReauthenticated).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Confirm password' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('is cancelled without sending anything', () => {
    const fetchMock = renderDialog({ ok: true, status: 200, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
