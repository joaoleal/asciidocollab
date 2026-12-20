import { Capability, capabilitiesGrantedBy } from '../../../src/value-objects/agent/capability';
import { Scope } from '../../../src/value-objects/agent/scope';
import { ValidationError } from '../../../src/errors/common/validation-error';

const scopes = (...values: string[]): Scope[] => values.map((value) => Scope.create(value));
const names = (capabilities: readonly Capability[]): string[] => capabilities.map((capability) => capability.value).toSorted();

describe('Capability', () => {
  it('wraps a capability and knows the lowest role it needs', () => {
    expect(Capability.create('read').minimumRole).toBe('viewer');
    expect(Capability.create('review.write').minimumRole).toBe('editor');
    expect(Capability.create('git.push_request').minimumRole).toBe('editor');
  });

  it('refuses anything that is not a capability', () => {
    expect(() => Capability.create('admin')).toThrow(ValidationError);
  });

  it('is equal only to a capability with the same value', () => {
    expect(Capability.create('edit').equals(Capability.create('edit'))).toBe(true);
    expect(Capability.create('edit').equals(Capability.create('create'))).toBe(false);
    expect(Capability.create('edit').equals('edit')).toBe(false);
  });
});

describe('capabilitiesGrantedBy', () => {
  it('grants reading from any read scope, and nothing more', () => {
    expect(names(capabilitiesGrantedBy(scopes('projects:read')))).toEqual(['read']);
    expect(names(capabilitiesGrantedBy(scopes('files:read', 'review:read')))).toEqual(['read']);
  });

  it('maps each write scope to the capability it carries', () => {
    expect(names(capabilitiesGrantedBy(scopes('review:write')))).toEqual(['review.write']);
    expect(names(capabilitiesGrantedBy(scopes('files:write')))).toEqual(['edit']);
    expect(names(capabilitiesGrantedBy(scopes('files:create')))).toEqual(['create']);
    expect(names(capabilitiesGrantedBy(scopes('files:delete')))).toEqual(['delete_move']);
    expect(names(capabilitiesGrantedBy(scopes('git:read')))).toEqual(['git.read']);
    expect(names(capabilitiesGrantedBy(scopes('git:commit')))).toEqual(['git.commit', 'git.push_request']);
  });

  it('grants nothing without scopes', () => {
    expect(capabilitiesGrantedBy([])).toEqual([]);
  });
});
