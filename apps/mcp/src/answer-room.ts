/** @file The memory answers take from when they are asked of the agent interface until they are sent. */
import type { ServerResponse } from 'node:http';
import { Tally } from './places.js';
import type { Release } from './places.js';
import { Turns } from './turns.js';
import type { Asking, Room } from './turns.js';

const MIB = 1_048_576;
/**
 * Most bytes of answers in memory, as they are sent. One person's share is a small part, so a few who are slow
 * to read theirs hold up only themselves. The last of the total is kept for people who hold nothing: each of
 * them can always make a read, whatever others hold short of that.
 */
const MAX_ANSWER_BYTES = { perPerson: 18 * MIB, total: 64 * MIB, keptForFirst: 24 * MIB };
/** The most bytes sent for one byte of text: a control character is escaped twice. */
const MOST_PER_BYTE = 7;
/** Room for what surrounds the text: its version, and the notice of what others changed. */
const ENVELOPE_BYTES = 65_536;
/** Set aside for an answer that brings no text people wrote, such as a list of projects. */
const SMALL_ANSWER_BYTES = 262_144;
/** Never more is set aside for one answer, so that two still fit beside each other where the read limit was raised. */
export const MAX_SET_ASIDE = 48 * MIB;

/**
 * Works out the most an answer may come to take, as it is sent.
 *
 * @param readLimit - The most bytes of text it may bring, or null when it brings none people wrote.
 * @returns The bytes to set aside for it.
 */
export function setAsideFor(readLimit: number | null): number {
  return readLimit === null ? SMALL_ANSWER_BYTES : Math.min(readLimit * MOST_PER_BYTE + ENVELOPE_BYTES, MAX_SET_ASIDE);
}

/** An answer's share of the memory. */
interface AnswerBytes extends Asking {
  readonly bytes: number;
}

/** Counts the bytes of answers, per person. */
class AnswerCounts implements Room<AnswerBytes> {
  private readonly byPerson = new Tally<string>();

  get held(): number {
    return this.byPerson.total;
  }

  fits(by: AnswerBytes): boolean {
    const most = this.byPerson.of(by.person) === 0 ? MAX_ANSWER_BYTES.total : MAX_ANSWER_BYTES.total - MAX_ANSWER_BYTES.keptForFirst;
    return !this.atOwnBound(by) && this.byPerson.total + by.bytes <= most;
  }

  atOwnBound({ person, bytes }: AnswerBytes): boolean {
    const theirs = this.byPerson.of(person);
    return theirs > 0 && theirs + bytes > MAX_ANSWER_BYTES.perPerson;
  }

  take({ person, bytes }: AnswerBytes): Release {
    return this.byPerson.take(person, bytes);
  }
}

/**
 * Bounds the memory of answers before they are asked for: the agent interface counts what it answered as seen,
 * so an answer it has given is never dropped here.
 */
export class AnswerRoom {
  private readonly turns: Turns<AnswerBytes>;

  /**
   * @param waitMs - Longest a call waits until its answer will fit, in ms.
   */
  constructor(waitMs: number) {
    this.turns = new Turns(new AnswerCounts(), waitMs);
  }

  /**
   * Adds up the bytes counted and the calls waiting.
   *
   * @returns Zero once there is neither.
   */
  get held(): number {
    return this.turns.held;
  }

  /**
   * Sets aside the most an answer may come to take, before it is asked for.
   *
   * @param person - Whose call it is.
   * @param bytes - How much, as `setAsideFor` tells.
   * @param response - The answer of the MCP request, whose end gives up the wait.
   * @returns What gives it back, once the answer has come and is counted by `keep`.
   * @throws {Refusal} When the answers still unread leave no room for it in time.
   */
  async setAside(person: string, bytes: number, response: ServerResponse): Promise<Release> {
    return this.turns.take({ address: person, person, bytes }, response);
  }

  /**
   * Counts an answer that has come, however large.
   *
   * @param person - Whose it is.
   * @param bytes - What it takes as it is sent.
   * @returns What gives it back, once it is sent.
   */
  keep(person: string, bytes: number): Release {
    return this.turns.give({ address: person, person, bytes });
  }
}
