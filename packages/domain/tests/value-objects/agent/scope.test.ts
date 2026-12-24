import { Scope } from '../../../src/value-objects/agent/scope';
import { ValidationError } from '../../../src/errors/common/validation-error';

describe('Scope', () => {
  it('wraps a delegable scope and knows the lowest role it needs', () => {
    expect(Scope.create('files:read').value).toBe('files:read');
    expect(Scope.create('projects:read').minimumRole).toBe('viewer');
    expect(Scope.create('review:read').minimumRole).toBe('viewer');
    expect(Scope.create('review:write').minimumRole).toBe('editor');
    expect(Scope.create('git:read').minimumRole).toBe('editor');
  });

  it('refuses anything that is not a delegable scope', () => {
    expect(() => Scope.create('members:write')).toThrow(ValidationError);
    expect(() => Scope.create('FILES:READ')).toThrow(ValidationError);
    expect(() => Scope.create('')).toThrow(ValidationError);
  });

  it('tells whether a role is enough for it', () => {
    expect(Scope.create('files:read').allowsRole('viewer')).toBe(true);
    expect(Scope.create('files:write').allowsRole('viewer')).toBe(false);
    expect(Scope.create('files:write').allowsRole('editor')).toBe(true);
    expect(Scope.create('files:write').allowsRole('owner')).toBe(true);
    expect(Scope.create('files:read').allowsRole('administrator')).toBe(false);
  });

  it('is equal only to a scope with the same value', () => {
    expect(Scope.create('git:commit').equals(Scope.create('git:commit'))).toBe(true);
    expect(Scope.create('git:commit').equals(Scope.create('git:read'))).toBe(false);
    expect(Scope.create('git:commit').equals('git:commit')).toBe(false);
  });
});
