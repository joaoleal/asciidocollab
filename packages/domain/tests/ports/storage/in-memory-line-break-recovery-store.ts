import type { LineBreakRecovery, LineBreakRecoveryStore } from '../../../src/ports/storage/line-break-recovery-store';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';

/** In-memory {@link LineBreakRecoveryStore} for domain tests, keyed by project and state id. */
export class InMemoryLineBreakRecoveryStore implements LineBreakRecoveryStore {
  private readonly copies = new Map<string, { projectId: string; yjsStateId: string; recovery: LineBreakRecovery }>();

  async load(projectId: ProjectId, yjsStateId: YjsStateId): Promise<LineBreakRecovery | null> {
    return this.copies.get(`${projectId.value}:${yjsStateId.value}`)?.recovery ?? null;
  }

  async save(projectId: ProjectId, yjsStateId: YjsStateId, recovery: LineBreakRecovery): Promise<void> {
    this.copies.set(`${projectId.value}:${yjsStateId.value}`, { projectId: projectId.value, yjsStateId: yjsStateId.value, recovery });
  }

  async list(projectId: ProjectId): Promise<Array<{ yjsStateId: YjsStateId; recovery: LineBreakRecovery }>> {
    return [...this.copies.values()]
      .filter((copy) => copy.projectId === projectId.value)
      .map((copy) => ({ yjsStateId: YjsStateId.create(copy.yjsStateId), recovery: copy.recovery }));
  }
}
