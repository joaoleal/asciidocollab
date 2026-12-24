import { ContentVersion } from '../../../src/value-objects/live/content-version';
import { ValidationError } from '../../../src/errors/common/validation-error';

describe('ContentVersion', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');

  it('starts an empty journal at the current time in milliseconds', () => {
    expect(ContentVersion.next(null, now).value).toBe(now.getTime());
  });

  it('takes the current time when it is past the previous version', () => {
    const previous = ContentVersion.create(now.getTime() - 5000);
    expect(ContentVersion.next(previous, now).value).toBe(now.getTime());
  });

  it('takes one past the previous version when the clock has not moved past it', () => {
    const previous = ContentVersion.create(now.getTime());
    expect(ContentVersion.next(previous, now).value).toBe(now.getTime() + 1);
  });

  it('keeps increasing when the clock goes backwards', () => {
    const previous = ContentVersion.create(now.getTime() + 60_000);
    expect(ContentVersion.next(previous, now).value).toBe(now.getTime() + 60_001);
  });

  it('refuses a negative, fractional or unsafe number', () => {
    expect(() => ContentVersion.create(-1)).toThrow(ValidationError);
    expect(() => ContentVersion.create(1.5)).toThrow(ValidationError);
    expect(() => ContentVersion.create(Number.MAX_SAFE_INTEGER + 1)).toThrow(ValidationError);
  });

  it('compares by number', () => {
    expect(ContentVersion.create(7).equals(ContentVersion.create(7))).toBe(true);
    expect(ContentVersion.create(7).equals(ContentVersion.create(8))).toBe(false);
    expect(ContentVersion.create(7).equals(7)).toBe(false);
    expect(ContentVersion.create(8).isAfter(ContentVersion.create(7))).toBe(true);
    expect(ContentVersion.create(7).isAfter(ContentVersion.create(7))).toBe(false);
  });
});
