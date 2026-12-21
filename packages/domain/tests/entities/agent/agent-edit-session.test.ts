import {
  AGENT_EDIT_SESSION_LIFETIME_MS,
  AgentEditSession,
  AgentEditSessionId,
  AgentGrantId,
  EDIT_SESSION_FILES_MAX,
  FileNodeId,
  ProjectId,
  ValidationError,
} from '../../../src';
import type { AgentEditSessionData } from '../../../src';

const NOW = new Date('2026-12-10T10:00:00Z');
const id = (seq: number): string => `550e8400-e29b-41d4-a716-${String(446_655_440_000 + seq).padStart(12, '0')}`;
const FILE = FileNodeId.create(id(1));
const OTHER = FileNodeId.create(id(2));

const data = (change: Partial<AgentEditSessionData> = {}): AgentEditSessionData => ({
  id: AgentEditSessionId.create(id(10)),
  grantId: AgentGrantId.create(id(11)),
  projectId: ProjectId.create(id(12)),
  fileNodeIds: [FILE, OTHER],
  lastSeen: new Map([[FILE.value, 100]]),
  activity: 'EDITING',
  expiresAt: new Date(NOW.getTime() + 1000),
  closedAt: null,
  createdAt: NOW,
  ...change,
});

describe('AgentEditSession', () => {
  it('starts with ten minutes from the request that opened it', () => {
    const { id, grantId, projectId, fileNodeIds, lastSeen, activity } = data();
    const session = AgentEditSession.open({ id, grantId, projectId, fileNodeIds, lastSeen, activity }, NOW);
    expect(AGENT_EDIT_SESSION_LIFETIME_MS).toBe(600_000);
    expect(session.expiresAt).toEqual(new Date('2026-12-10T10:10:00Z'));
    expect(session.createdAt).toEqual(NOW);
    expect(session.closedAt).toBeNull();
  });

  it('is open until it expires, and never once closed', () => {
    const session = AgentEditSession.create(data());
    expect(session.isOpenAt(new Date(NOW.getTime() + 999))).toBe(true);
    expect(session.isOpenAt(new Date(NOW.getTime() + 1000))).toBe(false);
    expect(AgentEditSession.create(data({ closedAt: NOW })).isOpenAt(NOW)).toBe(false);
  });

  it('knows its files and the version of each the agent last saw', () => {
    const session = AgentEditSession.create(data());
    expect(session.covers(OTHER)).toBe(true);
    expect(session.covers(FileNodeId.create(id(3)))).toBe(false);
    expect(session.lastSeenOf(FILE)).toBe(100);
    expect(session.lastSeenOf(OTHER)).toBeNull();
  });

  it('keeps its dates and lists to itself', () => {
    const files = [FILE];
    const expiresAt = new Date(NOW);
    const session = AgentEditSession.create(data({ fileNodeIds: files, expiresAt }));
    files.push(OTHER);
    expiresAt.setFullYear(2000);
    session.expiresAt.setFullYear(2000);
    expect(session.fileNodeIds).toEqual([FILE]);
    expect(session.expiresAt).toEqual(NOW);
  });

  const many = Array.from({ length: EDIT_SESSION_FILES_MAX + 1 }, (_, index) => FileNodeId.create(id(100 + index)));

  it.each<[string, Partial<AgentEditSessionData>]>([
    ['no file', { fileNodeIds: [], lastSeen: new Map() }],
    ['a file twice', { fileNodeIds: [FILE, FileNodeId.create(FILE.value)] }],
    ['too many files', { fileNodeIds: many, lastSeen: new Map() }],
    ['a version of a file that is not one of its own', { lastSeen: new Map([[id(9), 1]]) }],
    ['a version that is no whole number', { lastSeen: new Map([[FILE.value, 1.5]]) }],
    ['an unknown activity', { activity: 'SLEEPING' }],
  ])('refuses %s', (_name, change) => {
    expect(() => AgentEditSession.create(data(change))).toThrow(ValidationError);
  });

  it('takes as many files as allowed', () => {
    expect(AgentEditSession.create(data({ fileNodeIds: many.slice(1), lastSeen: new Map() })).fileNodeIds).toHaveLength(EDIT_SESSION_FILES_MAX);
  });
});
