import { act, render, screen } from '@testing-library/react';
import ArchivedProjectsPage from '@/app/(dashboard)/dashboard/archived/page';
import DashboardPage from '@/app/(dashboard)/dashboard/page';

const mockList = jest.fn();
jest.mock('@/lib/api', () => ({ projectsApi: { list: (...parameters: unknown[]) => mockList(...parameters) } }));
const mockSearchParameters = { get: () => null };
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParameters,
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

/** The page's end of the worker connection. */
class FakePort extends EventTarget {
  readonly posted: unknown[] = [];

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  start(): void {
    // Messages are delivered by the test.
  }
}

const port = new FakePort();
Object.assign(globalThis, { SharedWorker: jest.fn(() => ({ port })) });

const PROJECTS = ['Book', 'Articles', 'Notes'].map((name, index) => ({
  id: `p${index + 1}`,
  name,
  description: '',
  tags: [],
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  agents: { policyMode: 'SUGGEST_ONLY', activeUntil: [] },
}));

beforeEach(() => {
  port.posted.length = 0;
  mockList.mockReset().mockResolvedValue({ data: PROJECTS });
});

describe.each([
  { page: 'the dashboard', Page: DashboardPage, listed: { page: 1, limit: 20 } },
  { page: 'the archived projects', Page: ArchivedProjectsPage, listed: { page: 1, limit: 50, archived: true } },
])('the agents on $page', ({ Page, listed }) => {
  it('follows every card over one connection and shows a change on its own card', async () => {
    render(<Page />);
    expect(await screen.findAllByText('Agents: suggest only')).toHaveLength(3);
    expect(port.posted).toEqual([expect.objectContaining({ type: 'subscribe-project-agents' })]);
    act(() => {
      port.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'project-agents-event', event: { projectId: 'p2', agents: { policyMode: 'SUGGEST_ONLY', activeUntil: [null] } } },
        }),
      );
    });
    expect(screen.getByText('1 active now')).toBeInTheDocument();
  });

  it('reads the same list again once the stream connects', async () => {
    render(<Page />);
    await screen.findAllByText('Agents: suggest only');
    mockList.mockResolvedValue({ data: PROJECTS.map((project) => ({ ...project, agents: { policyMode: 'DISABLED', activeUntil: [] } })) });
    act(() => {
      port.dispatchEvent(new MessageEvent('message', { data: { type: 'project-agents-connected' } }));
    });
    expect(await screen.findAllByText('Agents: off')).toHaveLength(3);
    expect(mockList.mock.calls).toEqual([[listed], [listed]]);
  });
});
