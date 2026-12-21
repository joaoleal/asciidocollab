import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PendingActionDto } from '@asciidocollab/shared';
import { PendingActionCard } from '@/components/review/pending-action-card';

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
    ...overrides,
  };
}

const onDecided = jest.fn();

function renderCard(overrides: Partial<PendingActionDto> = {}, answer?: Partial<Response> | Error): jest.Mock {
  const fetchMock = jest.fn();
  if (answer instanceof Error) fetchMock.mockRejectedValue(answer);
  else fetchMock.mockResolvedValue(answer);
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
    expect(card).toHaveTextContent(`Expires ${new Date('2026-12-21T12:00:00.000Z').toLocaleString()}`);
    const effects = within(card).getAllByRole('listitem').map(({ textContent }) => textContent);
    expect(effects).toEqual(['Changes docs/a.adoc in 1 place and removes 900 of its 1000 characters.', 'Line 3: removes “Old\ntext”']);
  });

  it('draws characters nobody can see, so that text cannot pose as other text', () => {
    renderCard({ effects: ['Line 1: removes “a\u202Eb”'] });
    expect(screen.getByRole('img', { name: /right-to-left/i })).toBeInTheDocument();
  });

  it.each([
    ['Approve request', '/projects/p1/pending-actions/a1/approve', 'APPLIED', { text: 'Approved. The change is made.', failed: false }],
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
    fireEvent.click(screen.getByRole('button', { name: 'Approve request' }));
    await waitFor(() =>
      expect(onDecided).toHaveBeenCalledWith({ text: 'Approved, but it was not made: The text was changed after the agent asked.', failed: true }),
    );
  });

  it.each([
    ['the server answers an error', { ok: false, status: 409, json: async () => ({ error: { code: 'not_waiting', message: 'Somebody decided this already' } }) }, /Somebody decided this already/],
    ['the network fails', new Error('offline'), /offline/],
  ])('says so when %s, and can be tried again', async (_case, answer, message) => {
    renderCard({}, answer);
    const approve = screen.getByRole('button', { name: 'Approve request' });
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
    fireEvent.click(screen.getByRole('button', { name: 'Approve request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject request' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets another editor turn it down only, and says who can approve', async () => {
    const fetchMock = renderCard({ mayApprove: false }, answered('REJECTED'));
    expect(screen.queryByRole('button', { name: 'Approve request' })).not.toBeInTheDocument();
    expect(screen.getByText('Eddie or a project owner can approve this.')).toBeInTheDocument();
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
});
