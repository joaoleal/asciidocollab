/** @file Request bodies: the places they are read from, the pace they must keep, and how long they hold their place. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Tally } from './places.js';
import type { Release, RequestHold } from './places.js';
import { Refusal } from './refusal.js';
import { Turns } from './turns.js';
import type { Asking, Room } from './turns.js';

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
/** With more values than this a small body takes many times its bytes once parsed, and needs a place among the dense ones. */
const MAX_SMALL_VALUES = 1000;
/** Such bodies held at once: each takes up to some 2 MiB until its request is over, all of them 32 MiB. */
const MAX_DENSE_BODIES = { total: 16, perAddress: 8, perPerson: 4 };
/**
 * Most characters of a message with any past Latin-1 in it: a text takes two bytes for each character then. It
 * fits the longest text a tool takes. An upload is longer, and is base64, which has none.
 */
const MAX_WIDE_CHARACTERS = 4 * 1_048_576 + 65_536;
const LETTER_U = 117;
const DIGIT_ZERO = 48;
const QUOTE = 34;
const COMMA = 44;
const OPEN_BRACKET = 91;
const BACKSLASH = 92;
const OPEN_BRACE = 123;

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
 * Tells whether JSON text is longer than a number of characters and has one past Latin-1, written out or
 * escaped: its strings, or it itself, then take twice their length in memory, whatever they are named.
 *
 * @param text - The bytes of the JSON text, valid or not.
 * @param most - The most characters allowed, as JavaScript counts them.
 * @returns True when it is both.
 */
export function isWideAndLongerThan(text: Buffer, most: number): boolean {
  if (text.length <= most) return false;
  let characters = 0;
  let wide = false;
  for (let index = 0; index < text.length; index += 1) {
    const byte = text[index] ?? 0;
    // The later bytes of a character.
    if (byte >= 0x80 && byte < 0xC0) continue;
    characters += byte >= 0xF0 ? 2 : 1;
    if (byte >= 0xC4) wide = true;
    if (byte !== BACKSLASH) continue;
    index += 1;
    if (text[index] !== LETTER_U) continue;
    if (text[index + 1] !== DIGIT_ZERO || text[index + 2] !== DIGIT_ZERO) wide = true;
    index += 4;
  }
  return wide && characters > most;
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

/** Counts the bodies held at once, in all, per client address and per person. */
class BodyCounts implements Room<Asking> {
  private readonly byAddress = new Tally<string>();
  private readonly byPerson = new Tally<string>();

  /**
   * @param limits - The most bodies held at once.
   */
  constructor(private readonly limits: BodyLimits) {}

  get held(): number {
    return this.byPerson.total;
  }

  fits(by: Asking): boolean {
    return this.byPerson.total < this.limits.total && !this.atOwnBound(by);
  }

  atOwnBound({ address, person }: Asking): boolean {
    return this.byAddress.of(address) >= this.limits.perAddress || this.byPerson.of(person) >= this.limits.perPerson;
  }

  take({ address, person }: Asking): Release {
    const releases = [this.byAddress.take(address), this.byPerson.take(person)];
    return () => {
      for (const release of releases) release();
    };
  }
}

/**
 * Makes the places of small bodies that hold many values: apart, since an ordinary batch of edits is one, and
 * slow uploads may keep the places of large ones for minutes. Such a body is read already when it takes one.
 *
 * @param waitMs - Longest a request waits for a place, in ms.
 * @returns The places, for bodies on a session and on none together.
 */
export function densePlaces(waitMs: number): Turns<Asking> {
  return new Turns(new BodyCounts(MAX_DENSE_BODIES), waitMs);
}

/** Places for bodies, those of small ones apart. */
export class BodyPlaces {
  private readonly small: Turns<Asking>;
  private readonly large: Turns<Asking>;

  /**
   * @param limits - Most large bodies held at once.
   * @param waitMs - Longest a request waits for a place, in ms.
   * @param dense - The places of small bodies that hold many values.
   */
  constructor(
    limits: BodyLimits,
    waitMs: number,
    private readonly dense: Turns<Asking>,
  ) {
    this.small = new Turns(new BodyCounts(MAX_SMALL_BODY_READS), waitMs);
    this.large = new Turns(new BodyCounts(limits), waitMs);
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
   * Reads a request's body from a place for it. A small one gives its place back once read. A large one, and a
   * small one of many values, stays in memory for as long as its request is served, however that ends, so it
   * keeps its place until then.
   *
   * @param request - The request, its body unread.
   * @param response - The answer whose end gives up a wait for a place.
   * @param by - Whose the place is, and the request it is held for.
   * @param by.owner - The address and person counted.
   * @param by.hold - What the request holds.
   * @param read - Reads the body, up to the bytes given.
   * @param limit - The most bytes read of a large body.
   * @returns The JSON value it holds, or undefined when it is none.
   * @throws {Refusal} When it gets no place, 400 when it holds too many values, 413 when it is
   *   too long for a text of its characters, or what `read` refuses with.
   */
  async read(
    request: IncomingMessage,
    response: ServerResponse,
    by: { readonly owner: Asking; readonly hold: RequestHold },
    read: (limit: number) => Promise<Buffer>,
    limit: number,
  ): Promise<unknown> {
    const small = isSmall(request);
    const release = by.hold.hold(await (small ? this.small : this.large).take(by.owner, response));
    const body = await read(small ? SMALL_BODY_LIMIT : limit);
    if (mayHoldMoreValuesThan(body, MAX_VALUES)) throw new Refusal(400);
    if (isWideAndLongerThan(body, MAX_WIDE_CHARACTERS)) throw new Refusal(413);
    if (small && mayHoldMoreValuesThan(body, MAX_SMALL_VALUES)) by.hold.hold(await this.dense.take(by.owner, response));
    const message = parsedJson(body);
    if (small) release();
    return message;
  }
}
