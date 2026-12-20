import { AgentRefusal } from '../../../src/value-objects/agent/agent-refusal';
import { ValidationError } from '../../../src/errors/common/validation-error';

describe('AgentRefusal', () => {
  it('carries a reason and a plain-language detail', () => {
    const refusal = AgentRefusal.create('role', 'Your role in this project is viewer; editing needs editor.');
    expect(refusal.reason).toBe('role');
    expect(refusal.detail).toBe('Your role in this project is viewer; editing needs editor.');
    expect(refusal.isNotInGrant()).toBe(false);
  });

  it('gives every reason a default detail', () => {
    for (const reason of [
      'role',
      'scope',
      'project_policy',
      'project_switch',
      'client_not_allowed',
      'instance_setting',
      'grant_state',
      'claimed',
      'quota',
      'limit',
      'not_in_grant',
    ] as const) {
      expect(AgentRefusal.create(reason).detail.length).toBeGreaterThan(0);
    }
  });

  it('marks the out-of-grant refusal, which callers answer exactly as a missing resource', () => {
    const refusal = AgentRefusal.notInGrant();
    expect(refusal.reason).toBe('not_in_grant');
    expect(refusal.isNotInGrant()).toBe(true);
  });

  it('refuses an unknown reason and an over-long or control-laden detail', () => {
    expect(() => AgentRefusal.create('nope')).toThrow(ValidationError);
    expect(() => AgentRefusal.create('role', 'x'.repeat(501))).toThrow(ValidationError);
    expect(() => AgentRefusal.create('role', 'bad\u0007detail')).toThrow(ValidationError);
  });

  it('is equal only to a refusal with the same reason and detail', () => {
    expect(AgentRefusal.create('quota').equals(AgentRefusal.create('quota'))).toBe(true);
    expect(AgentRefusal.create('quota').equals(AgentRefusal.create('limit'))).toBe(false);
    expect(AgentRefusal.create('quota', 'a').equals(AgentRefusal.create('quota', 'b'))).toBe(false);
    expect(AgentRefusal.create('quota').equals('quota')).toBe(false);
  });
});
