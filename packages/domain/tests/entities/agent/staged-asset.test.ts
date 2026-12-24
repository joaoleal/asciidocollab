import { STAGED_ASSET_LIFETIME_MS, StagedAsset } from '../../../src/entities/agent/staged-asset';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { StagedAssetId } from '../../../src/value-objects/ids/staged-asset-id';

const CREATED = new Date('2026-12-22T10:00:00.000Z');

/** The fields of a staged image. */
function fields(overrides: Partial<Parameters<typeof StagedAsset.create>[0]> = {}): Parameters<typeof StagedAsset.create>[0] {
  return {
    id: StagedAssetId.create('550e8400-e29b-41d4-a716-446655440010'),
    projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440002'),
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440020'),
    mimeType: 'image/png',
    sizeBytes: 12,
    sha256: 'a'.repeat(64),
    storageKey: '00000000-0000-4000-8000-000000000000',
    expiresAt: new Date(CREATED.getTime() + STAGED_ASSET_LIFETIME_MS),
    createdAt: CREATED,
    ...overrides,
  };
}

describe('StagedAsset', () => {
  it('keeps a staged file for a day', () => {
    expect(STAGED_ASSET_LIFETIME_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('keeps what it was given', () => {
    const staged = StagedAsset.create(fields());
    expect(staged.mimeType).toBe('image/png');
    expect(staged.sizeBytes).toBe(12);
    expect(staged.sha256).toBe('a'.repeat(64));
    expect(staged.storageKey).toBe('00000000-0000-4000-8000-000000000000');
    expect(staged.expiresAt).toEqual(new Date('2026-12-23T10:00:00.000Z'));
  });

  it('tells whether it has expired at a time', () => {
    const staged = StagedAsset.create(fields());
    expect(staged.isExpiredAt(new Date('2026-12-23T09:59:59.999Z'))).toBe(false);
    expect(staged.isExpiredAt(new Date('2026-12-23T10:00:00.000Z'))).toBe(true);
  });

  it.each([
    ['a negative size', { sizeBytes: -1 }],
    ['a digest that is not lowercase hex', { sha256: 'A'.repeat(64) }],
    ['an empty storage key', { storageKey: '' }],
    ['an empty media type', { mimeType: ' ' }],
  ])('refuses %s', (_name, overrides) => {
    expect(() => StagedAsset.create(fields(overrides))).toThrow(ValidationError);
  });
});
