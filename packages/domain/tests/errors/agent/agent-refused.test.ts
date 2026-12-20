import { AgentRefusedError } from '../../../src/errors/agent/agent-refused';
import { DomainError } from '../../../src/errors/domain-error';
import { AgentRefusal } from '../../../src/value-objects/agent/agent-refusal';

describe('AgentRefusedError', () => {
  it('carries the refusal so the interface can tell the agent why', () => {
    const refusal = AgentRefusal.create('quota');
    const error = new AgentRefusedError(refusal);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('AgentRefusedError');
    expect(error.refusal).toBe(refusal);
    expect(error.message).toBe(refusal.detail);
  });

  it('says not found for a resource outside the grant, as for a missing one', () => {
    expect(new AgentRefusedError(AgentRefusal.notInGrant()).message).toBe('Not found.');
  });
});
