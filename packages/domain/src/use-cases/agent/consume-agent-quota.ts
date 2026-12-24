import type { AgentGrant } from '../../entities/agent/agent-grant';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { utcDay } from '../../ports/agent/agent-usage.repository';
import type { AgentUsageConsumption, AgentUsageRepository } from '../../ports/agent/agent-usage.repository';
import type { Logger } from '../../ports/observability/logger';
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
 * `charge`, which reserves its count before it lands and gives the count back when it applied nothing; a
 * write a person approved is counted by `countApproved` once it applies. When the allowance is spent, the
 * write is refused with reason `quota`. The grant is paused (`QUOTA`) through `EndAgentGrant`, which closes
 * its streams and tells its user, only when writes that applied fill the allowance: a refusal while another
 * write of the grant is still running only refuses, since that write may give its count back. The grant
 * resumes when the UTC day ends.
 */
export class ConsumeAgentQuotaUseCase {
  /**
   * @param usage - The atomic daily counter.
   * @param endAgentGrant - Pauses the grant when the allowance is spent.
   * @param clock - Decides the UTC day.
   * @param logger - Reports a charge that could not be ended after its write ran.
   */
  constructor(
    private readonly usage: AgentUsageRepository,
    private readonly endAgentGrant: EndAgentGrant,
    private readonly clock: Clock,
    private readonly logger?: Logger,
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

  /** Counts the write on the given day, or refuses it. */
  private async consumeOn(command: ConsumeAgentQuotaCommand, day: string): Promise<Result<AgentQuotaUse, AgentRefusedError>> {
    const limit = command.grant.quotas.editsPerDay;
    const consumption = await this.usage.consume(command.grant.id, day, limit);
    if (consumption.consumed) {
      return { success: true, value: { used: consumption.used, left: Math.max(0, limit - consumption.used) } };
    }
    return this.refuse(command, consumption);
  }

  /**
   * Refuses a write the allowance has no room for, and pauses the grant when writes that applied fill it:
   * the refusal found none still running, so the count can no longer drop that day.
   */
  private async refuse(command: ConsumeAgentQuotaCommand, consumption: AgentUsageConsumption): Promise<Result<never, AgentRefusedError>> {
    if (consumption.inFlight === 0 && consumption.used >= command.grant.quotas.editsPerDay) {
      // Pausing an already paused grant is refused by the grant itself; the refusal below stands either way.
      await this.endAgentGrant.pause(command.grant.id, 'QUOTA', {
        actorId: null,
        ...(command.context === undefined ? {} : { context: command.context }),
      });
    }
    return { success: false, error: new AgentRefusedError(AgentRefusal.create('quota')) };
  }

  /**
   * Charges a write to the day, runs it, and gives the charge back when it applied nothing. Charging first
   * is what keeps the limit for writes running at once; every agent write runs through here, so the day
   * counts applied writes only. The charge stays in flight while the write runs, so a write refused
   * meanwhile does not pause the grant. Ending the charge never changes what the write answered: once the
   * write ran, a failure to keep or give back its charge is only reported. A charge that could not be ended
   * stays in flight until the day ends: it keeps its count, and a refusal meanwhile does not pause the grant.
   *
   * @param command - The grant and the request origin.
   * @param write - The write, run only once it is charged.
   * @param applied - Tells from the write's outcome whether it may have changed anything; a write that
   *   throws keeps its charge for the same reason.
   * @returns The write's outcome, or a `quota` refusal without running it.
   * @throws {Error} Whatever the write throws, or a storage failure while charging.
   */
  async charge<T>(command: ConsumeAgentQuotaCommand, write: () => Promise<T>, applied: (outcome: T) => boolean): Promise<Result<T, AgentRefusedError>> {
    // The charge is given back to the day it was taken from, even when the write ends after midnight.
    const day = utcDay(this.clock.now());
    const reservation = await this.usage.reserve(command.grant.id, day, command.grant.quotas.editsPerDay);
    if (!reservation.consumed) return this.refuse(command, reservation);
    let changed = true;
    try {
      const outcome = await write();
      changed = applied(outcome);
      return { success: true, value: outcome };
    } finally {
      await this.end(command.grant, day, changed);
    }
  }

  /** Keeps or gives back a write's charge; a failure is reported, never thrown, so the write's answer stands. */
  private async end(grant: AgentGrant, day: string, changed: boolean): Promise<void> {
    try {
      await (changed ? this.usage.settle(grant.id, day) : this.usage.release(grant.id, day));
    } catch (error) {
      this.logger?.warn('could not end the charge of an agent write; it stays in flight until the day ends', {
        error,
        grantId: grant.id.value,
        day,
        kept: changed,
      });
    }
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
