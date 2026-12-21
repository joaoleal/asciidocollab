import { AGENT_CHANGE_MARKER_DAYS, AgentChangeMarker, AgentChangeMarkerId, AgentGrantId, DocumentId, UserId, ValidationError } from '../../../src';

const APPLIED = new Date('2026-12-21T10:00:00.000Z');
const data = {
  id: AgentChangeMarkerId.create('550e8400-e29b-41d4-a716-446655440001'),
  documentId: DocumentId.create('550e8400-e29b-41d4-a716-446655440002'),
  anchorRelPos: new Uint8Array([1, 2]),
  grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440003'),
  agentName: 'Claude',
  userId: UserId.create('550e8400-e29b-41d4-a716-446655440004'),
  appliedAt: APPLIED,
};

describe('AgentChangeMarker', () => {
  it('keeps who changed what and when, safe from changes to what it was made of', () => {
    const appliedAt = new Date(APPLIED);
    const marker = AgentChangeMarker.create({ ...data, appliedAt });
    appliedAt.setFullYear(2000);
    marker.appliedAt.setFullYear(2000);
    expect(marker.appliedAt).toEqual(APPLIED);
    expect(marker.agentName).toBe('Claude');
    expect(AGENT_CHANGE_MARKER_DAYS).toBe(30);
  });

  it.each([
    ['no place', { anchorRelPos: new Uint8Array() }],
    ['no agent name', { agentName: '  ' }],
  ])('refuses a mark with %s', (_case, change) => {
    expect(() => AgentChangeMarker.create({ ...data, ...change })).toThrow(ValidationError);
  });
});
