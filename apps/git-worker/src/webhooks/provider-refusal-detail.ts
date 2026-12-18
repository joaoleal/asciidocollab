/** The longest provider explanation kept, in characters; anything longer is cut and marked. */
export const PROVIDER_REFUSAL_DETAIL_MAX_LENGTH = 300;

/** Put in place of a credential or secret a provider echoed back. */
const REDACTED = '[redacted]';

/** The shortest value treated as a secret to redact: anything shorter would blank ordinary words. */
const MIN_REDACTED_LENGTH = 6;

/**
 * Reads a provider's own explanation of a refused REST call out of its answer, in words an
 * administrator can act on — for example Bitbucket's "Not an allowed webhook destination: URL
 * resolution failed", which the status code alone (a 400) would hide. Knows the shapes the supported
 * providers answer with: Bitbucket Cloud's `error.message`, Bitbucket Data Center's and GitHub's
 * `errors[].message`, GitHub's top-level `message`, and GitLab's `message` (a string, or an object of
 * field errors) and `error`/`error_description`.
 *
 * The result is safe to log and to show: control characters become spaces, every value in `secrets`
 * (the credential and the webhook secret the call carried) is replaced wherever it appears, and the
 * text is bounded to {@link PROVIDER_REFUSAL_DETAIL_MAX_LENGTH} characters.
 *
 * @param body - The provider's parsed JSON answer (or its text).
 * @param secrets - Values that must never appear in the result.
 * @returns The explanation, or undefined when the answer carries none.
 */
export function providerRefusalDetail(body: unknown, secrets: readonly string[]): string | undefined {
  const parts = [...new Set(explanationsIn(body).map((part) => sanitised(part, secrets)).filter((part) => part !== ''))];
  if (parts.length === 0) return undefined;
  const joined = parts.join('; ');
  return joined.length <= PROVIDER_REFUSAL_DETAIL_MAX_LENGTH
    ? joined
    : `${joined.slice(0, PROVIDER_REFUSAL_DETAIL_MAX_LENGTH - 1)}…`;
}

/** Every human-readable explanation the answer carries, in the order the providers put them. */
function explanationsIn(body: unknown): string[] {
  if (typeof body === 'string') return [body];
  if (!isRecord(body)) return [];
  const found: string[] = [];
  const error = body.error;
  if (isRecord(error) && typeof error.message === 'string') found.push(error.message);
  if (typeof error === 'string') found.push(error);
  if (typeof body.error_description === 'string') found.push(body.error_description);
  found.push(...messagesIn(body.message));
  if (Array.isArray(body.errors)) {
    for (const entry of body.errors) {
      if (typeof entry === 'string') found.push(entry);
      else if (isRecord(entry) && typeof entry.message === 'string') found.push(entry.message);
    }
  }
  return found;
}

/** GitLab's `message`: a sentence, or field errors such as `{ url: ['is blocked: …'] }`. */
function messagesIn(message: unknown): string[] {
  if (typeof message === 'string') return [message];
  if (!isRecord(message)) return [];
  const found: string[] = [];
  for (const [field, errors] of Object.entries(message)) {
    const list: unknown[] = Array.isArray(errors) ? errors : [errors];
    for (const text of list) if (typeof text === 'string') found.push(`${field} ${text}`);
  }
  return found;
}

/** One explanation with control characters, runs of white space and every secret taken out. */
function sanitised(text: string, secrets: readonly string[]): string {
  let clean = text;
  for (const secret of secrets) {
    if (secret.length >= MIN_REDACTED_LENGTH) clean = clean.split(secret).join(REDACTED);
  }
  return clean.replaceAll(/[\p{Cc}\p{Cf}]+/gu, ' ').replaceAll(/\s+/g, ' ').trim();
}

/** Narrows an unknown JSON value to an object whose members can be read. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
