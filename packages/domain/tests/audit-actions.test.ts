import * as auditActions from '../src/audit-actions';

describe('audit action names', () => {
  const entries: ReadonlyArray<readonly [string, string]> = Object.entries(auditActions);

  it('never gives two actions the same recorded name', () => {
    const names = entries.map(([, name]) => name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('records every agent action under the agent namespace', () => {
    const agentEntries = entries.filter(([constant]) => constant.startsWith('AUDIT_AGENT_'));
    expect(agentEntries.length).toBeGreaterThanOrEqual(34);
    for (const [, name] of agentEntries) {
      expect(name).toMatch(/^agent\.[a-z_]+$/);
    }
  });
});
