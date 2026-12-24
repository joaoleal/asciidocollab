/** @file Waiting for room: requests that find none free wait a little for some, people taking turns. */
import type { ServerResponse } from 'node:http';
import { Tally, once } from './places.js';
import type { Release } from './places.js';
import { Refusal } from './refusal.js';

/** Most requests waiting for the same room, in all, from one address and for one person. */
const MAX_WAITERS = { total: 512, perAddress: 128, perPerson: 32 };

/** Who asks for room. */
export interface Asking {
  /** The key of the client address. */
  readonly address: string;
  /** The person whose token the request came with. */
  readonly person: string;
}

/** What is shared out, and to whom it may still go. */
export interface Room<By extends Asking> {
  /** How much of it is taken now, zero once nothing is. */
  readonly held: number;
  /**
   * Tells whether what is asked for may be taken now.
   *
   * @param by - Who asks, and for what.
   * @returns True when it fits, for them and in all.
   */
  fits(by: By): boolean;
  /**
   * Tells whether their own share, not everybody's, is what keeps them from more.
   *
   * @param by - Who asks, and for what.
   * @returns True when others giving back would not help them.
   */
  atOwnBound(by: By): boolean;
  /**
   * Takes what is asked for, whether or not it fits.
   *
   * @param by - Who asks, and for what.
   * @returns What gives it back.
   */
  take(by: By): Release;
}

/** A request waiting for room. */
interface Waiter<By> {
  readonly by: By;
  /**
   * Hands it what it asked for.
   *
   * @param release - Gives that back.
   */
  readonly given: (release: Release) => void;
}

/** Shares out a room in turns, so a person with many requests waiting holds up nobody else. */
export class Turns<By extends Asking> {
  /** The requests waiting, per person; the person whose turn is next comes first. */
  private readonly waiting = new Map<string, Waiter<By>[]>();
  private readonly waitingByAddress = new Tally<string>();

  /**
   * @param room - What is shared out; it is taken from only through here.
   * @param waitMs - Longest a request waits, in ms.
   */
  constructor(
    private readonly room: Room<By>,
    private readonly waitMs: number,
  ) {}

  /**
   * Adds up what is taken and the requests waiting.
   *
   * @returns Zero once there is neither.
   */
  get held(): number {
    return this.room.held + this.waitingByAddress.total;
  }

  /**
   * Takes what is asked for, waiting for it when it does not fit.
   *
   * @param by - Who asks, and for what.
   * @param response - The answer of the request, whose end while waiting gives up the wait.
   * @returns What gives it back.
   * @throws {Refusal} When it did not come to fit in time or too many wait: 429 when their own share is taken,
   *   else 503.
   */
  async take(by: By, response: ServerResponse): Promise<Release> {
    return this.room.fits(by) ? this.give(by) : this.turn(by, response);
  }

  /**
   * Takes from the room at once, whether or not it fits.
   *
   * @param by - Who takes, and what.
   * @returns What gives it back, to whoever waits.
   */
  give(by: By): Release {
    const release = this.room.take(by);
    return once(() => {
      release();
      this.giveFree();
    });
  }

  /**
   * Waits until this request is given what it asks for.
   *
   * @param by - Who asks, and for what.
   * @param response - The answer whose connection may end meanwhile.
   * @returns What gives it back.
   * @throws {Refusal} 429 or 503 when it is not given one.
   */
  private async turn(by: By, response: ServerResponse): Promise<Release> {
    const { address, person } = by;
    const queue = this.waiting.get(person) ?? [];
    const full =
      queue.length >= MAX_WAITERS.perPerson ||
      this.waitingByAddress.of(address) >= MAX_WAITERS.perAddress ||
      this.waitingByAddress.total >= MAX_WAITERS.total;
    if (response.destroyed || full) throw this.refusal(by);
    return new Promise<Release>((resolve, reject) => {
      const stopWaiting = this.waitingByAddress.take(address);
      const settle = (): void => {
        clearTimeout(timer);
        response.off('close', giveUp);
        stopWaiting();
      };
      const waiter: Waiter<By> = {
        by,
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
        reject(this.refusal(by));
      };
      const timer = setTimeout(giveUp, this.waitMs);
      response.once('close', giveUp);
      queue.push(waiter);
      this.waiting.set(person, queue);
    });
  }

  /** Gives what is free to the people waiting, each of whom then goes to the back. */
  private giveFree(): void {
    for (const [person, queue] of this.waiting) {
      const next = queue.findIndex(({ by }) => this.room.fits(by));
      if (next === -1) continue;
      const [waiter] = queue.splice(next, 1);
      this.waiting.delete(person);
      if (queue.length > 0) this.waiting.set(person, queue);
      waiter?.given(this.give(waiter.by));
    }
  }

  /** Words the refusal of a request that was given nothing. */
  private refusal(by: By): Refusal {
    return new Refusal(this.room.atOwnBound(by) ? 429 : 503, undefined, 1);
  }
}
