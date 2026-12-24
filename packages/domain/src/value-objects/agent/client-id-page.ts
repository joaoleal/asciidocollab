import { ValidationError } from '../../errors/common/validation-error';

/** Longest ID-page address accepted, in characters. */
const MAX_LENGTH = 512;

/** One label of a DNS name, as a URL parser writes it. */
const DNS_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Longest host that fits a client name; a longer one keeps its end, the part that says whose it is. */
const DISPLAY_LENGTH = 60;

/**
 * Tells whether a host is a public-looking DNS name: at least two labels, not `localhost` and not an IP address.
 *
 * @param hostname - The host as a URL parser wrote it, lower case and without a port.
 * @returns True for a DNS name with a dot.
 */
function isDnsName(hostname: string): boolean {
  const labels = hostname.split('.');
  const last = labels.at(-1) ?? '';
  if (labels.length < 2 || last === 'localhost' || /^\d+$/.test(last)) return false;
  return labels.every((label) => DNS_LABEL.test(label));
}

/**
 * The address of the page a program publishes to identify itself (a Client ID Metadata Document), which is also its
 * `client_id`. Only one spelling of an address is accepted, so one program is never two clients.
 *
 * @invariant Canonical `https` on the default port, at most 512 characters, with a path other than `/`.
 * @invariant No user information, query, fragment or dot segment.
 * @invariant The host is a DNS name with a dot, never an IP address or `localhost`.
 */
export class ClientIdPage {
  private constructor(
    /** The address, exactly as the program sends it as `client_id`. */
    public readonly value: string,
    /** Host that publishes the page, and so vouches for the program. */
    public readonly host: string,
  ) {}

  /**
   * Validates an address.
   *
   * @param value - The `client_id` as sent or stored.
   * @returns The address.
   * @throws {ValidationError} If it breaks an invariant listed on the class.
   */
  static create(value: string): ClientIdPage {
    const page = ClientIdPage.parse(value);
    if (page === null) throw new ValidationError('An ID page address must be canonical https to a DNS name, with a path');
    return page;
  }

  /**
   * Reads a `client_id` that may be an ID-page address or a plain id.
   *
   * @param value - The `client_id` as sent or stored.
   * @returns The address, or null when the value is not an acceptable one.
   */
  static parse(value: string): ClientIdPage | null {
    if (value.length > MAX_LENGTH || !URL.canParse(value)) return null;
    const url = new URL(value);
    // A canonical address equals what the parser writes back, which rules out dot segments and a default port.
    if (url.protocol !== 'https:' || url.href !== value || url.port !== '') return null;
    if (value.includes('?') || value.includes('#') || value.includes('@')) return null;
    if (url.pathname === '/' || !isDnsName(url.hostname)) return null;
    return new ClientIdPage(value, url.hostname);
  }

  /** @returns The host, cut at its start when it is too long for a client name. */
  get displayName(): string {
    return this.host.length <= DISPLAY_LENGTH ? this.host : `…${this.host.slice(1 - DISPLAY_LENGTH)}`;
  }

  /**
   * Compares two addresses by their text.
   *
   * @param other - The value to compare with.
   * @returns True for an ID-page address with the same text.
   */
  equals(other: unknown): boolean {
    return other instanceof ClientIdPage && other.value === this.value;
  }
}
