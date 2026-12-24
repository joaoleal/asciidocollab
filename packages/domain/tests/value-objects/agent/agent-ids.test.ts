import { AgentClientId, AgentGrantId, NotificationId, PendingActionId, ValidationError } from '../../../src';

const VALID = '550e8400-e29b-41d4-a716-446655440001';

describe.each([
  ['AgentClientId', (value: string) => AgentClientId.create(value)],
  ['AgentGrantId', (value: string) => AgentGrantId.create(value)],
  ['PendingActionId', (value: string) => PendingActionId.create(value)],
  ['NotificationId', (value: string) => NotificationId.create(value)],
])('%s', (_name, create) => {
  it('wraps a UUID v4', () => {
    expect(create(VALID).value).toBe(VALID);
  });

  it('refuses anything else', () => {
    expect(() => create('not-a-uuid')).toThrow(ValidationError);
  });
});

it('an agent client id never equals a grant id with the same UUID', () => {
  expect(AgentClientId.create(VALID).equals(AgentGrantId.create(VALID))).toBe(false);
});
