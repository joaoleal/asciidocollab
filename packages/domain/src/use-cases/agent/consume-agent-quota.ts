import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { utcDay } from '../../ports/agent/agent-usage.repository';
import type { AgentUsageRepository } from '../../ports/agent/agent-usage.repository';
import type { Clock } from '../../ports/time/clock';
import type { EndAgentGrant } from '../../services/end-agent-grant';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';

/** One applied write to count. */
export interface ConsumeAgentQuotaCommand {
  /** The grant the write is made under, as the authorizer read it; its quota is the limit. */
  readonly grant: AgentGrant;
  /** Request origin, recorded with the pause. */
  readonly context?: RequestContext;
}

/** The day's count after the write. */
export interface AgentQuotaUse {
  /** Writes counted today (UTC), this one included. */
  readonly used: number;
  /** Writes left today. */
  readonly left: number;
}

/**
 * Counts one applied agent write against its grant's daily allowance. Every agent write use case runs
 * it before the write lands. When the allowance is spent, the write is refused with reason `quota`
 * and the grant is paused (`QUOTA`) through `EndAgentGrant`, which closes its streams and tells its
 * user; the grant resumes when the UTC day ends.
 */
export class ConsumeAgentQuotaUseCase {
  /**
   * @param usage - The atomic daily counter.
   * @param endAgentGrant - Pauses the grant when the allowance is spent.
   * @param clock - Decides the UTC day.
   */
  constructor(
    private readonly usage: AgentUsageRepository,
    private readonly endAgentGrant: EndAgentGrant,
    private readonly clock: Clock,
  ) {}

  /**
   * Counts the write, or refuses it and pauses the grant.
   *
   * @param command - The grant and the request origin.
   * @returns The day's count and what is left, or a `quota` refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: ConsumeAgentQuotaCommand): Promise<Result<AgentQuotaUse, AgentRefusedError>> {
    const limit = command.grant.quotas.editsPerDay;
    const consumption = await this.usage.consume(command.grant.id, utcDay(this.clock.now()), limit);
    if (consumption.consumed) {
      return { success: true, value: { used: consumption.used, left: Math.max(0, limit - consumption.used) } };
    }
    // Pausing an already paused grant is refused by the grant itself; the refusal below stands either way.
    await this.endAgentGrant.pause(command.grant.id, 'QUOTA', {
      actorId: null,
      ...(command.context === undefined ? {} : { context: command.context }),
    });
    return { success: false, error: new AgentRefusedError(AgentRefusal.create('quota')) };
  }
}
