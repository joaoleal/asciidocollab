import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReattachRepositoryNotice } from '@/components/git/reattach-repository-notice';
import { ApiError } from '@/lib/api/transport';

const mockReattachRepository = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  reattachRepository: (...parameters: unknown[]) => mockReattachRepository(...parameters),
}));

const PROJECT_ID = 'proj-1';

beforeEach(() => {
  mockReattachRepository.mockReset();
});

describe('ReattachRepositoryNotice', () => {
  it('says the repository needs to be re-attached', () => {
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach onReattached={jest.fn()} />);

    expect(screen.getByText('Repository needs to be re-attached')).toBeInTheDocument();
  });

  it('re-attaches in one click and reports back so the status can be read again', async () => {
    mockReattachRepository.mockResolvedValue({ reattached: true, branch: 'main' });
    const onReattached = jest.fn();
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach onReattached={onReattached} />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    await waitFor(() => expect(onReattached).toHaveBeenCalledTimes(1));
    expect(mockReattachRepository).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('shows why a refused re-attach failed, and offers the button again', async () => {
    mockReattachRepository.mockRejectedValue(new ApiError(401, 'authentication_failed', 'token rejected'));
    const onReattached = jest.fn();
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach onReattached={onReattached} />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/access token was rejected/i);
    expect(screen.getByRole('button', { name: 'Re-attach' })).toBeEnabled();
    expect(onReattached).not.toHaveBeenCalled();
  });

  it('says how to get an expired connection going again', async () => {
    mockReattachRepository.mockRejectedValue(new ApiError(422, 'connection_expired', 'expired'));
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach onReattached={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/expired.*connect it again/);
  });

  it('shows a general failure when the request never reached the server, and offers the button again', async () => {
    mockReattachRepository.mockRejectedValue(new Error('network down'));
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach onReattached={jest.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't re-attach the repository.");
    expect(screen.getByRole('button', { name: 'Re-attach' })).toBeEnabled();
  });

  it('offers no button to a viewer, who cannot re-attach', () => {
    render(<ReattachRepositoryNotice projectId={PROJECT_ID} canReattach={false} onReattached={jest.fn()} />);

    expect(screen.queryByRole('button', { name: 'Re-attach' })).not.toBeInTheDocument();
    expect(screen.getByText(/ask an editor/i)).toBeInTheDocument();
  });
});
