import { isAgentActivity } from '@asciidocollab/primitives';
import type { AgentActivity } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import type { AgentEditSessionId } from '../../value-objects/ids/agent-edit-session-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** How long a session outlives its agent's last request. */
export const AGENT_EDIT_SESSION_LIFETIME_MS = 10 * 60 * 1000;

/** Most files one session names: each is looked at again on every request of the agent. */
export const EDIT_SESSION_FILES_MAX = 10;

/** Most sessions one agent has open at once, in all its projects. */
export const OPEN_EDIT_SESSIONS_MAX = 5;

/** Most regions one session claims: people see each of them as a band beside their text. */
export const EDIT_SESSION_REGIONS_MAX = 20;

/** What an agent announces when it starts to work. */
export interface AgentEditSessionOpening {
  /** Identifier of the session. */
  readonly id: AgentEditSessionId;
  /** The grant the agent acts under. */
  readonly grantId: AgentGrantId;
  /** The project it works in. */
  readonly projectId: ProjectId;
  /** The files it works on, the one it is in first. */
  readonly fileNodeIds: readonly FileNodeId[];
  /** The version of each file the agent last saw, by file id. */
  readonly lastSeen: ReadonlyMap<string, number>;
  /** What it does; arrives unchecked. */
  readonly activity: string;
}

/** The fields a session is loaded from. */
export interface AgentEditSessionData extends AgentEditSessionOpening {
  /** When it ends without another request. */
  readonly expiresAt: Date;
  /** When it was closed, or null. */
  readonly closedAt: Date | null;
  /** When it was opened. */
  readonly createdAt: Date;
}

/**
 * An agent's announcement that it works on some files: while it is open, people see the agent there and
 * the agent hears of every change others make to those files. It ends when the agent closes it, or ten
 * minutes after its last request.
 *
 * @invariant There is at least one file and there are at most {@link EDIT_SESSION_FILES_MAX}, each named once.
 * @invariant Every last seen version is a whole number and of one of the files.
 * @invariant `activity` is a known one.
 */
export class AgentEditSession {
  private constructor(
    private readonly data: AgentEditSessionData,
    /** What the agent does. */
    readonly activity: AgentActivity,
  ) {}

  /**
   * Starts a session.
   *
   * @param opening - Who works on what.
   * @param now - The request that opens it.
   * @returns It, open for ten minutes.
   * @throws {ValidationError} If a field breaks an invariant listed on the class.
   */
  static open(opening: AgentEditSessionOpening, now: Date): AgentEditSession {
    return AgentEditSession.create({
      ...opening,
      expiresAt: new Date(now.getTime() + AGENT_EDIT_SESSION_LIFETIME_MS),
      closedAt: null,
      createdAt: now,
    });
  }

  /**
   * Validates the fields and builds a session, new or stored.
   *
   * @param data - The fields.
   * @returns The announcement as it stands.
   * @throws {ValidationError} If a field breaks an invariant listed on the class.
   */
  static create(data: AgentEditSessionData): AgentEditSession {
    const { fileNodeIds, lastSeen, activity, expiresAt, closedAt, createdAt } = data;
    const files = new Set(fileNodeIds.map(({ value }) => value));
    if (files.size === 0) throw new ValidationError('An edit session names at least one file');
    if (files.size < fileNodeIds.length) throw new ValidationError('An edit session names each file once');
    if (files.size > EDIT_SESSION_FILES_MAX) throw new ValidationError(`An edit session names at most ${EDIT_SESSION_FILES_MAX} files`);
    for (const [file, version] of lastSeen) {
      if (!files.has(file)) throw new ValidationError('A last seen version is of a file of the session');
      if (!Number.isSafeInteger(version)) throw new ValidationError('A last seen version is a whole number');
    }
    if (!isAgentActivity(activity)) throw new ValidationError('An edit session says what the agent does');
    const own = {
      ...data,
      fileNodeIds: [...fileNodeIds],
      lastSeen: new Map(lastSeen),
      expiresAt: new Date(expiresAt),
      closedAt: closedAt === null ? null : new Date(closedAt),
      createdAt: new Date(createdAt),
    };
    return new AgentEditSession(own, activity);
  }

  /** @returns Identifier of the session. */
  get id(): AgentEditSessionId {
    return this.data.id;
  }

  /** @returns The grant the agent acts under. */
  get grantId(): AgentGrantId {
    return this.data.grantId;
  }

  /** @returns The project the agent works in. */
  get projectId(): ProjectId {
    return this.data.projectId;
  }

  /** @returns The files it works on, the one it is in first. */
  get fileNodeIds(): readonly FileNodeId[] {
    return this.data.fileNodeIds;
  }

  /** @returns The version of each file the agent last saw, by file id. */
  get lastSeen(): ReadonlyMap<string, number> {
    return this.data.lastSeen;
  }

  /** @returns When it ends without another request. */
  get expiresAt(): Date {
    return new Date(this.data.expiresAt);
  }

  /** @returns When it was closed, or null. */
  get closedAt(): Date | null {
    return this.data.closedAt === null ? null : new Date(this.data.closedAt);
  }

  /** @returns When it was opened. */
  get createdAt(): Date {
    return new Date(this.data.createdAt);
  }

  /**
   * Tells whether the agent still works on its files.
   *
   * @param now - The current time.
   * @returns False once closed, and from the moment it expires.
   */
  isOpenAt(now: Date): boolean {
    return this.data.closedAt === null && now.getTime() < this.data.expiresAt.getTime();
  }

  /**
   * Tells whether a file is one the agent works on.
   *
   * @param fileNodeId - Any file of the project.
   * @returns True for a file of the session.
   */
  covers(fileNodeId: FileNodeId): boolean {
    return this.data.fileNodeIds.some((own) => own.equals(fileNodeId));
  }

  /**
   * Reads which version of a file the agent last saw.
   *
   * @param fileNodeId - Any file of the project.
   * @returns The version, or null when it saw none.
   */
  lastSeenOf(fileNodeId: FileNodeId): number | null {
    return this.data.lastSeen.get(fileNodeId.value) ?? null;
  }
}
