import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PendingActionDto } from '@asciidocollab/shared';
import { PendingActionCard } from '@/components/review/pending-action-card';
import { API_BASE_URL } from '@/lib/api/base-url';

function action(overrides: Partial<PendingActionDto> = {}): PendingActionDto {
  return {
    id: 'a1',
    projectId: 'p1',
    kind: 'OVERSIZE_EDIT',
    state: 'PENDING',
    summary: 'Changes docs/a.adoc in 1 place and removes 900 of its 1000 characters.',
    effects: ['Changes docs/a.adoc in 1 place and removes 900 of its 1000 characters.', 'Line 3: removes “Old\ntext”'],
    grantId: 'g1',
    agent: { displayName: 'Writer', kind: 'agent' },
    actsFor: 'Eddie',
    askedBy: 'Vera',
    mayApprove: true,
    mayReject: true,
    decidedBy: null,
    failureReason: null,
    createdAt: '2026-12-20T12:00:00.000Z',
    expiresAt: '2026-12-21T12:00:00.000Z',
    image: null,
    ...overrides,
  };
}

const onDecided = jest.fn();

function renderCard(overrides: Partial<PendingActionDto> = {}, answer?: Partial<Response> | Error, ...later: Partial<Response>[]): jest.Mock {
  const fetchMock = jest.fn();
  if (answer instanceof Error) fetchMock.mockRejectedValue(answer);
  else fetchMock.mockResolvedValueOnce(answer);
  for (const next of later) fetchMock.mockResolvedValueOnce(next);
  globalThis.fetch = fetchMock;
  render(<PendingActionCard action={action(overrides)} onDecided={onDecided} />);
  return fetchMock;
}

const answered = (state: string, failureReason: string | null = null): Partial<Response> => ({
  ok: true,
  status: 200,
  json: async () => ({ state, failureReason }),
});

beforeEach(() => onDecided.mockReset());

describe('PendingActionCard', () => {
  it('names the agent, its user and who asked, and lists every effect with its whole text', () => {
    renderCard();
    const card = screen.getByRole('group', { name: 'Request of Writer' });
    expect(card).toHaveTextContent('Writer for Eddie');
    expect(card).toHaveTextContent('asked by Vera');
    expect(card).toHaveTextContent(`Expires ${new Date('2026-12-21T12:00:00.000Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`);
    const effects = within(card).getAllByRole('listitem').map(({ textContent }) => textContent);
    expect(effects).toEqual(['Changes docs/a.adoc in 1 place and removes 900 of its 1000 characters.', 'Line 3: removes “Old\ntext”']);
  });

  it('shows the words Accept and Reject, as the editor does', () => {
    renderCard();
    expect(screen.getByRole('button', { name: 'Accept request' })).toHaveTextContent('Accept');
    expect(screen.getByRole('button', { name: 'Reject request' })).toHaveTextContent('Reject');
  });

  it('draws characters nobody can see, so that text cannot pose as other text', () => {
    renderCard({ effects: ['Line 1: removes “a\u202Eb”'] });
    expect(screen.getByRole('img', { name: /right-to-left/i })).toBeInTheDocument();
  });

  it.each([
    ['Accept request', '/projects/p1/pending-actions/a1/approve', 'APPLIED', { text: 'Accepted. The change is made.', failed: false }],
    ['Reject request', '/projects/p1/pending-actions/a1/reject', 'REJECTED', { text: 'Rejected. Nothing was changed.', failed: false }],
  ])('decides with "%s"', async (name, url, state, notice) => {
    const fetchMock = renderCard({}, answered(state));
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith(notice));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(url);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
  });

  it('says why an approved change was not made', async () => {
    renderCard({}, answered('FAILED', 'The text was changed after the agent asked.'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept request' }));
    await waitFor(() =>
      expect(onDecided).toHaveBeenCalledWith({ text: 'Accepted, but it was not made: The text was changed after the agent asked.', failed: true }),
    );
  });

  it.each([
    ['the server answers an error', { ok: false, status: 409, json: async () => ({ error: { code: 'not_waiting', message: 'Somebody decided this already' } }) }, /Somebody decided this already/],
    ['the network fails', new Error('offline'), /offline/],
  ])('says so when %s, and can be tried again', async (_case, answer, message) => {
    renderCard({}, answer);
    const approve = screen.getByRole('button', { name: 'Accept request' });
    fireEvent.click(approve);
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith({ text: expect.stringMatching(message), failed: true }));
    await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('hands the focus to the next request, which stays when this one goes away', async () => {
    renderCard({}, answered('REJECTED'));
    render(<PendingActionCard action={action({ id: 'a2', agent: { displayName: 'Reviewer', kind: 'agent' } })} onDecided={jest.fn()} />);
    const reject = within(screen.getByRole('group', { name: 'Request of Writer' })).getByRole('button', { name: 'Reject request' });
    reject.focus();
    fireEvent.click(reject);
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(screen.getByRole('group', { name: 'Request of Reviewer' })).toHaveFocus();
  });

  it('sends one decision however often it is pressed', async () => {
    const fetchMock = renderCard({}, answered('APPLIED'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets another editor turn it down only, and says who can approve', async () => {
    const fetchMock = renderCard({ mayApprove: false }, answered('REJECTED'));
    expect(screen.queryByRole('button', { name: 'Accept request' })).not.toBeInTheDocument();
    expect(screen.getByText('Eddie or a project owner can accept this.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith({ text: 'Rejected. Nothing was changed.', failed: false }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tells everybody else who decides', () => {
    renderCard({ mayApprove: false, mayReject: false, askedBy: null });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Eddie or a project owner decides this.')).toBeInTheDocument();
    expect(screen.queryByText(/asked by/)).not.toBeInTheDocument();
  });

  it('shows the current image beside the new one for a replacement, both from the served addresses', () => {
    renderCard({ kind: 'BINARY_REPLACE', image: { mediaType: 'image/png', replacedFileId: 'f1' } });
    expect(screen.getByRole('img', { name: 'Current image' })).toHaveAttribute('src', `${API_BASE_URL}/projects/p1/assets/f1`);
    expect(screen.getByRole('img', { name: 'New image' })).toHaveAttribute('src', `${API_BASE_URL}/projects/p1/pending-actions/a1/image`);
  });

  it('shows the one new image for an added file, and none for a request without one', () => {
    renderCard({ kind: 'DIRECT_WRITE', image: { mediaType: 'image/svg+xml', replacedFileId: null } });
    expect(screen.getByRole('img', { name: 'New image' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Current image' })).not.toBeInTheDocument();
  });

  it('asks for the password again when approving needs it, then approves', async () => {
    const needed = { ok: false, status: 401, json: async () => ({ error: { code: 'reauth_required', message: 'Enter your password again to approve this' } }) };
    const fetchMock = renderCard({ kind: 'PUSH' }, needed, { ok: true, status: 200, json: async () => ({ reauthenticatedAt: '2026-12-20T12:00:00.000Z' }) }, answered('APPLIED'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept request' }));
    const password = await screen.findByLabelText('Password');
    expect(onDecided).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm password' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith({ text: 'Accepted. The change is made.', failed: false }));
    expect(fetchMock.mock.calls.map(([url]) => String(url).replace(API_BASE_URL, ''))).toEqual([
      '/projects/p1/pending-actions/a1/approve',
      '/auth/reauthenticate',
      '/projects/p1/pending-actions/a1/approve',
    ]);
  });

  it('decides nothing when the password is not entered again', async () => {
    const needed = { ok: false, status: 401, json: async () => ({ error: { code: 'reauth_required', message: 'Enter your password again to approve this' } }) };
    const fetchMock = renderCard({ kind: 'PUSH' }, needed);
    const approve = screen.getByRole('button', { name: 'Accept request' });
    fireEvent.click(approve);
    await screen.findByLabelText('Password');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByLabelText('Password')).not.toBeInTheDocument());
    expect(onDecided).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(approve).not.toHaveAttribute('aria-disabled', 'true');
  });
});
