import { MAX_PLACES_TO_FOLLOW, UserId } from '@asciidocollab/domain';
import { DECIDED_SUGGESTIONS_MAX } from '@asciidocollab/shared';
import type {
  AnchoredPlace,
  AnchorPlacesRequest,
  AnchorPlacesUseCase,
  ApplySuggestionsRequest,
  ApplySuggestionsUseCase,
  PlaceToFollow,
  SuggestionApplication,
  SuggestionApplicationOutcome,
  UndoAcceptedChangesUseCase,
} from '@asciidocollab/domain';
import { BASE64_REGEX, INVALID, isCount, isRecord, parseDocument, parseJson, parseList, toBase64, UUID_REGEX, type EndpointAnswer } from './endpoint-body.js';

/** Path of the internal endpoint the API calls for anchors that follow the places suggestions change. */
export const ANCHOR_PLACES_PATH = '/internal/collab/anchor-places';

/** Path of the internal endpoint the API calls to apply accepted suggestions, or to undo accepted ones. */
export const APPLY_SUGGESTIONS_PATH = '/internal/collab/apply-suggestions';

/** The live use cases the suggestion endpoints translate to. */
export interface SuggestionUseCases {
  /** Turns places into anchors that follow them. */
  anchorPlaces: Pick<AnchorPlacesUseCase, 'execute'>;
  /** Applies accepted suggestions. */
  applySuggestions: Pick<ApplySuggestionsUseCase, 'execute'>;
  /** Takes back accepted ones. */
  undoAcceptedChanges: Pick<UndoAcceptedChangesUseCase, 'execute'>;
}

function parsePlace(value: unknown): PlaceToFollow | null {
  if (!isRecord(value)) return null;
  const { from, to, expected } = value;
  if (!isCount(from) || !isCount(to) || from > to || typeof expected !== 'string') return null;
  return { from, to, expected };
}

/** Reads what an accepted suggestion and an undo have in common. */
function parseChange(id: string | null, value: unknown): SuggestionApplication | null {
  if (!isRecord(value)) return null;
  const { anchor, expected, replacement } = value;
  if (!isRecord(anchor) || typeof anchor.relPos !== 'string' || !BASE64_REGEX.test(anchor.relPos)) return null;
  if (typeof expected !== 'string' || typeof replacement !== 'string') return null;
  return { id, anchor: new Uint8Array(Buffer.from(anchor.relPos, 'base64')), expected, replacement };
}

function parseItem(value: unknown): SuggestionApplication | null {
  if (!isRecord(value)) return null;
  if (value.undo !== undefined) return value.id === undefined ? parseChange(null, value.undo) : null;
  return typeof value.id === 'string' && UUID_REGEX.test(value.id) ? parseChange(value.id, value) : null;
}

/**
 * Validates an anchor-places request body.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseAnchorPlacesBody(raw: string): AnchorPlacesRequest | null {
  const json = parseJson(raw);
  if (json === null) return null;
  const document = parseDocument(json);
  if (Array.isArray(json.places) && json.places.length > MAX_PLACES_TO_FOLLOW) return null;
  const places = parseList(json.places, parsePlace);
  if (document === null || places === null || !isCount(json.baseVersion)) return null;
  return { document, baseVersion: json.baseVersion, places };
}

/** A valid apply-suggestions request: either all accepted suggestions, or all undos. */
export interface ParsedApplySuggestions {
  /** Whether the items take accepted changes back. */
  undo: boolean;
  /** The request to run. */
  request: ApplySuggestionsRequest;
}

/**
 * Validates an apply-suggestions request body. Accepted suggestions and undos never travel together, and
 * there are no more of them than one decision may name.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseApplySuggestionsBody(raw: string): ParsedApplySuggestions | null {
  const json = parseJson(raw);
  if (json === null) return null;
  if (Array.isArray(json.items) && json.items.length > DECIDED_SUGGESTIONS_MAX) return null;
  const document = parseDocument(json);
  const items = parseList(json.items, parseItem);
  if (document === null || items === null || !isCount(json.deadline) || !isRecord(json.attribution)) return null;
  const { userId } = json.attribution;
  if (typeof userId !== 'string' || !UUID_REGEX.test(userId)) return null;
  const undos = items.filter(({ id }) => id === null).length;
  if (undos > 0 && undos < items.length) return null;
  return {
    undo: undos > 0,
    request: {
      document,
      attribution: { userId: UserId.create(userId), grantId: null, agentName: null },
      items,
      deadline: new Date(json.deadline),
    },
  };
}

function placeToWire(place: AnchoredPlace): Record<string, unknown> {
  return place.status === 'anchored' ? { status: 'anchored', relPos: toBase64(place.anchor) } : { status: 'changed', current: place.current };
}

function outcomeToWire(outcome: SuggestionApplicationOutcome): Record<string, unknown> {
  const id = outcome.id === null ? {} : { id: outcome.id };
  if (outcome.status === 'changed') return { ...id, status: 'changed', current: outcome.current };
  return { ...id, status: 'applied', range: toBase64(outcome.range), replaced: outcome.replaced };
}

async function answerAnchorPlaces(raw: string, { anchorPlaces }: SuggestionUseCases): Promise<EndpointAnswer> {
  const request = parseAnchorPlacesBody(raw);
  if (request === null) return INVALID;
  const result = await anchorPlaces.execute(request);
  if (!result.success) return { status: 503, body: { error: 'unavailable' } };
  if (result.value.kind === 'too_old') return { status: 200, body: { tooOld: true, version: result.value.version } };
  return { status: 200, body: { places: result.value.places.map((place) => placeToWire(place)) } };
}

async function answerApplySuggestions(raw: string, { applySuggestions, undoAcceptedChanges }: SuggestionUseCases): Promise<EndpointAnswer> {
  const parsed = parseApplySuggestionsBody(raw);
  if (parsed === null) return INVALID;
  const result = await (parsed.undo ? undoAcceptedChanges : applySuggestions).execute(parsed.request);
  if (!result.success) return { status: 200, body: { deadlineExceeded: true } };
  return { status: 200, body: { version: result.value.version, outcomes: result.value.outcomes.map((outcome) => outcomeToWire(outcome)) } };
}

/** The suggestion endpoints by path; each only translates between the wire and one use case. */
export const SUGGESTION_ENDPOINTS: ReadonlyMap<string, (raw: string, useCases: SuggestionUseCases) => Promise<EndpointAnswer>> = new Map([
  [ANCHOR_PLACES_PATH, answerAnchorPlaces],
  [APPLY_SUGGESTIONS_PATH, answerApplySuggestions],
]);
