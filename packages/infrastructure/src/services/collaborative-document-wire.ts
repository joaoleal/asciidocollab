import { AgentGrantId, FileNodeId, UserId } from '@asciidocollab/domain';
import type {
  ActiveAgent,
  AgentPresenceRequest,
  AnchoredEditOutcome,
  AnchoredPlace,
  AnchorPlacesRequest,
  AnchorPlacesResult,
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsResult,
  ApplySuggestionsRequest,
  ApplySuggestionsResult,
  ChangesSince,
  DocumentRevision,
  HeldChange,
  LiveEditAnchor,
  RefusedClaim,
  SuggestionApplicationOutcome,
  TextEdit,
  VersionedContent,
  YjsStateId,
} from '@asciidocollab/domain';

/**
 * @file The JSON shapes of the collaboration server's internal agent endpoints, both ways: requests
 * built from the domain's types and answers checked field by field before they become domain values.
 * A malformed answer reads as null, never as a guess.
 */

/** A JSON object. */
type JsonRecord = Record<string, unknown>;

/**
 * Tells whether a value is a JSON object.
 *
 * @param value - Anything parsed from JSON.
 * @returns True for a non-null object.
 */
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Tells whether a value is a whole number from zero.
 *
 * @param value - Anything parsed from JSON.
 * @returns True for a non-negative safe integer.
 */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Encodes an opaque range for the wire.
 *
 * @param range - Packed relative positions.
 * @returns Base64 text.
 */
function rangeToWire(range: Uint8Array): string {
  return Buffer.from(range).toString('base64');
}

/**
 * Decodes an opaque range from the wire.
 *
 * @param value - Base64 text.
 * @returns The bytes, or null when the value is not a string.
 */
function rangeFromWire(value: unknown): Uint8Array | null {
  return typeof value === 'string' ? new Uint8Array(Buffer.from(value, 'base64')) : null;
}

/**
 * Builds the wire shape of an edit anchor.
 *
 * @param anchor - Lines, section, occurrence, or an anchor that followed the text.
 * @returns The JSON anchor of the internal contract.
 */
function anchorToWire(anchor: LiveEditAnchor): JsonRecord {
  switch (anchor.kind) {
    case 'lines': {
      return { lines: [anchor.from, anchor.to] };
    }
    case 'section': {
      return { section: anchor.id };
    }
    case 'occurrence': {
      return { occurrence: { text: anchor.text, n: anchor.n } };
    }
    case 'followed': {
      return { relPos: rangeToWire(anchor.anchor) };
    }
  }
}

/**
 * Reads one text edit.
 *
 * @param value - The JSON edit.
 * @returns The edit, or null when malformed.
 */
function editFromWire(value: unknown): TextEdit | null {
  if (!isRecord(value) || !isCount(value.from) || !isCount(value.to) || typeof value.insert !== 'string') return null;
  return { from: value.from, to: value.to, insert: value.insert };
}

/**
 * Reads every element of a JSON array with one reader.
 *
 * @param value - The JSON array.
 * @param read - Reads one element, null when malformed.
 * @returns The elements, or null when the value is not an array or any element is malformed.
 */
function listFromWire<T>(value: unknown, read: (element: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const element of value) {
    const item = read(element);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

/**
 * Reads one journaled revision.
 *
 * @param value - The JSON revision.
 * @returns The revision, or null when malformed.
 */
function revisionFromWire(value: unknown): DocumentRevision | null {
  if (!isRecord(value) || !isCount(value.seq) || !isCount(value.at) || !isRecord(value.by)) return null;
  const { kind, userId, grantId } = value.by;
  if ((kind !== 'user' && kind !== 'agent') || typeof userId !== 'string') return null;
  if (kind === 'agent' && typeof grantId !== 'string') return null;
  const edits = listFromWire(value.edits, editFromWire);
  if (edits === null) return null;
  return {
    seq: value.seq,
    at: new Date(value.at),
    by: { kind, userId: UserId.create(userId), grantId: typeof grantId === 'string' ? AgentGrantId.create(grantId) : null },
    edits,
  };
}

/**
 * Reads the answer to a versioned read.
 *
 * @param body - The parsed JSON body.
 * @returns The content and version, or null when malformed.
 */
export function versionedContentFromWire(body: unknown): VersionedContent | null {
  if (!isRecord(body) || !isCount(body.version)) return null;
  if (typeof body.content !== 'string' && body.content !== null) return null;
  return { content: body.content, version: body.version };
}

/**
 * Reads the answer to a changes-since request.
 *
 * @param body - The parsed JSON body.
 * @returns The revisions or a "too old" note, or null when malformed.
 */
export function changesSinceFromWire(body: unknown): ChangesSince | null {
  if (!isRecord(body) || !isCount(body.version)) return null;
  if (body.tooOld === true) return { kind: 'too_old', version: body.version };
  const revisions = listFromWire(body.revisions, revisionFromWire);
  return revisions === null ? null : { kind: 'revisions', version: body.version, revisions };
}

/**
 * Builds the body of an anchored-edits request.
 *
 * @param request - The domain's request.
 * @returns The JSON body of the internal contract.
 */
export function anchoredEditsToWire(request: ApplyAnchoredEditsRequest): JsonRecord {
  return {
    projectId: request.document.projectId.value,
    yjsStateId: request.document.yjsStateId.value,
    ...(request.baseVersion === null ? {} : { baseVersion: request.baseVersion }),
    mode: request.mode,
    ...(request.hold ? { hold: true } : {}),
    ...(request.deletionThreshold === null ? {} : { deletionThreshold: request.deletionThreshold }),
    attribution: {
      userId: request.attribution.userId.value,
      ...(request.attribution.grantId === null ? {} : { grantId: request.attribution.grantId.value }),
      ...(request.attribution.agentName === null ? {} : { agentName: request.attribution.agentName }),
    },
    edits: request.edits.map((edit) => ({ anchor: anchorToWire(edit.anchor), expected: edit.expected, replacement: edit.replacement })),
    deadline: request.deadline.getTime(),
  };
}

/**
 * Reads the holder of a claim.
 *
 * @param value - The JSON holder.
 * @returns The holder, or null when malformed.
 */
function holderFromWire(value: unknown): { agentName: string; onBehalfOf: string } | null {
  if (!isRecord(value) || typeof value.agentName !== 'string' || typeof value.onBehalfOf !== 'string') return null;
  return { agentName: value.agentName, onBehalfOf: value.onBehalfOf };
}

/**
 * Reads one change's outcome.
 *
 * @param value - The JSON outcome.
 * @returns The outcome, or null when malformed.
 */
function anchoredOutcomeFromWire(value: unknown): AnchoredEditOutcome | null {
  if (!isRecord(value) || !isCount(value.index)) return null;
  if (value.status === 'applied') {
    const range = rangeFromWire(value.range);
    return range === null ? null : { index: value.index, status: 'applied', range };
  }
  if (value.status === 'changed') {
    if (typeof value.current !== 'string' && value.current !== null && value.current !== undefined) return null;
    return { index: value.index, status: 'changed', current: typeof value.current === 'string' ? value.current : null };
  }
  if (value.status === 'claimed') {
    const heldBy = holderFromWire(value.heldBy);
    return heldBy === null ? null : { index: value.index, status: 'claimed', heldBy };
  }
  return null;
}

/**
 * Reads one change that waits for a person.
 *
 * @param value - The JSON change.
 * @returns The change, or null when malformed.
 */
function heldChangeFromWire(value: unknown): HeldChange | null {
  if (!isRecord(value) || !isCount(value.index) || !isCount(value.line)) return null;
  const anchor = rangeFromWire(value.relPos);
  return anchor === null ? null : { index: value.index, anchor, line: value.line };
}

/**
 * Reads the answer to an anchored-edits request.
 *
 * @param body - The parsed JSON body.
 * @returns The result, or null when malformed.
 */
export function anchoredEditsResultFromWire(body: unknown): ApplyAnchoredEditsResult | null {
  if (!isRecord(body)) return null;
  if (body.tooOld === true) return isCount(body.version) ? { kind: 'too_old', version: body.version } : null;
  if (Array.isArray(body.overlapping)) {
    const [first, second]: unknown[] = body.overlapping;
    return isCount(first) && isCount(second) ? { kind: 'overlapping', indexes: [first, second] } : null;
  }
  if (!isCount(body.removedChars) || !isCount(body.documentChars)) return null;
  if (body.held !== undefined) {
    const held = listFromWire(body.held, heldChangeFromWire);
    const refused = listFromWire(body.refused, anchoredOutcomeFromWire);
    if (held === null || refused === null || typeof body.overThreshold !== 'boolean') return null;
    return { kind: 'held', overThreshold: body.overThreshold, held, refused, removedChars: body.removedChars, documentChars: body.documentChars };
  }
  const outcomes = listFromWire(body.outcomes, anchoredOutcomeFromWire);
  if (!isCount(body.version) || outcomes === null) return null;
  return { kind: 'evaluated', version: body.version, outcomes, removedChars: body.removedChars, documentChars: body.documentChars };
}

/**
 * Builds the body of an anchor-places request.
 *
 * @param request - The domain's request.
 * @returns The JSON body of the internal contract.
 */
export function placesToWire(request: AnchorPlacesRequest): JsonRecord {
  return {
    projectId: request.document.projectId.value,
    yjsStateId: request.document.yjsStateId.value,
    baseVersion: request.baseVersion,
    places: request.places.map(({ from, to, expected }) => ({ from, to, expected })),
  };
}

/**
 * Reads what became of one place.
 *
 * @param value - The JSON outcome.
 * @returns The outcome, or null when malformed.
 */
function placeFromWire(value: unknown): AnchoredPlace | null {
  if (!isRecord(value)) return null;
  if (value.status === 'changed') return { status: 'changed', current: typeof value.current === 'string' ? value.current : null };
  const anchor = value.status === 'anchored' ? rangeFromWire(value.relPos) : null;
  return anchor === null ? null : { status: 'anchored', anchor };
}

/**
 * Reads the answer to an anchor-places request.
 *
 * @param body - The parsed JSON body.
 * @returns The places or a "too old" note, or null when malformed.
 */
export function placesResultFromWire(body: unknown): AnchorPlacesResult | null {
  if (!isRecord(body)) return null;
  if (body.tooOld === true) return isCount(body.version) ? { kind: 'too_old', version: body.version } : null;
  const places = listFromWire(body.places, placeFromWire);
  return places === null ? null : { kind: 'evaluated', places };
}

/**
 * Builds the body of an apply-suggestions request; an item without an id is an undo.
 *
 * @param request - The domain's request.
 * @returns The JSON body of the internal contract.
 */
export function suggestionsToWire(request: ApplySuggestionsRequest): JsonRecord {
  return {
    projectId: request.document.projectId.value,
    yjsStateId: request.document.yjsStateId.value,
    attribution: { userId: request.attribution.userId.value },
    items: request.items.map((item) => {
      const change = { anchor: { relPos: rangeToWire(item.anchor) }, expected: item.expected, replacement: item.replacement };
      return item.id === null ? { undo: change } : { id: item.id, ...change };
    }),
    deadline: request.deadline.getTime(),
  };
}

/**
 * Reads one suggestion's outcome.
 *
 * @param value - The JSON outcome.
 * @returns The outcome, or null when malformed.
 */
function suggestionOutcomeFromWire(value: unknown): SuggestionApplicationOutcome | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id : null;
  if (value.status === 'applied') {
    const range = rangeFromWire(value.range);
    if (range === null || typeof value.replaced !== 'string') return null;
    return { id, status: 'applied', range, replaced: value.replaced };
  }
  if (value.status === 'changed') return { id, status: 'changed', current: typeof value.current === 'string' ? value.current : null };
  return null;
}

/**
 * Reads the answer to an apply-suggestions request.
 *
 * @param body - The parsed JSON body.
 * @returns The result, or null when malformed.
 */
export function suggestionsResultFromWire(body: unknown): ApplySuggestionsResult | null {
  if (!isRecord(body) || !isCount(body.version)) return null;
  const outcomes = listFromWire(body.outcomes, suggestionOutcomeFromWire);
  return outcomes === null ? null : { version: body.version, outcomes };
}

/**
 * Builds the body of an agent-presence request: a touch, an upsert, or a removal.
 *
 * @param request - The domain's request.
 * @returns The JSON body of the internal contract.
 */
export function presenceToWire(request: AgentPresenceRequest): JsonRecord {
  const { touch, upsert } = request;
  return {
    projectId: request.projectId.value,
    ...(request.sessionId === null ? {} : { sessionId: request.sessionId }),
    ...(touch === null ? {} : { touch: { grantId: touch.grantId.value, ...(touch.fileNodeId === null ? {} : { fileNodeId: touch.fileNodeId.value }) } }),
    ...(upsert === null
      ? {}
      : {
          upsert: {
            grantId: upsert.grantId.value,
            ...(upsert.yjsStateId === null ? {} : { yjsStateId: upsert.yjsStateId.value }),
            ...(upsert.fileNodeId === null ? {} : { fileNodeId: upsert.fileNodeId.value }),
            agentName: upsert.agentName,
            onBehalfOf: upsert.onBehalfOf,
            activity: upsert.activity,
            claims: upsert.claims.map((claim) => ({ yjsStateId: claim.yjsStateId.value, from: claim.from, to: claim.to })),
          },
        }),
    ...(request.remove ? { remove: true } : {}),
    deadline: request.deadline.getTime(),
  };
}

/**
 * Reads one refused claim.
 *
 * @param value - The JSON claim.
 * @param yjsStateIdOf - Builds the document id the claim names.
 * @returns The claim, or null when malformed.
 */
function refusedClaimFromWire(value: unknown, yjsStateIdOf: (raw: string) => YjsStateId): RefusedClaim | null {
  if (!isRecord(value) || typeof value.yjsStateId !== 'string' || !isCount(value.from) || !isCount(value.to)) return null;
  const heldBy = holderFromWire(value.heldBy);
  return heldBy === null ? null : { yjsStateId: yjsStateIdOf(value.yjsStateId), from: value.from, to: value.to, heldBy };
}

/**
 * Reads the answer to an agent-presence request.
 *
 * @param body - The parsed JSON body.
 * @param yjsStateIdOf - Builds a document id from its wire form.
 * @returns The refused claims, or null when malformed.
 */
export function presenceResultFromWire(body: unknown, yjsStateIdOf: (raw: string) => YjsStateId): { refused: RefusedClaim[] } | null {
  if (!isRecord(body) || body.ok !== true) return null;
  const refused = listFromWire(body.refused ?? [], (element) => refusedClaimFromWire(element, yjsStateIdOf));
  return refused === null ? null : { refused };
}

/**
 * Tells whether a write's answer says its deadline passed before it ran.
 *
 * @param body - The parsed JSON body.
 * @returns True for `{ deadlineExceeded: true }`.
 */
export function isDeadlineExceeded(body: unknown): boolean {
  return isRecord(body) && body.deadlineExceeded === true;
}

/** A UUID as the domain's identifiers accept it. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads one active agent.
 *
 * @param value - The JSON entry.
 * @returns The agent, or null when any field is malformed.
 */
function activeAgentFromWire(value: unknown): ActiveAgent | null {
  if (!isRecord(value) || typeof value.grantId !== 'string' || !UUID.test(value.grantId)) return null;
  if (typeof value.lastActivityAt !== 'string') return null;
  const lastActivityAt = new Date(value.lastActivityAt);
  if (Number.isNaN(lastActivityAt.getTime())) return null;
  const fileNodeIds = listFromWire(value.fileNodeIds, (element) =>
    typeof element === 'string' && UUID.test(element) ? FileNodeId.create(element) : null,
  );
  if (fileNodeIds === null) return null;
  return { grantId: AgentGrantId.create(value.grantId), fileNodeIds, lastActivityAt };
}

/**
 * Reads the answer to an agent-activity request.
 *
 * @param body - The parsed JSON body.
 * @returns The agents, or null when malformed.
 */
export function activeAgentsFromWire(body: unknown): ActiveAgent[] | null {
  return isRecord(body) ? listFromWire(body.agents, activeAgentFromWire) : null;
}
