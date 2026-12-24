import { Revision } from '../../../src/value-objects/live/revision';
import { ContentVersion } from '../../../src/value-objects/live/content-version';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { UserId } from '../../../src/value-objects/ids/user-id';

const userId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const grantId = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440002');
const at = new Date('2026-12-20T12:00:00.000Z');

describe('Revision', () => {
  it('holds its edits, author, time and version', () => {
    const revision = Revision.create({
      seq: 1,
      version: ContentVersion.create(at.getTime()),
      author: { kind: 'agent', userId, grantId },
      at,
      edits: [{ from: 0, to: 2, insert: 'x', removed: '..' }, { from: 5, to: 5, insert: 'y', removed: '' }],
    });
    expect(revision.seq).toBe(1);
    expect(revision.version.value).toBe(at.getTime());
    expect(revision.author.grantId).toBe(grantId);
    expect(revision.edits).toEqual([{ from: 0, to: 2, insert: 'x', removed: '..' }, { from: 5, to: 5, insert: 'y', removed: '' }]);
    expect(revision.at).toEqual(at);
  });

  it('gives a copy of its time', () => {
    const revision = Revision.create({ seq: 1, version: ContentVersion.create(1), author: { kind: 'user', userId, grantId: null }, at, edits: [] });
    revision.at.setTime(0);
    expect(revision.at).toEqual(at);
  });

  it('refuses an edit that does not know exactly what it removed', () => {
    const base = { seq: 1, version: ContentVersion.create(1), author: { kind: 'user' as const, userId, grantId: null }, at };
    expect(() => Revision.create({ ...base, edits: [{ from: 0, to: 3, insert: 'x', removed: 'ab' }] })).toThrow(ValidationError);
  });

  it('refuses edits out of order or overlapping', () => {
    const base = { seq: 1, version: ContentVersion.create(1), author: { kind: 'user' as const, userId, grantId: null }, at };
    expect(() => Revision.create({ ...base, edits: [{ from: 5, to: 6, insert: '', removed: '.' }, { from: 0, to: 1, insert: '', removed: '.' }] })).toThrow(ValidationError);
    expect(() => Revision.create({ ...base, edits: [{ from: 0, to: 4, insert: '', removed: '....' }, { from: 3, to: 6, insert: '', removed: '...' }] })).toThrow(ValidationError);
    expect(() => Revision.create({ ...base, edits: [{ from: 4, to: 2, insert: '', removed: '' }] })).toThrow(ValidationError);
  });

  it('refuses an agent revision without a grant and a person revision with one', () => {
    const base = { seq: 1, version: ContentVersion.create(1), at, edits: [] };
    expect(() => Revision.create({ ...base, author: { kind: 'agent', userId, grantId: null } })).toThrow(ValidationError);
    expect(() => Revision.create({ ...base, author: { kind: 'user', userId, grantId } })).toThrow(ValidationError);
  });

  it('refuses a sequence number below one', () => {
    expect(() =>
      Revision.create({ seq: 0, version: ContentVersion.create(1), author: { kind: 'user', userId, grantId: null }, at, edits: [] }),
    ).toThrow(ValidationError);
  });
});
