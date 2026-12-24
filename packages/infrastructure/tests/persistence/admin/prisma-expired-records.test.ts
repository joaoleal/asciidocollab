import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { GIT_OPERATIONS_KEPT_PER_KIND, ROUTINE_AGENT_ACTIONS } from '@asciidocollab/domain';
import { PrismaExpiredRecords } from '../../../src/persistence/admin/prisma-expired-records';
import { startTestContainer, stopTestContainer, TestContainer } from '../../helpers/prisma-test-container';

const CUTOFF = new Date('2026-06-10T12:00:00.000Z');
const LATER = new Date(CUTOFF.getTime() + 1);
const USER = randomUUID();
const PROJECT = randomUUID();
const OTHER_PROJECT = randomUUID();
const CLIENT = randomUUID();
const GRANT = randomUUID();

const session = (sid: string, expiresAt: Date) => ({ sid, expiresAt, data: 'x' });
const link = (tokenHash: string, expiresAt: Date, usedAt: Date | null = null) => ({ userId: USER, tokenHash, expiresAt, usedAt });
const invitation = (tokenHash: string, expiresAt: Date) => ({ tokenHash, expiresAt, recipientEmail: `${tokenHash}@example.com` });
const entry = (action: string, timestamp: Date) => ({ action, timestamp, userId: USER, projectId: PROJECT, resourceType: 'Project', resourceId: PROJECT });
const day = (text: string) => new Date(`${text}T00:00:00.000Z`);
/** One column of the rows a query gives, sorted. */
async function sorted<T>(rows: Promise<T[]>, column: (row: T) => string): Promise<string[]> {
  const found = await rows;
  return found.map((row) => column(row)).toSorted();
}

describe('PrismaExpiredRecords', () => {
  let container: TestContainer;
  let prisma: PrismaClient;
  let records: PrismaExpiredRecords;

  beforeAll(async () => {
    container = await startTestContainer();
    prisma = container.client;
    records = new PrismaExpiredRecords(prisma);
    await prisma.user.create({ data: { id: USER, email: 'ada@example.com', displayName: 'Ada' } });
    await prisma.project.createMany({ data: [{ id: PROJECT, name: 'Book' }, { id: OTHER_PROJECT, name: 'Articles' }] });
    await prisma.agentClient.create({ data: { id: CLIENT, clientId: 'approved', name: 'Writer', state: 'APPROVED', createdVia: 'DYNAMIC_REGISTRATION', updatedAt: CUTOFF } });
    await prisma.agentGrant.create({ data: { id: GRANT, userId: USER, agentClientId: CLIENT, expiresAt: LATER, quotas: {} } });
  });

  afterAll(async () => {
    await stopTestContainer(container);
  });

  it('deletes expired sessions only', async () => {
    await prisma.session.createMany({ data: [session('old', CUTOFF), session('live', LATER)] });
    expect(await records.deleteBatch('sessions', CUTOFF, 10)).toBe(1);
    expect(await prisma.session.findMany({ select: { sid: true } })).toEqual([{ sid: 'live' }]);
  });

  it('deletes the expired links of password resets, email changes and email verifications, used or not', async () => {
    const links = [link('old', CUTOFF), link('used', CUTOFF, CUTOFF), link('live', LATER)];
    await prisma.passwordResetToken.createMany({ data: links });
    await prisma.emailVerificationToken.createMany({ data: links });
    await prisma.emailChangeToken.createMany({ data: links.map((data) => ({ ...data, pendingEmail: 'new@example.com' })) });
    expect(await records.deleteBatch('accountTokens', CUTOFF, 10)).toBe(6);
    const left = { select: { tokenHash: true } };
    expect(await prisma.passwordResetToken.findMany(left)).toEqual([{ tokenHash: 'live' }]);
    expect(await prisma.emailVerificationToken.findMany(left)).toEqual([{ tokenHash: 'live' }]);
    expect(await prisma.emailChangeToken.findMany(left)).toEqual([{ tokenHash: 'live' }]);
  });

  it('deletes invitations that expired by then', async () => {
    await prisma.userInvitation.createMany({ data: [invitation('old', CUTOFF), invitation('open', LATER)] });
    expect(await records.deleteBatch('invitations', CUTOFF, 10)).toBe(1);
    expect(await prisma.userInvitation.findMany({ select: { tokenHash: true } })).toEqual([{ tokenHash: 'open' }]);
  });

  it('deletes old routine entries of the audit log and never a change, a decision or a refusal', async () => {
    const kept = ['agent.edited', 'agent.suggestion_rejected', 'agent.refused', 'agent.grant_revoked', 'auth.signed_in'];
    await prisma.auditLog.createMany({ data: [...ROUTINE_AGENT_ACTIONS, ...kept].flatMap((action) => [entry(action, CUTOFF), entry(action, LATER)]) });
    expect(await records.deleteBatch('routineAgentActivity', CUTOFF, 100)).toBe(ROUTINE_AGENT_ACTIONS.length);
    const left = await prisma.auditLog.findMany({ where: { timestamp: CUTOFF }, select: { action: true } });
    expect(left.map(({ action }) => action).toSorted()).toEqual(kept.toSorted());
    expect(await prisma.auditLog.count({ where: { timestamp: LATER } })).toBe(ROUTINE_AGENT_ACTIONS.length + kept.length);
  });

  it('deletes read notifications by when they were read, and all by when they came', async () => {
    const notification = (text: string, createdAt: Date, readAt: Date | null): Prisma.NotificationCreateManyInput => ({ text, createdAt, readAt, userId: USER, kind: 'AGENT_REVOKED', subjectType: 'AgentGrant', subjectId: GRANT });
    const before = new Date(CUTOFF.getTime() - 1);
    await prisma.notification.createMany({ data: [notification('read', before, CUTOFF), notification('just read', before, LATER), notification('unread', before, null), notification('new', LATER, null)] });
    const texts = () => sorted(prisma.notification.findMany({ select: { text: true } }), ({ text }) => text);
    expect(await records.deleteBatch('readNotifications', CUTOFF, 10)).toBe(1);
    expect(await texts()).toEqual(['just read', 'new', 'unread']);
    expect(await records.deleteBatch('notifications', CUTOFF, 10)).toBe(2);
    expect(await texts()).toEqual(['new']);
  });

  it('deletes ended approval requests, never one that waits or runs', async () => {
    const states = ['PENDING', 'APPROVED', 'APPLIED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED'] as const;
    const action = { projectId: PROJECT, grantId: GRANT, kind: 'DELETE' as const, payload: {}, effects: ['Deletes a.adoc'], storedBytes: 1, expiresAt: CUTOFF };
    await prisma.pendingAction.createMany({ data: states.flatMap((state) => [{ ...action, state, updatedAt: CUTOFF }, { ...action, state, updatedAt: LATER }]) });
    expect(await records.deleteBatch('decidedActions', CUTOFF, 100)).toBe(5);
    const left = await prisma.pendingAction.findMany({ where: { updatedAt: CUTOFF }, select: { state: true } });
    expect(left.map(({ state }) => state).toSorted()).toEqual(['APPROVED', 'PENDING']);
  });

  it('deletes proposals without suggestions, never one with a suggestion left', async () => {
    const proposal = (title: string, createdAt: Date) => ({ id: randomUUID(), title, createdAt, projectId: PROJECT, rationale: '' });
    const open = proposal('open', CUTOFF);
    await prisma.proposal.createMany({ data: [proposal('decided', CUTOFF), proposal('new', LATER), open] });
    await prisma.reviewComment.create({ data: { projectId: PROJECT, kind: 'SUGGESTION', body: '', proposalId: open.id } });
    expect(await records.deleteBatch('emptyProposals', CUTOFF, 10)).toBe(1);
    expect(await sorted(prisma.proposal.findMany({ select: { title: true } }), ({ title }) => title)).toEqual(['new', 'open']);
  });

  it('deletes the daily counts of days up to then', async () => {
    await prisma.agentUsageDay.createMany({ data: ['2026-06-08', '2026-06-10', '2026-06-11'].map((text) => ({ grantId: GRANT, day: day(text), edits: 1 })) });
    expect(await records.deleteBatch('agentUsage', CUTOFF, 10)).toBe(2);
    expect(await prisma.agentUsageDay.findMany({ select: { day: true } })).toEqual([{ day: day('2026-06-11') }]);
  });

  it('deletes programs that asked to be let in and nobody decided about, and no other', async () => {
    const client = (clientId: string, more: Partial<Prisma.AgentClientCreateManyInput> = {}): Prisma.AgentClientCreateManyInput => ({ clientId, name: clientId, state: 'PENDING', createdVia: 'DYNAMIC_REGISTRATION', updatedAt: CUTOFF, ...more });
    await prisma.agentClient.createMany({
      data: [
        client('registered itself'),
        client('https://example.com/program', { createdVia: 'METADATA_DOCUMENT' }),
        client('https://example.com/reviewed', { createdVia: 'METADATA_DOCUMENT', reviewedAt: CUTOFF }),
        client('new', { updatedAt: LATER }),
        client('added by hand', { createdVia: 'ADMIN' }),
        client('suspended', { state: 'SUSPENDED' }),
        client('removed', { state: 'REMOVED' }),
      ],
    });
    expect(await records.deleteBatch('unapprovedAgentClients', CUTOFF, 10)).toBe(2);
    expect(await sorted(prisma.agentClient.findMany({ select: { clientId: true } }), ({ clientId }) => clientId)).toEqual(['added by hand', 'approved', 'https://example.com/reviewed', 'new', 'removed', 'suspended']);
  });

  it('keeps the newest git operations of each project and kind, and any that has not ended', async () => {
    const operations = (projectId: string, kind: 'PULL' | 'FETCH', count: number, state: 'SUCCEEDED' | 'QUEUED' = 'SUCCEEDED') =>
      Array.from({ length: count }, (_, index) => ({ id: randomUUID(), projectId, kind, state, triggeredByUserId: USER, createdAt: new Date(CUTOFF.getTime() - (index + 1) * 1000), finishedAt: CUTOFF }));
    const pulls = operations(PROJECT, 'PULL', GIT_OPERATIONS_KEPT_PER_KIND + 3);
    const justEnded = { ...pulls[GIT_OPERATIONS_KEPT_PER_KIND + 2], finishedAt: LATER };
    await prisma.gitOperation.createMany({ data: [...pulls.slice(0, -1), justEnded, ...operations(PROJECT, 'FETCH', 2), ...operations(OTHER_PROJECT, 'PULL', 2)] });
    await prisma.gitOperation.create({ data: { ...operations(PROJECT, 'PULL', 1, 'QUEUED')[0], createdAt: new Date(0), finishedAt: null } });
    const doomed = pulls.slice(GIT_OPERATIONS_KEPT_PER_KIND, GIT_OPERATIONS_KEPT_PER_KIND + 2);
    await prisma.gitConflict.create({ data: { operationId: doomed[0].id, path: 'a.adoc' } });
    const total = await prisma.gitOperation.count();
    expect(await records.deleteBatch('gitOperations', CUTOFF, 1)).toBe(1);
    expect(await records.deleteBatch('gitOperations', CUTOFF, 100)).toBe(1);
    expect(await prisma.gitOperation.count()).toBe(total - 2);
    expect(await prisma.gitOperation.count({ where: { id: { in: doomed.map(({ id }) => id) } } })).toBe(0);
    expect(await prisma.gitConflict.count()).toBe(0);
  });

  it('deletes no more than a batch', async () => {
    await prisma.session.createMany({ data: ['a', 'b', 'c'].map((sid) => ({ sid, expiresAt: CUTOFF, data: 'x' })) });
    expect(await records.deleteBatch('sessions', CUTOFF, 2)).toBe(2);
    expect(await records.deleteBatch('sessions', CUTOFF, 2)).toBe(1);
  });
});
