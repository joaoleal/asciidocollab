/** The longest provider explanation kept, in characters; anything longer is cut and marked. */
export const PROVIDER_REFUSAL_DETAIL_MAX_LENGTH = 300;

/** Put in place of a credential or secret a provider echoed back. */
const REDACTED = '[redacted]';

/** The shortest value treated as a secret to redact: anything shorter would blank ordinary words. */
const MIN_REDACTED_LENGTH = 6;

/**
 * Reads a provider's own explanation of a refused REST call out of its answer, in words an
 * administrator can act on — for example Bitbucket's "url: Not an allowed webhook destination: not a
 * publicly routable URL", which the status code (a 400) and the generic "Bad request" next to it
 * would hide. Knows the shapes the supported providers answer with:
 *
 * - Bitbucket Cloud: `{ error: { message, fields: { url: ['…'] }, detail } }`;
 * - Bitbucket Data Center: `{ errors: [{ message }] }`;
 * - GitHub: `{ message: 'Validation Failed', errors: [{ field, code, message }] }`;
 * - GitLab: `{ message: '…' }`, `{ message: { url: ['is blocked: …'] } }` and
 *   `{ error, error_description }`.
 *
 * A specific explanation (a field's error, a validation entry) is preferred over the generic
 * sentence the same answer wraps it in, so "Bad request" or "Validation Failed" appear only when
 * nothing more precise came with them.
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
  const { specific, generic } = explanationsIn(body);
  const parts = unique(specific, secrets);
  const chosen = parts.length > 0 ? parts : unique(generic, secrets);
  if (chosen.length === 0) return undefined;
  const joined = chosen.join('; ');
  return joined.length <= PROVIDER_REFUSAL_DETAIL_MAX_LENGTH
    ? joined
    : `${joined.slice(0, PROVIDER_REFUSAL_DETAIL_MAX_LENGTH - 1)}…`;
}

/** An answer's explanations, split into the precise ones and the sentences that only wrap them. */
interface Explanations {
  /** Field errors and validation entries: what exactly was refused. */
  readonly specific: string[];
  /** Top-level sentences such as "Bad request", kept only when nothing precise came with them. */
  readonly generic: string[];
}

/** Every distinct non-empty explanation in `texts`, sanitised, in their order. */
function unique(texts: readonly string[], secrets: readonly string[]): string[] {
  return [...new Set(texts.map((text) => sanitised(text, secrets)).filter((text) => text !== ''))];
}

/** Every human-readable explanation the answer carries, in the order the providers put them. */
function explanationsIn(body: unknown): Explanations {
  if (typeof body === 'string') return { specific: [], generic: [body] };
  if (!isRecord(body)) return { specific: [], generic: [] };
  const specific: string[] = [];
  const generic: string[] = [];
  const error = body.error;
  if (isRecord(error)) {
    specific.push(...fieldErrorsIn(error.fields, (field, text) => `${field}: ${text}`));
    if (typeof error.message === 'string') generic.push(error.message);
    if (typeof error.detail === 'string') generic.push(error.detail);
  }
  if (typeof error === 'string') generic.push(error);
  if (typeof body.error_description === 'string') generic.push(body.error_description);
  if (typeof body.message === 'string') generic.push(body.message);
  // GitLab's field errors read as predicates of the field's name: "url is blocked: …".
  specific.push(...fieldErrorsIn(body.message, (field, text) => `${field} ${text}`));
  if (Array.isArray(body.errors)) {
    for (const entry of body.errors) {
      const text = errorEntryText(entry);
      if (text !== undefined) specific.push(text);
    }
  }
  return { specific, generic };
}

/**
 * The messages of an object of field errors such as `{ url: ['…', '…'] }` (GitLab's `message`,
 * Bitbucket Cloud's `error.fields`), each phrased with its field's name by `phrase`.
 */
function fieldErrorsIn(fields: unknown, phrase: (field: string, text: string) => string): string[] {
  if (!isRecord(fields)) return [];
  const found: string[] = [];
  for (const [field, errors] of Object.entries(fields)) {
    const list: unknown[] = Array.isArray(errors) ? errors : [errors];
    for (const text of list) if (typeof text === 'string') found.push(phrase(field, text));
  }
  return found;
}

/**
 * One entry of an `errors` array: a string, or an object with a `message` (Data Center, GitHub). A
 * GitHub entry without a message names the field and an error code instead: `config: missing field`.
 */
function errorEntryText(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry;
  if (!isRecord(entry)) return undefined;
  if (typeof entry.message === 'string') return entry.message;
  if (typeof entry.code !== 'string') return undefined;
  const code = entry.code.replaceAll('_', ' ');
  return typeof entry.field === 'string' ? `${entry.field}: ${code}` : code;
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
