import { AgentGrantId, AgentRequest, AgentRequestId, ReviewCommentId, ReviewMention, ReviewMentionId, UserId, ValidationError } from '../../src';
import type { AgentRequestData } from '../../src';

const COMMENT = ReviewCommentId.create('550e8400-e29b-41d4-a716-446655440001');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440003');

const requestData = (overrides: Partial<AgentRequestData> = {}): AgentRequestData => ({
  id: AgentRequestId.create('550e8400-e29b-41d4-a716-446655440005'),
  commentId: COMMENT,
  grantId: GRANT,
  requestedById: USER,
  delivered: true,
  notDeliveredReason: null,
  createdAt: new Date('2026-12-10T10:00:00Z'),
  ...overrides,
});

describe('ReviewMention', () => {
  const id = ReviewMentionId.create('550e8400-e29b-41d4-a716-446655440004');

  it('names a member or an agent', () => {
    expect(ReviewMention.create({ id, commentId: COMMENT, targetUserId: USER, targetGrantId: null }).targetUserId).toBe(USER);
    expect(ReviewMention.create({ id, commentId: COMMENT, targetUserId: null, targetGrantId: GRANT }).targetGrantId).toBe(GRANT);
  });

  it('names exactly one of them', () => {
    expect(() => ReviewMention.create({ id, commentId: COMMENT, targetUserId: null, targetGrantId: null })).toThrow(ValidationError);
    expect(() => ReviewMention.create({ id, commentId: COMMENT, targetUserId: USER, targetGrantId: GRANT })).toThrow(ValidationError);
  });
});

describe('AgentRequest', () => {
  it('records who asked which agent, in which comment', () => {
    expect(AgentRequest.create(requestData())).toMatchObject({ commentId: COMMENT, grantId: GRANT, requestedById: USER, delivered: true });
  });

  it.each(['NOT_ALLOWED', 'FROM_AGENT', 'GRANT_INACTIVE'])('says why the agent was not asked: %s', (reason) => {
    expect(AgentRequest.create(requestData({ delivered: false, notDeliveredReason: reason })).notDeliveredReason).toBe(reason);
  });

  it('has a reason exactly when it was not delivered, and only a known one', () => {
    expect(() => AgentRequest.create(requestData({ delivered: false }))).toThrow(ValidationError);
    expect(() => AgentRequest.create(requestData({ notDeliveredReason: 'NOT_ALLOWED' }))).toThrow(ValidationError);
    expect(() => AgentRequest.create(requestData({ delivered: false, notDeliveredReason: 'BUSY' }))).toThrow(ValidationError);
  });

  it('keeps its own copy of the time', () => {
    const at = new Date('2026-12-10T10:00:00Z');
    const request = AgentRequest.create(requestData({ createdAt: at }));
    at.setFullYear(2000);
    request.createdAt.setFullYear(2001);
    expect(request.createdAt).toEqual(new Date('2026-12-10T10:00:00Z'));
  });
});
