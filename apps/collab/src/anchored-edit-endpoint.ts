import { AgentGrantId, CollaborativeDocumentUnavailableError, UserId } from '@asciidocollab/domain';
import type {
  AnchoredEdit,
  AnchoredEditOutcome,
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsUseCase,
  ChangeAttribution,
  DeletionThreshold,
  LiveEditAnchor,
} from '@asciidocollab/domain';
import { BASE64_REGEX, INVALID, isCount, isRecord, parseDocument, parseJson, parseList, toBase64, UUID_REGEX, type EndpointAnswer } from './endpoint-body.js';

/** Path of the internal endpoint the API calls to apply an agent's edit batch. */
export const APPLY_ANCHORED_EDITS_PATH = '/internal/collab/apply-anchored-edits';

/** The live use case the endpoint translates to. */
export interface AnchoredEditUseCases {
  /** Applies an agent's batch where its text is still there. */
  applyAnchoredEdits: Pick<ApplyAnchoredEditsUseCase, 'execute'>;
}

function parseAnchor(value: unknown): LiveEditAnchor | null {
  if (!isRecord(value)) return null;
  if (value.relPos !== undefined) {
    if (typeof value.relPos !== 'string' || !BASE64_REGEX.test(value.relPos)) return null;
    return { kind: 'followed', anchor: new Uint8Array(Buffer.from(value.relPos, 'base64')) };
  }
  if (Array.isArray(value.lines)) {
    const [from, to]: unknown[] = value.lines;
    return value.lines.length === 2 && isCount(from) && isCount(to) ? { kind: 'lines', from, to } : null;
  }
  if (typeof value.section === 'string') return { kind: 'section', id: value.section };
  if (!isRecord(value.occurrence)) return null;
  const { text, n } = value.occurrence;
  return typeof text === 'string' && isCount(n) ? { kind: 'occurrence', text, n } : null;
}

function parseEdit(value: unknown): AnchoredEdit | null {
  if (!isRecord(value)) return null;
  const anchor = parseAnchor(value.anchor);
  const { expected, replacement } = value;
  if (anchor === null || typeof expected !== 'string' || typeof replacement !== 'string') return null;
  return { anchor, expected, replacement };
}

function parseAttribution(value: unknown): ChangeAttribution | null {
  if (!isRecord(value)) return null;
  const { userId, grantId, agentName } = value;
  if (typeof userId !== 'string' || !UUID_REGEX.test(userId)) return null;
  if (grantId !== undefined && (typeof grantId !== 'string' || !UUID_REGEX.test(grantId))) return null;
  if (agentName !== undefined && typeof agentName !== 'string') return null;
  return { userId: UserId.create(userId), grantId: grantId === undefined ? null : AgentGrantId.create(grantId), agentName: agentName ?? null };
}

function parseThreshold(value: unknown): DeletionThreshold | null {
  return isRecord(value) && isCount(value.percent) && isCount(value.chars) ? { percent: value.percent, chars: value.chars } : null;
}

/**
 * Validates an apply-anchored-edits request body.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseApplyAnchoredEditsBody(raw: string): ApplyAnchoredEditsRequest | null {
  const json = parseJson(raw);
  if (json === null) return null;
  const document = parseDocument(json);
  const attribution = parseAttribution(json.attribution);
  const edits = parseList(json.edits, parseEdit);
  const deletionThreshold = parseThreshold(json.deletionThreshold);
  const { baseVersion = null, hold = false, approved = false, mode, deadline } = json;
  if (document === null || attribution === null || edits === null) return null;
  if (json.deletionThreshold !== undefined && deletionThreshold === null) return null;
  // Only an anchor that followed the text can be found without a version.
  if (baseVersion !== null && !isCount(baseVersion)) return null;
  if (baseVersion === null && edits.some(({ anchor }) => anchor.kind !== 'followed')) return null;
  if (typeof hold !== 'boolean' || typeof approved !== 'boolean') return null;
  if (!isCount(deadline) || (mode !== 'atomic' && mode !== 'partial')) return null;
  return { document, baseVersion, mode, deletionThreshold, hold, approved, attribution, edits, deadline: new Date(deadline) };
}

function outcomeToWire(outcome: AnchoredEditOutcome): Record<string, unknown> {
  return outcome.status === 'applied' && outcome.range !== null ? { ...outcome, range: toBase64(outcome.range) } : { ...outcome };
}

/**
 * Answers a request to apply an agent's edit batch.
 *
 * @param raw - The raw JSON request body.
 * @param useCases - The live use case behind the endpoint.
 * @returns The status and body to write.
 */
export async function answerApplyAnchoredEdits(raw: string, { applyAnchoredEdits }: AnchoredEditUseCases): Promise<EndpointAnswer> {
  const request = parseApplyAnchoredEditsBody(raw);
  if (request === null) return INVALID;
  const result = await applyAnchoredEdits.execute(request);
  if (!result.success) {
    if (result.error instanceof CollaborativeDocumentUnavailableError) return { status: 503, body: { error: 'unavailable' } };
    return { status: 200, body: { deadlineExceeded: true } };
  }
  const { value } = result;
  switch (value.kind) {
    case 'too_old': {
      return { status: 200, body: { tooOld: true, version: value.version } };
    }
    case 'held': {
      const { overThreshold, held, refused, removedChars, documentChars } = value;
      const changes = held.map(({ index, anchor, line }) => ({ index, relPos: toBase64(anchor), line }));
      return { status: 200, body: { overThreshold, held: changes, refused: refused.map((outcome) => outcomeToWire(outcome)), removedChars, documentChars } };
    }
    case 'overlapping': {
      return { status: 200, body: { overlapping: value.indexes } };
    }
    case 'evaluated': {
      const { version, outcomes, removedChars, documentChars } = value;
      return { status: 200, body: { version, outcomes: outcomes.map((outcome) => outcomeToWire(outcome)), removedChars, documentChars } };
    }
  }
}
