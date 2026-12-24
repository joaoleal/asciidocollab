/** @file Places requests take turns for: those of request bodies, and those of the requests in progress. */
import type { ServerResponse } from 'node:http';
import { Tally, once } from './places.js';
import type { Release } from './places.js';
import { Refusal } from './refusal.js';

/** Most places taken at once: in all, from one address and for one person. */
export interface PlaceLimits {
  /** Over everybody. */
  readonly total: number;
  /** From one client address. */
  readonly perAddress: number;
  /** For one person. */
  readonly perPerson: number;
}

/** Most requests waiting for the same places, in all, from one address and for one person. */
const MAX_WAITERS = { total: 512, perAddress: 128, perPerson: 32 };

/** Who asks for places. */
export interface Asking {
  /** The key of the client address. */
  readonly address: string;
  /** The person whose token the request came with. */
  readonly person: string;
}

/** A request waiting for places. */
interface Waiter {
  readonly address: string;
  readonly count: number;
  /**
   * Hands it what it asked for.
   *
   * @param release - Gives that back.
   */
  readonly given: (release: Release) => void;
}

/**
 * Places taken at once, in all, per client address and per person. A request that finds none free waits a
 * little for one, and people take turns, so one with many waiting holds up nobody else.
 */
export class Turns {
  private readonly byAddress = new Tally<string>();
  private readonly byPerson = new Tally<string>();
  /** The requests waiting, per person; the person whose turn is next comes first. */
  private readonly waiting = new Map<string, Waiter[]>();
  private readonly waitingByAddress = new Tally<string>();

  /**
   * @param limits - The most places taken at once.
   * @param waitMs - Longest a request waits for a place, in ms.
   */
  constructor(
    private readonly limits: PlaceLimits,
    private readonly waitMs: number,
  ) {}

  /**
   * Counts the places taken and the requests waiting for one.
   *
   * @returns Their number.
   */
  get held(): number {
    return this.byPerson.total + this.waitingByAddress.total;
  }

  /**
   * Takes a place, or several together, waiting for them when they are not free.
   *
   * @param owner - The address and person it is counted under.
   * @param response - The answer of the request, whose end while waiting gives up the wait.
   * @param count - How many; never more than a person may have.
   * @returns What gives them back.
   * @throws {Refusal} When no place came free in time or too many wait: 429 when its address or person holds as
   *   many as it may, else 503.
   */
  async take(owner: Asking, response: ServerResponse, count = 1): Promise<Release> {
    return this.free(owner, count) ? this.give(owner, count) : this.turn(owner, response, count);
  }

  /** Whether so many more may be given to an owner now. */
  private free(owner: Asking, count: number): boolean {
    return this.byPerson.total + count <= this.limits.total && !this.atBound(owner, count);
  }

  /** Whether so many more are past what the owner's address or person may have. */
  private atBound({ address, person }: Asking, count: number): boolean {
    return this.byAddress.of(address) + count > this.limits.perAddress || this.byPerson.of(person) + count > this.limits.perPerson;
  }

  /** Gives an owner places, whose release gives them to whoever waits. */
  private give({ address, person }: Asking, count: number): Release {
    const releases = [this.byAddress.take(address, count), this.byPerson.take(person, count)];
    return once(() => {
      for (const release of releases) release();
      this.giveFree();
    });
  }

  /**
   * Waits until a place is given to this request.
   *
   * @param owner - The address and person it is counted under.
   * @param response - The answer whose connection may end meanwhile.
   * @param count - How many places it needs.
   * @returns What gives the place back.
   * @throws {Refusal} 429 or 503 when it is not given one.
   */
  private async turn(owner: Asking, response: ServerResponse, count: number): Promise<Release> {
    const { address, person } = owner;
    const queue = this.waiting.get(person) ?? [];
    const full =
      queue.length >= MAX_WAITERS.perPerson ||
      this.waitingByAddress.of(address) >= MAX_WAITERS.perAddress ||
      this.waitingByAddress.total >= MAX_WAITERS.total;
    if (response.destroyed || full) throw this.refusal(owner, count);
    return new Promise<Release>((resolve, reject) => {
      const stopWaiting = this.waitingByAddress.take(address);
      const settle = (): void => {
        clearTimeout(timer);
        response.off('close', giveUp);
        stopWaiting();
      };
      const waiter: Waiter = {
        address,
        count,
        given: (release) => {
          settle();
          resolve(release);
        },
      };
      const giveUp = (): void => {
        settle();
        queue.splice(queue.indexOf(waiter), 1);
        // Emptied by an earlier turn, the queue may have been followed by another one of the same person.
        if (queue.length === 0 && this.waiting.get(person) === queue) this.waiting.delete(person);
        reject(this.refusal(owner, count));
      };
      const timer = setTimeout(giveUp, this.waitMs);
      response.once('close', giveUp);
      queue.push(waiter);
      this.waiting.set(person, queue);
    });
  }

  /** Gives the places that are free to the people waiting, each of whom then goes to the back. */
  private giveFree(): void {
    for (const [person, queue] of this.waiting) {
      if (this.byPerson.total >= this.limits.total) return;
      const next = queue.findIndex(({ address, count }) => this.free({ address, person }, count));
      if (next === -1) continue;
      const [waiter] = queue.splice(next, 1);
      this.waiting.delete(person);
      if (queue.length > 0) this.waiting.set(person, queue);
      waiter?.given(this.give({ address: waiter.address, person }, waiter.count));
    }
  }

  /** Words the refusal of a request that got no place. */
  private refusal(owner: Asking, count: number): Refusal {
    return new Refusal(this.atBound(owner, count) ? 429 : 503, undefined, 1);
  }
}
