import { randomUUID } from 'node:crypto';
import { AgentGrantId, ProjectId, STAGED_ASSET_LIFETIME_MS, StagedAsset, StagedAssetId, SweepStagedAssetsUseCase, discardStagedAsset } from '../../../src';
import { InMemoryStagedAssetRepository, InMemoryStagedAssetStore } from '../../ports/agent/in-memory-staged-asset.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440002');

/** Stages one file now, with its bytes. */
async function stage(clock: InMemoryClock, assets: InMemoryStagedAssetRepository, store: InMemoryStagedAssetStore): Promise<StagedAsset> {
  const storageKey = randomUUID();
  const staged = StagedAsset.create({
    id: StagedAssetId.create(randomUUID()),
    projectId: PROJECT,
    grantId: AgentGrantId.create(randomUUID()),
    mimeType: 'image/png',
    sizeBytes: 3,
    sha256: 'b'.repeat(64),
    storageKey,
    expiresAt: new Date(clock.now().getTime() + STAGED_ASSET_LIFETIME_MS),
    createdAt: clock.now(),
  });
  await assets.save(staged);
  await store.put(storageKey, Buffer.from('png'));
  return staged;
}

describe('staged files', () => {
  it('removes a staged file and its bytes once its day is over, and not before', async () => {
    const clock = new InMemoryClock();
    const assets = new InMemoryStagedAssetRepository();
    const store = new InMemoryStagedAssetStore(() => clock.now());
    const staged = await stage(clock, assets, store);
    const sweep = new SweepStagedAssetsUseCase({ assets, store, clock });

    clock.advance(STAGED_ASSET_LIFETIME_MS - 1);
    expect(await sweep.execute()).toBe(0);
    expect(await store.read(staged.storageKey)).not.toBeNull();

    clock.advance(1);
    expect(await sweep.execute()).toBe(1);
    expect(await assets.findById(PROJECT, staged.id)).toBeNull();
    expect(await store.read(staged.storageKey)).toBeNull();
  });

  it('removes, once their day is over, bytes whose record went with a deleted project', async () => {
    const clock = new InMemoryClock();
    const assets = new InMemoryStagedAssetRepository();
    const store = new InMemoryStagedAssetStore(() => clock.now());
    const orphan = await stage(clock, assets, store);
    assets.records.clear();
    clock.advance(1000);
    const fresh = await stage(clock, assets, store);
    const sweep = new SweepStagedAssetsUseCase({ assets, store, clock });

    clock.advance(STAGED_ASSET_LIFETIME_MS - 1000);
    await sweep.execute();

    expect(await store.read(orphan.storageKey)).toBeNull();
    expect(await store.read(fresh.storageKey)).not.toBeNull();
  });

  it('removes a staged file at once when what it was sent for closes', async () => {
    const clock = new InMemoryClock();
    const assets = new InMemoryStagedAssetRepository();
    const store = new InMemoryStagedAssetStore(() => clock.now());
    const staged = await stage(clock, assets, store);
    const other = await stage(clock, assets, store);

    await discardStagedAsset({ assets, store }, staged.id);

    expect(await assets.findById(PROJECT, staged.id)).toBeNull();
    expect(await store.read(staged.storageKey)).toBeNull();
    expect(await store.read(other.storageKey)).not.toBeNull();
  });

  it('does nothing for a staged file that is gone already', async () => {
    const assets = new InMemoryStagedAssetRepository();
    const store = new InMemoryStagedAssetStore();
    await expect(discardStagedAsset({ assets, store }, StagedAssetId.create(randomUUID()))).resolves.toBeUndefined();
  });
});
