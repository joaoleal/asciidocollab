/** @file Request bodies: the places they are read from, the pace they must keep, and how long they hold their place. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Tally, once } from './places.js';
import type { Release, RequestHold } from './places.js';
import { Refusal } from './refusal.js';

/** The slowest a body may arrive. */
export interface BodyPace {
  /** How long a body has at first, and how often its pace is looked at again, in ms. */
  readonly windowMs: number;
  /** What must arrive on average in each such stretch, in bytes a second. */
  readonly minBytesPerSecond: number;
}

/** Most bodies read or held at once: in all, from one address and for one person. */
export interface BodyLimits {
  /** Over everybody. */
  readonly total: number;
  /** From one client address. */
  readonly perAddress: number;
  /** For one person. */
  readonly perPerson: number;
}

/**
 * A body announced up to this size is small, and has places large ones cannot take: nearly every message is
 * this small, and people feeding large bodies slowly would hold them up otherwise. The announced length is the
 * most the HTTP parser hands on. One that announces none is taken for large.
 */
const SMALL_BODY_LIMIT = 65_536;
/** Small bodies read at once: many, since all of them together hold no more than 32 MiB. */
const MAX_SMALL_BODY_READS = { total: 512, perAddress: 64, perPerson: 8 };
/** Most values one message may hold; the API takes no more on the routes the tools call. */
const MAX_VALUES = 100_000;
/** With more values than this a small body takes many times its bytes once parsed, and needs a place of the large ones. */
const MAX_SMALL_VALUES = 1000;
const QUOTE = 34;
const COMMA = 44;
const OPEN_BRACKET = 91;
const BACKSLASH = 92;
const OPEN_BRACE = 123;
/** Most requests waiting for such a place, in all, from one address and for one person; none of their bodies is read yet. */
const MAX_BODY_WAITERS = { total: 512, perAddress: 128, perPerson: 32 };

/**
 * Refuses a request that announces a larger body than is read, before it costs anything.
 *
 * @param request - The incoming request, its body unread.
 * @param limit - The most bytes read.
 * @throws {Refusal} 413 when it announces more.
 */
export function refuseAnnounced(request: IncomingMessage, limit: number): void {
  const declared = Number(request.headers['content-length'] ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) throw new Refusal(413);
}

/**
 * Tells whether a request body is read from the places of small ones.
 *
 * @param request - The incoming request, its body unread.
 * @returns True only for a body whose announced length is small.
 */
function isSmall(request: IncomingMessage): boolean {
  const declared = request.headers['content-length'];
  return declared !== undefined && Number(declared) <= SMALL_BODY_LIMIT;
}

/**
 * Reads a request body within a limit.
 *
 * @param request - The incoming request, its body unread.
 * @param limit - The most bytes read.
 * @param onBytes - Told how many bytes have arrived in all, each time more do.
 * @returns The bytes read.
 * @throws {Refusal} 413 when it is larger.
 */
async function readBody(request: IncomingMessage, limit: number, onBytes?: (size: number) => void): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > limit) throw new Refusal(413);
    chunks.push(bytes);
    onBytes?.(size);
  }
  return Buffer.concat(chunks);
}

/**
 * Reads a request body that must arrive whole within a time limit.
 *
 * @param request - The request whose body is still unread.
 * @param limit - The most bytes read.
 * @param timeoutMs - How long it may take, in ms.
 * @returns The bytes of the whole body.
 * @throws {Refusal} 413 over the limit; 408 past the time limit.
 */
export async function readBodyWithin(request: IncomingMessage, limit: number, timeoutMs: number): Promise<Buffer> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Refusal(408)), timeoutMs);
  });
  try {
    return await Promise.race([readBody(request, limit), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads a request body that must keep up a pace: a large upload gets the time it needs, while one fed a
 * few bytes at a time, or one that stalls, soon ends.
 *
 * @param request - The request whose body is still unread.
 * @param limit - The most bytes read.
 * @param pace - The slowest it may arrive.
 * @returns The bytes of the whole body.
 * @throws {Refusal} 413 over the limit; 408 when it falls behind the pace, which is no failed
 *   authentication.
 */
export async function readBodyAtPace(request: IncomingMessage, limit: number, pace: BodyPace): Promise<Buffer> {
  let arrived = 0;
  let before = 0;
  let timer: NodeJS.Timeout | undefined;
  const least = (pace.minBytesPerSecond * pace.windowMs) / 1000;
  // Each stretch of time is judged alone: bytes sent fast at first buy no time to stall afterwards.
  const late = new Promise<never>((_resolve, reject) => {
    timer = setInterval(() => {
      if (arrived - before < least) reject(new Refusal(408));
      before = arrived;
    }, pace.windowMs);
  });
  try {
    const body = readBody(request, limit, (size) => {
      arrived = size;
    });
    return await Promise.race([body, late]);
  } finally {
    clearInterval(timer);
  }
}

/**
 * Finds where a JSON string ends.
 *
 * @param text - The bytes of the JSON text.
 * @param start - The position of the opening quote.
 * @returns The position of the closing quote, or the end of a text that has none.
 */
function endOfString(text: Buffer, start: number): number {
  for (let end = start + 1; end < text.length; end += 1) {
    const byte = text[end];
    if (byte === QUOTE) return end;
    // Whatever a backslash escapes, a quote or another one, ends no string.
    if (byte === BACKSLASH) end += 1;
  }
  return text.length;
}

/**
 * Tells whether JSON text may parse into more than a number of values, by the rule the API has for its agent
 * routes: every value but the first needs a comma or an opening bracket outside strings, so those are counted,
 * with one for the first, and nothing is built to find out. Many small values take some thirty times their
 * bytes once parsed, while a long text, such as an upload, takes little more than its own.
 *
 * @param text - The bytes of the JSON text, valid or not.
 * @param most - The most values allowed.
 * @returns True once there are more.
 */
export function mayHoldMoreValuesThan(text: Buffer, most: number): boolean {
  let marks = 1;
  for (let index = 0; index < text.length; index += 1) {
    const byte = text[index];
    if (byte === QUOTE) index = endOfString(text, index);
    else if (byte === COMMA || byte === OPEN_BRACKET || byte === OPEN_BRACE) {
      marks += 1;
      if (marks > most) return true;
    }
  }
  return false;
}

/**
 * Parses a request body.
 *
 * @param body - Its bytes.
 * @returns The JSON value, or undefined when it is none.
 */
function parsedJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Whose request a body belongs to. */
interface BodyOwner {
  /** The key of the client address. */
  readonly address: string;
  /** The person whose token it came with. */
  readonly person: string;
}

/** A request waiting to have its body read. */
interface BodyWaiter {
  readonly address: string;
  /**
   * Hands it a place.
   *
   * @param release - Gives that place back.
   */
  readonly given: (release: Release) => void;
}

/**
 * Places for request bodies held at once, in all, per client address and per person. A request that
 * finds none free waits a little for one, and people take turns, so one with many waiting holds up nobody
 * else.
 */
class BodyReads {
  private readonly byAddress = new Tally<string>();
  private readonly byPerson = new Tally<string>();
  /** The requests waiting, per person; the person whose turn is next comes first. */
  private readonly waiting = new Map<string, BodyWaiter[]>();
  private readonly waitingByAddress = new Tally<string>();

  /**
   * @param limits - The most bodies read at once.
   * @param waitMs - Longest a request waits for a place, in ms.
   */
  constructor(
    private readonly limits: BodyLimits,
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
   * Takes a place, waiting for one when none is free.
   *
   * @param owner - The address and person it is counted under.
   * @param response - The answer of the request, whose end while waiting gives up the wait.
   * @returns What gives the place back.
   * @throws {Refusal} When no place came free in time or too many wait: 429 when its address or person holds as
   *   many as it may, else 503.
   */
  async take(owner: BodyOwner, response: ServerResponse): Promise<Release> {
    return this.free(owner) ? this.give(owner) : this.turn(owner, response);
  }

  /** Whether one more body may be read for an owner now. */
  private free(owner: BodyOwner): boolean {
    return this.byPerson.total < this.limits.total && !this.atBound(owner);
  }

  /** Whether the owner's address or person has as many bodies being read as it may. */
  private atBound({ address, person }: BodyOwner): boolean {
    return this.byAddress.of(address) >= this.limits.perAddress || this.byPerson.of(person) >= this.limits.perPerson;
  }

  /** Gives an owner a place, whose release gives it to whoever waits. */
  private give({ address, person }: BodyOwner): Release {
    const releases = [this.byAddress.take(address), this.byPerson.take(person)];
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
   * @returns What gives the place back.
   * @throws {Refusal} 429 or 503 when it is not given one.
   */
  private async turn(owner: BodyOwner, response: ServerResponse): Promise<Release> {
    const { address, person } = owner;
    const queue = this.waiting.get(person) ?? [];
    const full =
      queue.length >= MAX_BODY_WAITERS.perPerson ||
      this.waitingByAddress.of(address) >= MAX_BODY_WAITERS.perAddress ||
      this.waitingByAddress.total >= MAX_BODY_WAITERS.total;
    if (response.destroyed || full) throw this.refusal(owner);
    return new Promise<Release>((resolve, reject) => {
      const stopWaiting = this.waitingByAddress.take(address);
      const settle = (): void => {
        clearTimeout(timer);
        response.off('close', giveUp);
        stopWaiting();
      };
      const waiter: BodyWaiter = {
        address,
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
        reject(this.refusal(owner));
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
      const next = queue.findIndex(({ address }) => this.free({ address, person }));
      if (next === -1) continue;
      const [waiter] = queue.splice(next, 1);
      this.waiting.delete(person);
      if (queue.length > 0) this.waiting.set(person, queue);
      waiter?.given(this.give({ address: waiter.address, person }));
    }
  }

  /** Words the refusal of a request that got no place. */
  private refusal(owner: BodyOwner): Refusal {
    return new Refusal(this.atBound(owner) ? 429 : 503, undefined, 1);
  }
}

/** Places for bodies, those of small ones apart. */
export class BodyPlaces {
  private readonly small: BodyReads;
  private readonly large: BodyReads;

  /**
   * @param limits - Most large bodies held at once.
   * @param waitMs - Longest a request waits for a place, in ms.
   */
  constructor(limits: BodyLimits, waitMs: number) {
    this.small = new BodyReads(MAX_SMALL_BODY_READS, waitMs);
    this.large = new BodyReads(limits, waitMs);
  }

  /**
   * Counts the places taken and the requests waiting for one.
   *
   * @returns Their number.
   */
  get held(): number {
    return this.small.held + this.large.held;
  }

  /**
   * Reads a request's body from a place for it. A small one gives its place back once read. A large one stays
   * in memory for as long as its request is served, however that ends, so it keeps its place until then.
   *
   * @param request - The request, its body unread.
   * @param response - The answer whose end gives up a wait for a place.
   * @param by - Whose the place is, and the request it is held for.
   * @param by.owner - The address and person counted.
   * @param by.hold - What the request holds.
   * @param read - Reads the body, up to the bytes given.
   * @param limit - The most bytes read of a large body.
   * @returns The JSON value it holds, or undefined when it is none.
   * @throws {Refusal} When it gets no place, 400 when it holds too many values, or what `read` refuses with.
   */
  async read(
    request: IncomingMessage,
    response: ServerResponse,
    by: { readonly owner: BodyOwner; readonly hold: RequestHold },
    read: (limit: number) => Promise<Buffer>,
    limit: number,
  ): Promise<unknown> {
    const small = isSmall(request);
    const release = by.hold.hold(await (small ? this.small : this.large).take(by.owner, response));
    const body = await read(small ? SMALL_BODY_LIMIT : limit);
    if (mayHoldMoreValuesThan(body, MAX_VALUES)) throw new Refusal(400);
    if (small && mayHoldMoreValuesThan(body, MAX_SMALL_VALUES)) by.hold.hold(await this.large.take(by.owner, response));
    const message = parsedJson(body);
    if (small) release();
    return message;
  }
}
