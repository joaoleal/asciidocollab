import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';
import type { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import type { AgentActivity } from '@asciidocollab/primitives';
import type { Result } from '../../types/result';
import type { ApplyOutcomeUnknownError } from '../../errors/content/apply-outcome-unknown';
import type { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import type { ActiveAgent } from '../live/agent-file-activity-store';

/** One live document: the project it belongs to and its collaborative state. */
export interface LiveDocumentKey {
  /** Project the document belongs to; the caller has already checked the document is in it. */
  readonly projectId: ProjectId;
  /** Collaborative state of the document. */
  readonly yjsStateId: YjsStateId;
}

/**
 * A document version: a time-based number that only increases, so a later version always means
 * later content.
 */
export type ContentVersionNumber = number;

/** Why a read failed: the live side could not be reached; nothing changed. */
export type CollaborativeReadError = CollaborativeDocumentUnavailableError;

/**
 * Why a write did not report success: refused before it ran (nothing applied), dropped at its
 * deadline (nothing applied), or lost on the way back (it may have applied; re-read).
 */
export type CollaborativeWriteError =
  | CollaborativeDocumentUnavailableError
  | DeadlineExceededError
  | ApplyOutcomeUnknownError;

/** Content with the version it is at. */
export interface VersionedContent {
  /** The live text, or null when the document has no content yet. */
  readonly content: string | null;
  /** The version that covers exactly this content. */
  readonly version: ContentVersionNumber;
}

/** Who made a revision. */
export interface RevisionAuthor {
  /** A person typing, or an agent acting for one. */
  readonly kind: 'user' | 'agent';
  /** The person, or the person the agent acts for. */
  readonly userId: UserId;
  /** The agent's grant, for an agent revision. */
  readonly grantId: AgentGrantId | null;
}

/** Lines of a text, counted from 1, the last one included. */
export interface LineSpan {
  /** First line. */
  readonly from: number;
  /** Last line. */
  readonly to: number;
}

/** What one author changed in one place of a live document, joined over all their revisions of it. */
export interface DocumentChange {
  /** Who changed it. */
  readonly by: RevisionAuthor;
  /** When, for the last time. */
  readonly at: Date;
  /** The lines it is in now. */
  readonly lines: LineSpan;
  /** The text of those lines now, or null when it was not asked for. What was there before is never told. */
  readonly text: string | null;
  /** Whether it reaches into a line the asking session has claimed. */
  readonly overlapsClaim: boolean;
}

/** What others changed since a version, or a note that this can no longer be told. */
export type ChangesSince =
  | {
      /** The journal covers the requested version. */
      readonly kind: 'changes';
      /** The version the changes lead to, in which their lines are counted. */
      readonly version: ContentVersionNumber;
      /** The changes from the first line to the last. */
      readonly changes: readonly DocumentChange[];
    }
  | {
      /** The version is older than the journal, or too much changed since; the caller re-reads the document. */
      readonly kind: 'too_old';
      /** The current version. */
      readonly version: ContentVersionNumber;
      /** Whether the asking session holds a claim there, which the unknown changes may reach into. */
      readonly overlapsClaim: boolean;
    };

/** Where an agent's change applies; resolved in the document at the batch's base version. */
export type EditAnchor =
  | {
      /** Inclusive 1-based line range. */
      readonly kind: 'lines';
      /** First line. */
      readonly from: number;
      /** Last line. */
      readonly to: number;
    }
  | {
      /** A section, by its generated or explicit id. */
      readonly kind: 'section';
      /** Section id. */
      readonly id: string;
    }
  | {
      /** The n-th occurrence of a text. */
      readonly kind: 'occurrence';
      /** Text to look for. */
      readonly text: string;
      /** Which occurrence, 1-based. */
      readonly n: number;
    };

/** Where a change applies: as an agent names it, or by the anchor it was held with for a person's approval. */
export type LiveEditAnchor =
  | EditAnchor
  | {
      /** An anchor that has followed the text since the change was held. */
      readonly kind: 'followed';
      /** The anchor. */
      readonly anchor: FollowingRange;
    };

/** One change of an agent's batch. */
export interface AnchoredEdit {
  /** Where it applies. */
  readonly anchor: LiveEditAnchor;
  /** The text the agent saw there; the change applies only when it is still there. */
  readonly expected: string;
  /** The text that replaces it. */
  readonly replacement: string;
}

/** Who a change is attributed to in the journal and in the editor. */
export interface ChangeAttribution {
  /** The person, or the person the agent acts for. */
  readonly userId: UserId;
  /** The agent's grant, when an agent made the change. */
  readonly grantId: AgentGrantId | null;
  /** The agent's display name, when an agent made the change. */
  readonly agentName: string | null;
}

/** The deletion share and size above which a batch is refused for approval instead of applied. */
export interface DeletionThreshold {
  /** Largest share of the document a batch may remove, in percent. */
  readonly percent: number;
  /** Most characters a batch may remove. */
  readonly chars: number;
}

/** An agent's edit batch. */
export interface ApplyAnchoredEditsRequest {
  /** The document. */
  readonly document: LiveDocumentKey;
  /**
   * The version the agent read; anchors resolve there and are carried over later revisions. Null when
   * every change has an anchor that followed the text, which needs no version and outlives the journal.
   */
  readonly baseVersion: ContentVersionNumber | null;
  /** `atomic`: all changes or none; `partial`: every change that still matches. */
  readonly mode: 'atomic' | 'partial';
  /** When set, a batch removing more than this is held whole, nothing applied. */
  readonly deletionThreshold: DeletionThreshold | null;
  /** Whether to hold the batch whatever it removes, because a person must approve it. */
  readonly hold: boolean;
  /** Whether a person approved exactly these changes, so that regions other agents claimed do not stand in their way. */
  readonly approved: boolean;
  /** Who the changes are attributed to. */
  readonly attribution: ChangeAttribution;
  /** The changes, in request order. */
  readonly edits: readonly AnchoredEdit[];
  /** Absolute time after which the live side drops the work unapplied. */
  readonly deadline: Date;
}

/** An opaque anchor that follows a range through later edits (a packed relative-position pair). */
export type FollowingRange = Uint8Array;

/** What happened to one change of a batch. */
export type AnchoredEditOutcome =
  | {
      /** Position in the request. */
      readonly index: number;
      /** The change landed, or its text was there already. */
      readonly status: 'applied';
      /**
       * Where the text it really changed is, for change markers: a point where it only removed something,
       * null where the text was as wanted already.
       */
      readonly range: FollowingRange | null;
    }
  | {
      /** Position in the request. */
      readonly index: number;
      /** The expected text is no longer there. */
      readonly status: 'changed';
      /** The text now at the anchor, or null when the anchor no longer resolves. */
      readonly current: string | null;
    }
  | {
      /** Position in the request. */
      readonly index: number;
      /** Another agent's live claim covers the anchor. */
      readonly status: 'claimed';
      /** The claim's holder. */
      readonly heldBy: ClaimHolder;
    };

/** Who holds a region claim, as people and agents are told. */
export interface ClaimHolder {
  /** The holding agent's name. */
  readonly agentName: string;
  /** Display name of the person it acts for. */
  readonly onBehalfOf: string;
  /** When the claim lapses unless its agent makes another request. */
  readonly until: Date;
}

/** A change that waits for a person's approval. */
export interface HeldChange {
  /** Position in the request. */
  readonly index: number;
  /** Follows the text it expects through later edits, also after the live side restarted. */
  readonly anchor: FollowingRange;
  /** The first line it is on now, from 1. */
  readonly line: number;
}

/** The answer to an edit batch. */
export type ApplyAnchoredEditsResult =
  | {
      /**
       * The batch was evaluated. In partial mode there is one outcome per change; in atomic mode either
       * every change applied, or nothing did and only the changes that failed are listed.
       */
      readonly kind: 'evaluated';
      /** The version after the batch (unchanged when nothing applied). */
      readonly version: ContentVersionNumber;
      /** Outcomes in request order. */
      readonly outcomes: readonly AnchoredEditOutcome[];
      /** Characters the applied changes made disappear, whatever they added. */
      readonly removedChars: number;
      /** Length of the document before the batch. */
      readonly documentChars: number;
    }
  | {
      /** The base version is older than the journal; nothing applied. */
      readonly kind: 'too_old';
      /** The current version. */
      readonly version: ContentVersionNumber;
    }
  | {
      /** The batch fits but waits for a person: it removes more than the threshold, or was to be held. Nothing applied. */
      readonly kind: 'held';
      /** Whether it removes more than the threshold. */
      readonly overThreshold: boolean;
      /** Each change that fits, with an anchor that follows its text until it is decided. */
      readonly held: readonly HeldChange[];
      /** The changes that do not fit, in partial mode; empty in atomic mode. */
      readonly refused: readonly AnchoredEditOutcome[];
      /** Characters it would remove. */
      readonly removedChars: number;
      /** Length of the document. */
      readonly documentChars: number;
    }
  | {
      /** Two changes of the batch reach into the same text; nothing applied. */
      readonly kind: 'overlapping';
      /** Their positions in the request. */
      readonly indexes: readonly [number, number];
    };

/** A place in a document at a known version, and the text the caller read there. */
export interface PlaceToFollow {
  /** First character offset at the base version. */
  readonly from: number;
  /** Offset just past the last character; equal to `from` for a place between two characters. */
  readonly to: number;
  /** The text the caller read there. */
  readonly expected: string;
}

/** Most places one request may name; the live side refuses a longer list. */
export const MAX_PLACES_TO_FOLLOW = 1000;

/** Places to turn into anchors that follow them, so that a suggestion can be stored with them. */
export interface AnchorPlacesRequest {
  /** The document. */
  readonly document: LiveDocumentKey;
  /** The version the places were read at. */
  readonly baseVersion: ContentVersionNumber;
  /** The places. */
  readonly places: readonly PlaceToFollow[];
}

/** What became of one place. */
export type AnchoredPlace =
  | {
      /** The text is still there. */
      readonly status: 'anchored';
      /** The anchor that follows it from now on. */
      readonly anchor: FollowingRange;
    }
  | {
      /** The text was changed since it was read. */
      readonly status: 'changed';
      /** What is there now, with everything written into it since; null when that cannot be told. */
      readonly current: string | null;
    };

/** The answer to a request for anchors. */
export type AnchorPlacesResult =
  | {
      /** The base version is known. */
      readonly kind: 'evaluated';
      /** One outcome per place, in request order. */
      readonly places: readonly AnchoredPlace[];
    }
  | {
      /** The base version is older than the journal; the caller re-reads the document. */
      readonly kind: 'too_old';
      /** The current version. */
      readonly version: ContentVersionNumber;
    };

/** One accepted suggestion, or one undo of an accepted one. */
export interface SuggestionApplication {
  /** The suggestion's id, or null for an undo (the suggestion is gone by then). */
  readonly id: string | null;
  /** Where it applies in the live document. */
  readonly anchor: FollowingRange;
  /** The text that must be there. */
  readonly expected: string;
  /** The text that replaces it. */
  readonly replacement: string;
}

/** Suggestions accepted together, applied in one transaction. */
export interface ApplySuggestionsRequest {
  /** The document; loaded when nobody has it open. */
  readonly document: LiveDocumentKey;
  /** The person accepting. */
  readonly attribution: ChangeAttribution;
  /** What to apply; an item is never partly applied. */
  readonly items: readonly SuggestionApplication[];
  /** Absolute time after which the live side drops the work unapplied. */
  readonly deadline: Date;
}

/** What happened to one suggestion. */
export type SuggestionApplicationOutcome =
  | {
      /** The suggestion's id, or null for an undo. */
      readonly id: string | null;
      /** It landed. */
      readonly status: 'applied';
      /** Where, so the accept notice can offer Undo. */
      readonly range: FollowingRange;
      /** The text it replaced. */
      readonly replaced: string;
    }
  | {
      /** The suggestion's id, or null for an undo. */
      readonly id: string | null;
      /** The expected text is no longer there. */
      readonly status: 'changed';
      /** The text now at the anchor, or null when it no longer resolves. */
      readonly current: string | null;
    };

/** The answer to an accept or undo. */
export interface ApplySuggestionsResult {
  /** The version after the transaction. */
  readonly version: ContentVersionNumber;
  /** One outcome per item, in request order. */
  readonly outcomes: readonly SuggestionApplicationOutcome[];
}

/** A region an agent's edit session claims in one document. */
export interface RegionClaimRequest {
  /** The document. */
  readonly yjsStateId: YjsStateId;
  /** The version the region was found in; it is carried over everything written since. */
  readonly baseVersion: ContentVersionNumber;
  /** First character offset in that version. */
  readonly from: number;
  /** Offset just past the last character. */
  readonly to: number;
}

/** A claim refused because another grant holds an overlapping one. */
export interface RefusedClaim extends RegionClaimRequest {
  /** Who holds the overlapping claim. */
  readonly heldBy: ClaimHolder;
}

/** What an agent's edit session shows to the people in its project. */
export interface AgentSessionPresence {
  /** The grant the agent acts under. */
  readonly grantId: AgentGrantId;
  /** The files it works on with their documents, the one it is in first. */
  readonly files: readonly { readonly yjsStateId: YjsStateId; readonly fileNodeId: FileNodeId }[];
  /** The agent's name. */
  readonly agentName: string;
  /** Display name of the person it acts for. */
  readonly onBehalfOf: string;
  /** What it does. */
  readonly activity: AgentActivity;
}

/** An agent's presence update: a plain read touch, an edit session's entry, or its removal. */
export interface AgentPresenceRequest {
  /** The project. */
  readonly projectId: ProjectId;
  /** The edit session, absent for a plain read. */
  readonly sessionId: string | null;
  /**
   * A plain request by a grant, recorded as its activity with nothing published; `fileNodeId` is null
   * when the request names no file.
   */
  readonly touch: { readonly grantId: AgentGrantId; readonly fileNodeId: FileNodeId | null } | null;
  /**
   * Publish or renew the session's presence entry. Its claims are taken all or none, in place of those it
   * had; null keeps and renews those.
   */
  readonly upsert: (AgentSessionPresence & { readonly claims: readonly RegionClaimRequest[] | null }) | null;
  /** Remove the session's entry and release its claims. */
  readonly remove: boolean;
  /** Absolute time after which the live side drops the update. */
  readonly deadline: Date;
}

/** The answer to a presence update. */
export interface AgentPresenceResult {
  /** Claims another grant's live claim stands in the way of; when there is one, the session is as it was. */
  readonly refused: readonly RefusedClaim[];
}

/** One open edit session of an agent that just made a request, with the versions the agent last saw. */
export interface SessionToReport {
  /** The project it is in. */
  readonly projectId: ProjectId;
  /** The session. */
  readonly sessionId: string;
  /** What it shows; the request renews it. */
  readonly presence: AgentSessionPresence;
  /** Whether its agent may still claim regions: its claims are renewed then, and given up otherwise. */
  readonly mayClaim: boolean;
  /** The documents to look at, with the version the agent last saw of each. */
  readonly seen: readonly { readonly yjsStateId: YjsStateId; readonly version: ContentVersionNumber }[];
}

/** What others changed in one document of a session. */
export interface SessionDocumentChanges {
  /** The session. */
  readonly sessionId: string;
  /** The document. */
  readonly yjsStateId: YjsStateId;
  /** The changes since the version the agent last saw, without their text. */
  readonly changes: ChangesSince;
}

/** An agent seen in a file. */
export interface AgentInFile {
  /** The agent's name. */
  readonly agentName: string;
  /** Display name of the person it acts for. */
  readonly onBehalfOf: string;
  /** What it does. */
  readonly activity: AgentActivity;
  /** The lines it has claimed, with when each claim lapses. */
  readonly claims: readonly { readonly lines: LineSpan; readonly until: Date }[];
}

/** A person who has a file open. */
export interface PersonInFile {
  /** Who. */
  readonly userId: UserId;
  /** The line their cursor is in, or null when it is not in the text. */
  readonly line: number | null;
}

/** Who is in a file now. */
export interface FilePresence {
  /** The agents with an edit session on it. */
  readonly agents: readonly AgentInFile[];
  /** The people who have it open, each once. */
  readonly people: readonly PersonInFile[];
}

/**
 * How API use cases reach live documents, whose source of truth is the collaboration server. Reads
 * fail only with "unavailable". Every write carries an absolute deadline: work the live side has not
 * applied when it passes is dropped and answered "deadline exceeded" with nothing applied; a write
 * whose answer is lost answers "outcome unknown", and the caller re-reads the version to learn whether
 * it landed. No result mentions the transport.
 */
export interface CollaborativeDocumentService {
  /**
   * Reads a document's content with the version that covers it, closing the open revision first.
   *
   * @param document - The document to read.
   * @returns The content and its version, or "unavailable".
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  readVersioned(document: LiveDocumentKey): Promise<Result<VersionedContent, CollaborativeReadError>>;

  /**
   * Lists what was changed in a document since a version, with the text of the changed lines now.
   *
   * @param document - The document whose journal is read.
   * @param since - The version the caller has.
   * @param excludeGrantId - Leaves out the changes of this grant, so an agent is not told of its own.
   * @returns The changes, a "too old" note, or "unavailable".
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  changesSince(
    document: LiveDocumentKey,
    since: ContentVersionNumber,
    excludeGrantId: AgentGrantId | null,
  ): Promise<Result<ChangesSince, CollaborativeReadError>>;

  /**
   * Applies an agent's anchored edit batch, checking each expected text inside the transaction.
   *
   * @param request - The batch, its base version, mode, threshold, attribution and deadline.
   * @returns The per-change outcomes, "too old", "held", "overlapping", or a write error.
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  applyAnchoredEdits(request: ApplyAnchoredEditsRequest): Promise<Result<ApplyAnchoredEditsResult, CollaborativeWriteError>>;

  /**
   * Makes anchors that follow places of a document through later edits, checking first that the text the
   * caller read is still there. Changes nothing.
   *
   * @param request - The places and the version they were read at.
   * @returns One outcome per place, "too old", or "unavailable".
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  anchorPlaces(request: AnchorPlacesRequest): Promise<Result<AnchorPlacesResult, CollaborativeReadError>>;

  /**
   * Applies accepted suggestions (or undoes accepted ones) in one transaction attributed to the person.
   *
   * @param request - The document, the items, the attribution and the deadline.
   * @returns The per-item outcomes, or a write error.
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  applySuggestions(request: ApplySuggestionsRequest): Promise<Result<ApplySuggestionsResult, CollaborativeWriteError>>;

  /**
   * Records an agent's activity, or publishes, refreshes or removes its edit session's presence and claims.
   *
   * @param request - The touch, upsert or removal, with its deadline.
   * @returns The claims refused, or a write error.
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  updateAgentPresence(request: AgentPresenceRequest): Promise<Result<AgentPresenceResult, CollaborativeWriteError>>;

  /**
   * Renews an agent's open edit sessions after a request of it, and tells what others changed in their
   * documents since the agent last saw them. One call, whatever the number of sessions.
   *
   * @param sessions - The agent's open sessions.
   * @param deadline - Absolute time after which the live side does nothing.
   * @returns The changes of each document asked about, or a write error.
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  reportSessions(sessions: readonly SessionToReport[], deadline: Date): Promise<Result<readonly SessionDocumentChanges[], CollaborativeWriteError>>;

  /**
   * Tells who is in a file: the agents with an edit session on it and the people who have it open.
   *
   * @param projectId - The project; the caller has checked the file is in it.
   * @param fileNodeId - Whose readers and writers are asked for.
   * @returns Who is there and where, or "unavailable". Ids of people: the caller joins their names.
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  presence(projectId: ProjectId, fileNodeId: FileNodeId): Promise<Result<FilePresence, CollaborativeReadError>>;

  /**
   * Lists the agents with a request in a project within the activity window, as the live side recorded
   * them. Grant ids, files and times only: the caller joins names and decides who may see them.
   *
   * @param projectId - The project asked about.
   * @returns One entry per grant, most recently active first, or "unavailable".
   * @throws {Error} Never for a live-side failure, which is returned; only on a programming error.
   */
  activeAgents(projectId: ProjectId): Promise<Result<readonly ActiveAgent[], CollaborativeReadError>>;
}
