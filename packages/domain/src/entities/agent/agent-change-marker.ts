import { ValidationError } from '../../errors/common/validation-error';
import type { AgentChangeMarkerId } from '../../value-objects/ids/agent-change-marker-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { DocumentId } from '../../value-objects/ids/document-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** How long the editor shows who changed a text; the audit record keeps it after that. */
export const AGENT_CHANGE_MARKER_DAYS = 30;

/** The fields of a mark. */
export interface AgentChangeMarkerData {
  /** Identifier of the mark. */
  readonly id: AgentChangeMarkerId;
  /** The document the text is in. */
  readonly documentId: DocumentId;
  /** Follows the changed text through later edits: a packed pair of relative positions. */
  readonly anchorRelPos: Uint8Array;
  /** The grant the agent acted under. */
  readonly grantId: AgentGrantId;
  /** The agent's name when it made the change. */
  readonly agentName: string;
  /** The person it acted for. */
  readonly userId: UserId;
  /** When the change landed. */
  readonly appliedAt: Date;
}

/**
 * A mark on text an agent changed directly, so that people reading it can tell who wrote it and what to
 * recover from git.
 *
 * @invariant `anchorRelPos` is not empty.
 * @invariant `agentName` has at least one visible character.
 */
export class AgentChangeMarker {
  private constructor(private readonly data: AgentChangeMarkerData) {}

  /**
   * Validates the fields and builds a mark, both for a new change and when loading a stored one.
   *
   * @param data - Where the text is, who changed it and when.
   * @returns The mark.
   * @throws {ValidationError} If a field breaks an invariant listed on the class.
   */
  static create(data: AgentChangeMarkerData): AgentChangeMarker {
    if (data.anchorRelPos.length === 0) throw new ValidationError('A change marker needs the place it marks');
    if (data.agentName.trim() === '') throw new ValidationError('A change marker names the agent');
    return new AgentChangeMarker({ ...data, appliedAt: new Date(data.appliedAt) });
  }

  /** @returns Identifier of the mark. */
  get id(): AgentChangeMarkerId {
    return this.data.id;
  }

  /** @returns The document the text is in. */
  get documentId(): DocumentId {
    return this.data.documentId;
  }

  /** @returns The packed pair of relative positions that follows the text. */
  get anchorRelPos(): Uint8Array {
    return this.data.anchorRelPos;
  }

  /** @returns The grant the agent acted under. */
  get grantId(): AgentGrantId {
    return this.data.grantId;
  }

  /** @returns The agent's name when it made the change. */
  get agentName(): string {
    return this.data.agentName;
  }

  /** @returns The person the agent acted for. */
  get userId(): UserId {
    return this.data.userId;
  }

  /** @returns When the change landed. */
  get appliedAt(): Date {
    return new Date(this.data.appliedAt);
  }
}
