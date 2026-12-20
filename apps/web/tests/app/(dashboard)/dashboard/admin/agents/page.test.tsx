import { render, screen } from '@testing-library/react';

const mockRequireAdminOrRedirect = jest.fn();
jest.mock('@/lib/admin-guard', () => ({
  requireAdminOrRedirect: (path: string) => mockRequireAdminOrRedirect(path),
}));

jest.mock('@/components/agents/instance-agents-admin', () => ({
  InstanceAgentsAdmin: () => <div data-testid="instance-agents-admin" />,
}));

import AdminAgentsPage from '@/app/(dashboard)/dashboard/admin/agents/page';

beforeEach(() => {
  jest.clearAllMocks();
  mockRequireAdminOrRedirect.mockResolvedValue(undefined);
});

describe('AdminAgentsPage', () => {
  test('guards the route for administrators and renders the AI agents section', async () => {
    render(await AdminAgentsPage());
    expect(mockRequireAdminOrRedirect).toHaveBeenCalledWith('/dashboard/admin/agents');
    expect(screen.getByRole('heading', { name: 'AI Agents' })).toBeInTheDocument();
    expect(screen.getByTestId('instance-agents-admin')).toBeInTheDocument();
  });
});
