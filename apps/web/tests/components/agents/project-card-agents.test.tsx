import { act, render, screen } from '@testing-library/react';
import { ProjectCardAgents } from '@/components/agents/project-card-agents';

const NOW = new Date('2026-05-04T10:00:00.000Z');
const minutesFromNow = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const fetchMock = jest.fn();
const workerMock = jest.fn();

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  fetchMock.mockClear();
  workerMock.mockClear();
  Object.assign(globalThis, { fetch: fetchMock, SharedWorker: workerMock });
});

afterEach(() => {
  jest.useRealTimers();
  Reflect.deleteProperty(globalThis, 'SharedWorker');
});

describe('ProjectCardAgents', () => {
  it('says what agents may do and how many are active, streaming ones included', () => {
    render(<ProjectCardAgents summary={{ policyMode: 'SUGGEST_ONLY', activeUntil: [null, minutesFromNow(3)] }} />);
    expect(screen.getByText('Agents: suggest only')).toBeInTheDocument();
    expect(screen.getByText('2 active now')).toBeInTheDocument();
  });

  it('says nothing of active agents when there are none', () => {
    render(<ProjectCardAgents summary={{ policyMode: 'DISABLED', activeUntil: [] }} />);
    expect(screen.getByText('Agents: off')).toBeInTheDocument();
    expect(screen.queryByText(/active now/)).toBeNull();
  });

  it('drops each agent when its time ends, without another read, and keeps a streaming one', () => {
    render(<ProjectCardAgents summary={{ policyMode: 'SUGGEST_ONLY', activeUntil: [minutesFromNow(1), minutesFromNow(4), null] }} />);
    act(() => jest.advanceTimersByTime(61_000));
    expect(screen.getByText('2 active now')).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(180_000));
    expect(screen.getByText('1 active now')).toBeInTheDocument();
  });

  it('shows a new summary at once', () => {
    const { rerender } = render(<ProjectCardAgents summary={{ policyMode: 'SUGGEST_ONLY', activeUntil: [null] }} />);
    rerender(<ProjectCardAgents summary={{ policyMode: 'DISABLED', activeUntil: [] }} />);
    expect(screen.getByText('Agents: off')).toBeInTheDocument();
    expect(screen.queryByText(/active now/)).toBeNull();
  });

  it('opens no connection and reads nothing itself', () => {
    render(<ProjectCardAgents summary={{ policyMode: 'SUGGEST_ONLY', activeUntil: [null] }} />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(workerMock).not.toHaveBeenCalled();
  });
});
