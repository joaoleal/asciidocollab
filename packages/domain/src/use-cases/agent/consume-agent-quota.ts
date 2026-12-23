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
 * Counts applied agent writes against their grant's daily allowance. Every agent write runs through
 * `charge`, which counts it before it lands and gives the count back when it applied nothing; a write a
 * person approved is counted by `countApproved` once it applies. When the allowance is spent, the write is
 * refused with reason `quota` and the grant is paused (`QUOTA`) through `EndAgentGrant`, which closes its
 * streams and tells its user; the grant resumes when the UTC day ends.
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
    return this.consumeOn(command, utcDay(this.clock.now()));
  }

  /** Counts the write on the given day, or refuses it and pauses the grant. */
  private async consumeOn(command: ConsumeAgentQuotaCommand, day: string): Promise<Result<AgentQuotaUse, AgentRefusedError>> {
    const limit = command.grant.quotas.editsPerDay;
    const consumption = await this.usage.consume(command.grant.id, day, limit);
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

  /**
   * Charges a write to the day, runs it, and gives the charge back when it applied nothing. Charging first
   * is what keeps the limit for writes running at once; every agent write runs through here, so the day
   * counts applied writes only.
   *
   * @param command - The grant and the request origin.
   * @param write - The write, run only once it is charged.
   * @param applied - Tells from the write's outcome whether it may have changed anything; a write that
   *   throws keeps its charge for the same reason.
   * @returns The write's outcome, or a `quota` refusal without running it.
   * @throws {Error} Whatever the write throws, or a storage failure.
   */
  async charge<T>(command: ConsumeAgentQuotaCommand, write: () => Promise<T>, applied: (outcome: T) => boolean): Promise<Result<T, AgentRefusedError>> {
    // The charge is given back to the day it was taken from, even when the write ends after midnight.
    const day = utcDay(this.clock.now());
    const charged = await this.consumeOn(command, day);
    if (!charged.success) return charged;
    const outcome = await write();
    if (!applied(outcome)) await this.usage.release(command.grant.id, day);
    return { success: true, value: outcome };
  }

  /**
   * Counts a write a person approved and that applied. A person decided, so it is never refused and never
   * pauses the grant; once the day is used up the count stays at the limit, which the grant's next write
   * reaches anyway.
   *
   * @param grant - The grant the write was asked for under.
   * @throws {Error} Only on a storage failure.
   */
  async countApproved(grant: AgentGrant): Promise<void> {
    await this.usage.consume(grant.id, utcDay(this.clock.now()), grant.quotas.editsPerDay);
  }
}
