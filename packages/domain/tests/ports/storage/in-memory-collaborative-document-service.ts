import type {
  AnchorPlacesRequest,
  AnchorPlacesResult,
  AnchoredPlace,
  AgentPresenceRequest,
  AgentPresenceResult,
  AnchoredEditOutcome,
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsResult,
  ApplySuggestionsRequest,
  ApplySuggestionsResult,
  ChangesSince,
  ClaimHolder,
  CollaborativeDocumentService,
  CollaborativeReadError,
  CollaborativeWriteError,
  DocumentRevision,
  LiveEditAnchor,
  FollowingRange,
  LiveDocumentKey,
  RefusedClaim,
  RevisionAuthor,
  SuggestionApplicationOutcome,
  VersionedContent,
} from '../../../src/ports/storage/collaborative-document-service';
import type { Clock } from '../../../src/ports/time/clock';
import type { ActiveAgent } from '../../../src/ports/live/agent-file-activity-store';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import { InMemoryAgentFileActivityStore } from '../live/in-memory-agent-file-activity-store';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import type { Result } from '../../../src/types/result';
import type { TextEdit } from '../../../src/text/carry-over';
import { expectedTextAtAnchor, removedCharacters } from '../../../src/text/carry-over';
import { ApplyOutcomeUnknownError } from '../../../src/errors/content/apply-outcome-unknown';
import { DeadlineExceededError } from '../../../src/errors/content/deadline-exceeded';
import { CollaborativeDocumentUnavailableError } from '../../../src/errors/content/collaborative-document-unavailable';

/** A failure the next call reports, as the live side or the network would. */
export type ScriptedFailure = 'unavailable' | 'outcome_unknown' | 'outcome_unknown_after_apply';

interface JournaledRevision extends DocumentRevision {
  readonly version: number;
}

interface StoredDocument {
  content: string | null;
  version: number;
  journalFrom: number;
  baseContent: Map<number, string>;
  revisions: JournaledRevision[];
  sections: Map<string, { from: number; to: number }>;
}

interface HeldClaim {
  readonly sessionId: string;
  readonly grantId: AgentGrantId;
  readonly yjsStateId: string;
  readonly from: number;
  readonly to: number;
  readonly heldBy: ClaimHolder;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Encodes a range as the fake's following range; only the fake reads it back.
 *
 * @param from - First offset.
 * @param to - Offset past the last character.
 * @returns The opaque bytes.
 */
export function fakeFollowingRange(from: number, to: number): FollowingRange {
  return encoder.encode(`${from}:${to}`);
}

function readFollowingRange(range: FollowingRange): { from: number; to: number } | null {
  const match = /^(\d+):(\d+)$/.exec(decoder.decode(range));
  if (match === null) return null;
  return { from: Number(match[1]), to: Number(match[2]) };
}

function keyOf(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

function lineRange(text: string, from: number, to: number): { from: number; to: number } | null {
  const lines = text.split('\n');
  if (from < 1 || to > lines.length || from > to) return null;
  let start = 0;
  for (let index = 0; index < from - 1; index += 1) start += lines[index].length + 1;
  let end = start;
  for (let index = from - 1; index < to; index += 1) end += lines[index].length + (index < to - 1 ? 1 : 0);
  return { from: start, to: end };
}

function occurrenceRange(text: string, needle: string, n: number): { from: number; to: number } | null {
  let at = -1;
  for (let found = 0; found < n; found += 1) {
    at = text.indexOf(needle, at + 1);
    if (at === -1) return null;
  }
  return { from: at, to: at + needle.length };
}

function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = text;
  for (const edit of edits.toSorted((a, b) => b.from - a.from)) {
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  }
  return result;
}

function overlaps(a: { from: number; to: number }, b: { from: number; to: number }): boolean {
  return a.from < b.to && b.from < a.to;
}

/**
 * The live side in memory: versioned documents with a journal, anchored edits checked by the domain's
 * expected-text rule, accepted suggestions, region claims, deadlines against a clock, and scripted
 * transport failures.
 */
export class InMemoryCollaborativeDocumentService implements CollaborativeDocumentService {
  private readonly documents = new Map<string, StoredDocument>();
  private readonly claims: HeldClaim[] = [];
  private readonly failures: ScriptedFailure[] = [];
  /** Every presence touch, in order, for assertions. */
  readonly touches: { grantId: string; fileNodeId: string | null }[] = [];
  /** Runs when anchors are asked for, as a person typing just then would; null for none. */
  beforeAnchoring: (() => void) | null = null;
  /** What the touches recorded, read back by `activeAgents`. */
  private readonly activity = new InMemoryAgentFileActivityStore();

  /**
   * @param clock - Decides deadlines and the time-based versions.
   */
  constructor(private readonly clock: Clock) {}

  /**
   * Creates or replaces a document.
   *
   * @param document - The document.
   * @param content - Its content.
   * @returns The version it starts at.
   */
  seed(document: LiveDocumentKey, content: string | null): number {
    const version = this.clock.now().getTime();
    this.documents.set(keyOf(document), {
      content,
      version,
      journalFrom: version,
      baseContent: new Map([[version, content ?? '']]),
      revisions: [],
      sections: new Map(),
    });
    return version;
  }

  /**
   * Declares a section's line range, as the live side would find it from the headings.
   *
   * @param document - The document.
   * @param id - The section id.
   * @param fromLine - First line, 1-based.
   * @param toLine - Last line, inclusive.
   */
  defineSection(document: LiveDocumentKey, id: string, fromLine: number, toLine: number): void {
    this.require(document).sections.set(id, { from: fromLine, to: toLine });
  }

  /**
   * Makes a person's edit land, as typing in the editor would.
   *
   * @param document - The document.
   * @param author - Who typed.
   * @param edits - The edits, in the current text's coordinates.
   * @returns The new version.
   */
  type(document: LiveDocumentKey, author: RevisionAuthor, edits: readonly TextEdit[]): number {
    return this.record(this.require(document), author, edits);
  }

  /**
   * Forgets the journal before the current version, as the live side does after a restart.
   *
   * @param document - The document.
   */
  forgetJournal(document: LiveDocumentKey): void {
    const live = this.require(document);
    live.revisions = [];
    live.journalFrom = live.version;
    live.baseContent = new Map([[live.version, live.content ?? '']]);
  }

  /**
   * Makes the next call fail as given.
   *
   * @param failure - `unavailable` (nothing done), `outcome_unknown` (nothing done, answer lost) or
   *   `outcome_unknown_after_apply` (applied, answer lost).
   */
  failNext(failure: ScriptedFailure): void {
    this.failures.push(failure);
  }

  /**
   * Reads a document's current content without a version.
   *
   * @param document - The document.
   * @returns Its content, or undefined when it was never seeded.
   */
  contentOf(document: LiveDocumentKey): string | null | undefined {
    return this.documents.get(keyOf(document))?.content;
  }

  /** @inheritdoc */
  async readVersioned(document: LiveDocumentKey): Promise<Result<VersionedContent, CollaborativeReadError>> {
    if (this.failures.length > 0) {
      this.failures.shift();
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    }
    const live = this.documents.get(keyOf(document));
    if (live === undefined) return { success: true, value: { content: null, version: 0 } };
    return { success: true, value: { content: live.content, version: live.version } };
  }

  /** @inheritdoc */
  async changesSince(
    document: LiveDocumentKey,
    since: number,
    excludeGrantId: AgentGrantId | null,
  ): Promise<Result<ChangesSince, CollaborativeReadError>> {
    if (this.failures.length > 0) {
      this.failures.shift();
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    }
    const live = this.require(document);
    if (since < live.journalFrom) return { success: true, value: { kind: 'too_old', version: live.version } };
    const revisions = live.revisions
      .filter((revision) => revision.version > since)
      .filter((revision) => excludeGrantId === null || revision.by.grantId?.equals(excludeGrantId) !== true)
      .map(({ seq, by, at, edits }) => ({ seq, by, at, edits }));
    return { success: true, value: { kind: 'revisions', version: live.version, revisions } };
  }

  /** @inheritdoc */
  async applyAnchoredEdits(
    request: ApplyAnchoredEditsRequest,
  ): Promise<Result<ApplyAnchoredEditsResult, CollaborativeWriteError>> {
    const scripted = this.beforeWrite(request.deadline);
    if (scripted !== null && scripted !== 'apply_then_lose') return { success: false, error: scripted };
    const live = this.require(request.document);
    const text = live.content ?? '';
    const from = request.baseVersion ?? live.version;
    const base = request.baseVersion === null ? text : live.baseContent.get(from);
    if (from < live.journalFrom || base === undefined) {
      return { success: true, value: { kind: 'too_old', version: live.version } };
    }
    const ranges = request.edits.map((edit) => this.resolve(live, base, request.baseVersion, edit.anchor));
    for (const [second, range] of ranges.entries()) {
      const first = ranges.slice(0, second).findIndex((other) => other !== null && range !== null && overlaps(other, range));
      if (first !== -1) return { success: true, value: { kind: 'overlapping', indexes: [first, second] } };
    }
    const revisions = live.revisions.filter((revision) => revision.version > from).map((revision) => revision.edits);
    const outcomes: AnchoredEditOutcome[] = [];
    const clean: { index: number; edit: TextEdit }[] = [];
    for (const [index, edit] of request.edits.entries()) {
      const anchored = this.resolve(live, base, request.baseVersion, edit.anchor);
      if (anchored === null) {
        outcomes.push({ index, status: 'changed', current: null });
        continue;
      }
      const check = expectedTextAtAnchor({ range: anchored, revisions, live: text, expected: edit.expected });
      if (check.kind !== 'holds') {
        outcomes.push({ index, status: 'changed', current: check.actual });
        continue;
      }
      const holder = this.claimHolderOver(request.document.yjsStateId.value, check.range, request.attribution.grantId);
      if (holder !== null) {
        outcomes.push({ index, status: 'claimed', heldBy: holder });
        continue;
      }
      clean.push({ index, edit: { from: check.range.from, to: check.range.to, insert: edit.replacement } });
    }
    const applying = request.mode === 'atomic' && outcomes.length > 0 ? [] : clean;
    const removedChars = applying.reduce((sum, { edit }) => sum + removedCharacters(text.slice(edit.from, edit.to), edit.insert), 0);
    const documentChars = text.length;
    const threshold = request.deletionThreshold;
    const overThreshold = threshold !== null && (removedChars > threshold.chars || removedChars * 100 > threshold.percent * documentChars);
    if (applying.length > 0 && (request.hold || overThreshold)) {
      const held = applying.map(({ index, edit }) => ({
        index,
        anchor: fakeFollowingRange(edit.from, edit.to),
        line: text.slice(0, edit.from).split('\n').length,
      }));
      return { success: true, value: { kind: 'held', overThreshold, held, refused: outcomes, removedChars, documentChars } };
    }
    let version = live.version;
    if (applying.length > 0) {
      const by: RevisionAuthor = {
        kind: request.attribution.grantId === null ? 'user' : 'agent',
        userId: request.attribution.userId,
        grantId: request.attribution.grantId,
      };
      version = this.record(live, by, applying.map(({ edit }) => edit));
      for (const { index, edit } of applying) {
        outcomes.push({ index, status: 'applied', range: fakeFollowingRange(edit.from, edit.from + edit.insert.length) });
      }
    }
    if (scripted === 'apply_then_lose') return { success: false, error: new ApplyOutcomeUnknownError() };
    outcomes.sort((a, b) => a.index - b.index);
    return { success: true, value: { kind: 'evaluated', version, outcomes, removedChars, documentChars } };
  }

  /** @inheritdoc */
  async anchorPlaces(request: AnchorPlacesRequest): Promise<Result<AnchorPlacesResult, CollaborativeReadError>> {
    if (this.failures.length > 0) {
      this.failures.shift();
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    }
    this.beforeAnchoring?.();
    const live = this.require(request.document);
    if (request.baseVersion < live.journalFrom) return { success: true, value: { kind: 'too_old', version: live.version } };
    const text = live.content ?? '';
    const revisions = live.revisions.filter((revision) => revision.version > request.baseVersion).map((revision) => revision.edits);
    const places = request.places.map((place): AnchoredPlace => {
      const check = expectedTextAtAnchor({ range: place, revisions, live: text, expected: place.expected });
      if (check.kind !== 'holds') return { status: 'changed', current: check.actual };
      return { status: 'anchored', anchor: fakeFollowingRange(check.range.from, check.range.to) };
    });
    return { success: true, value: { kind: 'evaluated', places } };
  }

  /** @inheritdoc */
  async applySuggestions(
    request: ApplySuggestionsRequest,
  ): Promise<Result<ApplySuggestionsResult, CollaborativeWriteError>> {
    const scripted = this.beforeWrite(request.deadline);
    if (scripted !== null && scripted !== 'apply_then_lose') return { success: false, error: scripted };
    const live = this.require(request.document);
    const text = live.content ?? '';
    const outcomes: SuggestionApplicationOutcome[] = [];
    const edits: TextEdit[] = [];
    for (const item of request.items) {
      const range = readFollowingRange(item.anchor);
      if (range === null || range.to > text.length) {
        outcomes.push({ id: item.id, status: 'changed', current: null });
        continue;
      }
      const current = text.slice(range.from, range.to);
      if (current !== item.expected) {
        outcomes.push({ id: item.id, status: 'changed', current });
        continue;
      }
      edits.push({ from: range.from, to: range.to, insert: item.replacement });
      outcomes.push({
        id: item.id,
        status: 'applied',
        range: fakeFollowingRange(range.from, range.from + item.replacement.length),
        replaced: current,
      });
    }
    let version = live.version;
    if (edits.length > 0) {
      version = this.record(live, { kind: 'user', userId: request.attribution.userId, grantId: null }, edits);
    }
    if (scripted === 'apply_then_lose') return { success: false, error: new ApplyOutcomeUnknownError() };
    return { success: true, value: { version, outcomes } };
  }

  /** @inheritdoc */
  async updateAgentPresence(request: AgentPresenceRequest): Promise<Result<AgentPresenceResult, CollaborativeWriteError>> {
    const scripted = this.beforeWrite(request.deadline);
    if (scripted !== null && scripted !== 'apply_then_lose') return { success: false, error: scripted };
    if (request.touch !== null) {
      this.touches.push({ grantId: request.touch.grantId.value, fileNodeId: request.touch.fileNodeId?.value ?? null });
      await this.activity.touch(
        { projectId: request.projectId, grantId: request.touch.grantId, fileNodeId: request.touch.fileNodeId, document: null },
        this.clock.now(),
      );
    }
    const sessionId = request.sessionId;
    const refused: RefusedClaim[] = [];
    if (sessionId !== null && (request.remove || request.upsert !== null)) {
      this.releaseSession(sessionId);
    }
    if (sessionId !== null && request.upsert !== null) {
      const { grantId, agentName, onBehalfOf } = request.upsert;
      for (const claim of request.upsert.claims) {
        const holder = this.claimHolderOver(claim.yjsStateId.value, claim, grantId);
        if (holder === null) {
          this.claims.push({ sessionId, grantId, yjsStateId: claim.yjsStateId.value, from: claim.from, to: claim.to, heldBy: { agentName, onBehalfOf } });
        } else {
          refused.push({ ...claim, heldBy: holder });
        }
      }
    }
    if (scripted === 'apply_then_lose') return { success: false, error: new ApplyOutcomeUnknownError() };
    return { success: true, value: { refused } };
  }

  /** @inheritdoc */
  async activeAgents(projectId: ProjectId): Promise<Result<readonly ActiveAgent[], CollaborativeReadError>> {
    if (this.failures.length > 0) {
      this.failures.shift();
      return { success: false, error: new CollaborativeDocumentUnavailableError() };
    }
    return { success: true, value: await this.activity.activeAgents(projectId, this.clock.now()) };
  }

  private beforeWrite(deadline: Date): CollaborativeWriteError | 'apply_then_lose' | null {
    const failure = this.failures.shift();
    if (failure === 'unavailable') return new CollaborativeDocumentUnavailableError();
    if (failure === 'outcome_unknown') return new ApplyOutcomeUnknownError();
    if (this.clock.now().getTime() > deadline.getTime()) return new DeadlineExceededError();
    if (failure === 'outcome_unknown_after_apply') return 'apply_then_lose';
    return null;
  }

  private releaseSession(sessionId: string): void {
    for (let index = this.claims.length - 1; index >= 0; index -= 1) {
      if (this.claims[index].sessionId === sessionId) this.claims.splice(index, 1);
    }
  }

  private claimHolderOver(
    yjsStateId: string,
    range: { from: number; to: number },
    grantId: AgentGrantId | null,
  ): ClaimHolder | null {
    const held = this.claims.find(
      (claim) => claim.yjsStateId === yjsStateId && overlaps(claim, range) && (grantId === null || !claim.grantId.equals(grantId)),
    );
    return held?.heldBy ?? null;
  }

  private resolve(live: StoredDocument, base: string, baseVersion: number | null, anchor: LiveEditAnchor): { from: number; to: number } | null {
    // Only an anchor that follows the text stands without a version, and only without one.
    if ((anchor.kind === 'followed') !== (baseVersion === null)) return null;
    if (anchor.kind === 'followed') return readFollowingRange(anchor.anchor);
    if (anchor.kind === 'lines') return lineRange(base, anchor.from, anchor.to);
    if (anchor.kind === 'occurrence') return occurrenceRange(base, anchor.text, anchor.n);
    const section = live.sections.get(anchor.id);
    return section === undefined ? null : lineRange(base, section.from, section.to);
  }

  private record(live: StoredDocument, by: RevisionAuthor, edits: readonly TextEdit[]): number {
    const version = Math.max(live.version + 1, this.clock.now().getTime());
    live.content = applyEdits(live.content ?? '', edits);
    live.version = version;
    live.baseContent.set(version, live.content);
    live.revisions.push({ seq: live.revisions.length + 1, by, at: this.clock.now(), edits, version });
    return version;
  }

  private require(document: LiveDocumentKey): StoredDocument {
    const live = this.documents.get(keyOf(document));
    if (live === undefined) throw new Error(`Document not seeded: ${keyOf(document)}`);
    return live;
  }
}
