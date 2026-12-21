import { AgentGrantId, Proposal, ProjectId, ProposalId, ReviewCommentId, UserId, ValidationError } from '../../src';
import type { ProposalData } from '../../src';

function fields(overrides: Partial<ProposalData> = {}): ProposalData {
  return {
    id: ProposalId.create('550e8400-e29b-41d4-a716-446655440001'),
    projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440011'),
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031'),
    authorUserId: UserId.create('550e8400-e29b-41d4-a716-446655440002'),
    title: 'Spelling',
    rationale: 'Fixes typos.',
    answersThreadId: ReviewCommentId.create('550e8400-e29b-41d4-a716-446655440051'),
    requestedById: UserId.create('550e8400-e29b-41d4-a716-446655440003'),
    createdAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

describe('Proposal', () => {
  it('keeps what it was sent with', () => {
    const data = fields();
    const proposal = Proposal.create(data);
    expect({
      id: proposal.id,
      projectId: proposal.projectId,
      grantId: proposal.grantId,
      authorUserId: proposal.authorUserId,
      title: proposal.title,
      rationale: proposal.rationale,
      answersThreadId: proposal.answersThreadId,
      requestedById: proposal.requestedById,
      createdAt: proposal.createdAt,
    }).toEqual(data);
  });

  it('hands out copies of its creation time', () => {
    const proposal = Proposal.create(fields());
    proposal.createdAt.setFullYear(1999);
    expect(proposal.createdAt).toEqual(new Date('2026-12-01T10:00:00Z'));
  });

  it.each([
    ['an empty title', { title: '  ' }],
    ['a title over 200 characters', { title: 't'.repeat(201) }],
    ['an empty rationale', { rationale: '\n' }],
    ['a rationale over 4000 characters', { rationale: 'r'.repeat(4001) }],
  ])('refuses %s', (_name, overrides) => {
    expect(() => Proposal.create(fields(overrides))).toThrow(ValidationError);
  });

  it('accepts the longest title and rationale', () => {
    expect(Proposal.create(fields({ title: 't'.repeat(200), rationale: 'r'.repeat(4000) })).title).toHaveLength(200);
  });
});
