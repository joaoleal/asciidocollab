import { randomUUID } from 'node:crypto';
import { isAgentActivity } from '@asciidocollab/primitives';
import {
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
} from '../../audit-actions';
import {
  AgentEditSession,
  EDIT_SESSION_FILES_MAX,
  EDIT_SESSION_REGIONS_MAX,
  OPEN_EDIT_SESSIONS_MAX,
} from '../../entities/agent/agent-edit-session';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { FileNode } from '../../entities/file-node';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import { RegionClaimedError } from '../../errors/agent/region-claimed';
import { ValidationError } from '../../errors/common/validation-error';
import type {
  CollaborativeReadError,
  CollaborativeWriteError,
  EditAnchor,
  RegionClaimRequest,
} from '../../ports/storage/collaborative-document-service';
import { TextPlaces } from '../../text/text-anchor';
import type { Result } from '../../types/result';
import { AgentRefusal } from '../../value-objects/agent/agent-refusal';
import { AgentEditSessionId } from '../../value-objects/ids/agent-edit-session-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { recordAuditSuccess } from '../audit-recording';
import { agentPath, authorizeRead, notFound, projectFile, reportActivity, type AgentReadRequest } from './agent-read-support';
import { agentAuditOrigin } from './agent-review-support';
import {
  agentLabel,
  authorizeClaims,
  mayClaim,
  removeFromEditor,
  sessionPresence,
  textFilesOf,
  type AgentSessionDependencies,
  type SessionFile,
} from './agent-session-support';
import { outlineOf } from './get-file-outline';

/** A region an agent wants to itself. */
export interface RegionToClaim {
  /** The file it is in, one of the session's. */
  readonly fileNodeId: FileNodeId;
  /** Which lines, or which section. */
  readonly place: Extract<EditAnchor, { readonly kind: 'lines' | 'section' }>;
}

/** What an agent says when it starts to work. */
export interface OpenEditSessionInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The text files it works on, the one it is in first. */
  readonly fileNodeIds: readonly FileNodeId[];
  /** The regions it wants to itself. */
  readonly regions: readonly RegionToClaim[];
  /** What it does; arrives unchecked. */
  readonly activity: string;
}

/** A session that was opened. */
export interface OpenedEditSession {
  /** Names it from now on. */
  readonly id: AgentEditSessionId;
  /** When it ends without another request. */
  readonly expiresAt: Date;
  /** The version of each file from which on the agent hears of others' changes. */
  readonly files: readonly { readonly fileNodeId: FileNodeId; readonly version: number }[];
}

/** What an agent does differently from now on. */
export interface UpdateEditSessionInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The session. */
  readonly sessionId: AgentEditSessionId;
  /** The regions it wants in place of those it has, or null to keep them. */
  readonly regions: readonly RegionToClaim[] | null;
  /** What it does now, or null when that stays; arrives unchecked. */
  readonly activity: string | null;
}

/** Which session an agent is done with. */
export interface CloseEditSessionInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The session. */
  readonly sessionId: AgentEditSessionId;
}

/** Why a session was not opened or changed. */
export type EditSessionError = AgentRefusedError | ValidationError | RegionClaimedError | CollaborativeReadError | CollaborativeWriteError;

/** A session's file with the version its regions were found in. */
interface VersionedFile extends SessionFile {
  readonly version: number;
}

/** Finds the regions in the files' text as it is now. */
async function locate(
  dependencies: Pick<AgentSessionDependencies, 'collaboration'>,
  projectId: ProjectId,
  files: readonly SessionFile[],
  regions: readonly RegionToClaim[],
): Promise<Result<{ files: VersionedFile[]; claims: RegionClaimRequest[] }, ValidationError | CollaborativeReadError>> {
  const versioned: VersionedFile[] = [];
  const claims: (RegionClaimRequest | null)[] = regions.map(() => null);
  for (const { file, yjsStateId } of files) {
    const read = await dependencies.collaboration.readVersioned({ projectId, yjsStateId });
    if (!read.success) return read;
    const { version } = read.value;
    const text = read.value.content ?? '';
    const places = new TextPlaces(text, () => outlineOf(file.id.value, text));
    versioned.push({ file, yjsStateId, version });
    for (const [index, { fileNodeId, place }] of regions.entries()) {
      if (!fileNodeId.equals(file.id)) continue;
      const range = places.resolve(place);
      if (range !== null) claims[index] = { yjsStateId, baseVersion: version, from: range.from, to: range.to };
    }
  }
  const found = claims.filter((claim) => claim !== null);
  if (found.length < claims.length) {
    return { success: false, error: new ValidationError(`Region ${claims.indexOf(null)} is in none of the session's files`) };
  }
  return { success: true, value: { files: versioned, claims: found } };
}

/** Finds what is wrong with the regions themselves, before any document is read. */
function regionProblem(regions: readonly RegionToClaim[]): ValidationError | null {
  if (regions.length <= EDIT_SESSION_REGIONS_MAX) return null;
  return new ValidationError(`An edit session claims at most ${EDIT_SESSION_REGIONS_MAX} regions`);
}

/** What showing a session's work takes. */
interface SessionToShow {
  readonly request: AgentReadRequest;
  readonly projectId: ProjectId;
  readonly sessionId: AgentEditSessionId;
  readonly files: readonly SessionFile[];
  readonly activity: AgentEditSession['activity'];
  /** The regions wanted, or null to keep those it has. */
  readonly claims: readonly RegionClaimRequest[] | null;
}

/**
 * Asks once more whether the agent may read the files and claim regions, then claims them and shows the
 * agent there; an agent that may not claim any more gives up those it has.
 * When a region is held by another agent the session is as it was.
 */
async function show(
  dependencies: AgentSessionDependencies,
  grant: AgentGrant,
  { request, projectId, sessionId, files, activity, claims }: SessionToShow,
): Promise<Result<void, AgentRefusedError | RegionClaimedError | CollaborativeWriteError>> {
  const label = await agentLabel(dependencies, grant);
  const allowed = await authorizeRead(dependencies, request, projectId, 'files:read', files.map(({ file }) => agentPath(file)));
  if (!allowed.success) return allowed;
  if (claims !== null && claims.length > 0) {
    const claiming = await authorizeClaims(dependencies, request, projectId, allowed.value);
    if (!claiming.success) return claiming;
  }
  // Claims are renewed only for an agent that could still take them.
  const kept = claims ?? ((await mayClaim(dependencies, allowed.value, projectId)) ? null : []);
  const shown = await dependencies.collaboration.updateAgentPresence({
    projectId,
    sessionId: sessionId.value,
    touch: null,
    upsert: { ...sessionPresence(label, grant, files, activity), claims: kept },
    remove: false,
    deadline: new Date(dependencies.clock.now().getTime() + dependencies.collabDeadlineMs),
  });
  if (!shown.success) return shown;
  const [refused] = shown.value.refused;
  if (refused === undefined) return { success: true, value: undefined };
  const index = (claims ?? []).findIndex(
    ({ yjsStateId, from, to }) => yjsStateId.equals(refused.yjsStateId) && from === refused.from && to === refused.to,
  );
  return { success: false, error: new RegionClaimedError(Math.max(index, 0), refused.heldBy) };
}

/** Records what an agent did with a session. */
async function audit(
  dependencies: AgentSessionDependencies,
  request: AgentReadRequest,
  grant: AgentGrant,
  entry: { readonly action: string; readonly projectId: ProjectId; readonly sessionId: AgentEditSessionId; readonly metadata: Record<string, unknown> },
): Promise<void> {
  const { agentName } = await agentLabel(dependencies, grant);
  await recordAuditSuccess(
    dependencies.auditLog,
    {
      actorId: grant.userId,
      projectId: entry.projectId,
      action: entry.action,
      resourceType: 'AgentEditSession',
      resourceId: entry.sessionId.value,
      metadata: { ...agentAuditOrigin(grant, agentName), ...entry.metadata },
      context: request.context,
    },
    dependencies.logger,
  );
}

/**
 * Opens an edit session: people see the agent in the files it names, other agents stay out of the regions
 * it claims, and from then on the agent hears of others' changes to those files with every answer.
 */
export class OpenEditSession {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Opens it, with every region claimed or none. Only an agent that may edit or suggest claims any.
   *
   * @param request - The grant and request origin.
   * @param input - The files, the regions and what the agent does.
   * @returns The session; a refusal, also when the agent has too many open; what is wrong with the
   *   request; the region another agent holds; or that the live side did not answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: OpenEditSessionInput): Promise<Result<OpenedEditSession, EditSessionError>> {
    const { sessions, clock, collabDeadlineMs } = this.dependencies;
    const { projectId, regions, activity } = input;
    const files = await this.filesOf(input);
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', files.flatMap((file) => (file === null ? [] : [agentPath(file)])));
    if (!allowed.success) return allowed;
    const problem = this.problemOf(input);
    if (problem !== null) return { success: false, error: problem };
    if (regions.length > 0) {
      const claiming = await authorizeClaims(this.dependencies, request, projectId, allowed.value);
      if (!claiming.success) return claiming;
    }
    const present = files.filter((file) => file !== null);
    if (present.length < files.length) return notFound();
    const { grant } = allowed.value;
    const texts = await textFilesOf(this.dependencies, present);
    if (texts.length < present.length) return { success: false, error: new ValidationError('An edit session is about text files') };
    const located = await locate(this.dependencies, projectId, texts, regions);
    if (!located.success) return located;
    const { files: versioned, claims } = located.value;

    const session = AgentEditSession.open(
      {
        id: AgentEditSessionId.create(randomUUID()),
        grantId: grant.id,
        projectId,
        fileNodeIds: input.fileNodeIds,
        lastSeen: new Map(versioned.map(({ file, version }) => [file.id.value, version])),
        activity,
      },
      clock.now(),
    );
    const still = await authorizeRead(this.dependencies, request, projectId, 'files:read', present.map((file) => agentPath(file)));
    if (!still.success) return still;
    if (!(await sessions.create(session, OPEN_EDIT_SESSIONS_MAX))) {
      const detail = `An agent has at most ${OPEN_EDIT_SESSIONS_MAX} edit sessions open; close one first.`;
      return { success: false, error: new AgentRefusedError(AgentRefusal.create('limit', detail)) };
    }
    const settled = await this.settle(request, grant, session, versioned, claims);
    if (!settled.success) {
      await sessions.close(grant.id, session.id, clock.now());
      // Also after a lost answer, when people may see the agent already.
      if (!(settled.error instanceof RegionClaimedError)) await removeFromEditor(this.dependencies, session, collabDeadlineMs);
      return settled;
    }
    await audit(this.dependencies, request, grant, {
      action: AUDIT_AGENT_EDIT_SESSION_OPENED,
      projectId,
      sessionId: session.id,
      metadata: { paths: present.map((file) => agentPath(file)), regions: regions.length, activity },
    });
    await reportActivity(this.dependencies, grant, projectId, present[0]);
    return {
      success: true,
      value: { id: session.id, expiresAt: session.expiresAt, files: versioned.map(({ file, version }) => ({ fileNodeId: file.id, version })) },
    };
  }

  /** Finds the files, null for a missing one; none beyond what a session can hold is looked for. */
  private async filesOf({ projectId, fileNodeIds }: OpenEditSessionInput): Promise<(FileNode | null)[]> {
    if (fileNodeIds.length > EDIT_SESSION_FILES_MAX) return [];
    return Promise.all(fileNodeIds.map((id) => projectFile(this.dependencies, projectId, id)));
  }

  /** Finds what is wrong with the request itself. */
  private problemOf({ fileNodeIds, regions, activity }: OpenEditSessionInput): ValidationError | null {
    if (fileNodeIds.length === 0) return new ValidationError('An edit session names at least one file');
    if (fileNodeIds.length > EDIT_SESSION_FILES_MAX) return new ValidationError(`An edit session names at most ${EDIT_SESSION_FILES_MAX} files`);
    if (new Set(fileNodeIds.map(({ value }) => value)).size < fileNodeIds.length) return new ValidationError('An edit session names each file once');
    if (!isAgentActivity(activity)) return new ValidationError('An edit session says what the agent does');
    return regionProblem(regions);
  }

  /** Shows the session, and checks that neither it nor the access ended while people began to see it. */
  private async settle(
    request: AgentReadRequest,
    grant: AgentGrant,
    session: AgentEditSession,
    files: readonly SessionFile[],
    claims: readonly RegionClaimRequest[],
  ): Promise<Result<void, AgentRefusedError | RegionClaimedError | CollaborativeWriteError>> {
    const { sessions, clock } = this.dependencies;
    const { id: sessionId, projectId, activity } = session;
    const shown = await show(this.dependencies, grant, { request, projectId, sessionId, files, activity, claims });
    if (!shown.success) return shown;
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', files.map(({ file }) => agentPath(file)));
    if (!allowed.success) return allowed;
    return (await sessions.findOpen(grant.id, sessionId, clock.now())) === null ? notFound() : { success: true, value: undefined };
  }
}

/** Changes the regions an agent claims in its session, or what it says it does. */
export class UpdateEditSession {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Makes the change; new regions are all claimed or none, and then nothing else changes either.
   *
   * @param request - The grant and request origin.
   * @param input - The session and what is different.
   * @returns The session as it is then; a refusal; what is wrong with the request; the region another
   *   agent holds; or that the live side did not answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: UpdateEditSessionInput): Promise<Result<AgentEditSession, EditSessionError>> {
    const { sessions, clock, collabDeadlineMs } = this.dependencies;
    const { projectId, sessionId, regions } = input;
    const session = await sessions.findOpen(request.principal.grantId, sessionId, clock.now());
    const own = session !== null && session.projectId.equals(projectId) ? session : null;
    const files = await this.filesOf(own);
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', files.map((file) => agentPath(file)));
    if (!allowed.success) return allowed;
    if (own === null) return notFound();
    const activity = input.activity ?? own.activity;
    if (!isAgentActivity(activity)) return { success: false, error: new ValidationError('An edit session says what the agent does') };
    const problem = regions === null && input.activity === null ? new ValidationError('The request changes nothing') : regionProblem(regions ?? []);
    if (problem !== null) return { success: false, error: problem };
    if (regions !== null && regions.length > 0) {
      const claiming = await authorizeClaims(this.dependencies, request, projectId, allowed.value);
      if (!claiming.success) return claiming;
    }

    const { grant } = allowed.value;
    const texts = await textFilesOf(this.dependencies, files);
    const located = regions === null ? null : await locate(this.dependencies, projectId, texts, regions);
    if (located !== null && !located.success) return located;
    const claims = located === null ? null : located.value.claims;
    const shown = await show(this.dependencies, grant, { request, projectId, sessionId, files: texts, activity, claims });
    if (!shown.success) return shown;
    const changed = await sessions.changeActivity(grant.id, sessionId, activity, clock.now());
    if (changed === null) {
      // It ended while it changed: the change must not bring it back.
      await removeFromEditor(this.dependencies, own, collabDeadlineMs);
      return notFound();
    }
    await audit(this.dependencies, request, grant, {
      action: AUDIT_AGENT_EDIT_SESSION_CHANGED,
      projectId,
      sessionId,
      metadata: { activity, ...(regions === null ? {} : { regions: regions.length }) },
    });
    await reportActivity(this.dependencies, grant, projectId, files[0] ?? null);
    return { success: true, value: changed };
  }

  /** Finds the files of a session that are still there. */
  private async filesOf(session: AgentEditSession | null): Promise<FileNode[]> {
    if (session === null) return [];
    const files = await Promise.all(session.fileNodeIds.map((id) => projectFile(this.dependencies, session.projectId, id)));
    return files.filter((file) => file !== null);
  }
}

/** Ends an edit session at its agent's request. */
export class CloseEditSession {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Takes the agent out of the editor, frees its regions and closes the session.
   *
   * @param request - The grant and request origin.
   * @param input - Which session.
   * @returns Success; a refusal; or that the live side did not answer, in which case it is still open.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, { projectId, sessionId }: CloseEditSessionInput): Promise<Result<void, AgentRefusedError | CollaborativeWriteError>> {
    const { sessions, clock, collabDeadlineMs } = this.dependencies;
    const session = await sessions.findOpen(request.principal.grantId, sessionId, clock.now());
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', []);
    if (!allowed.success) return allowed;
    if (session === null || !session.projectId.equals(projectId)) return notFound();
    const { grant } = allowed.value;
    const removed = await removeFromEditor(this.dependencies, session, collabDeadlineMs);
    if (!removed.success) return removed;
    if ((await sessions.close(grant.id, sessionId, clock.now())) === null) return notFound();
    await audit(this.dependencies, request, grant, { action: AUDIT_AGENT_EDIT_SESSION_CLOSED, projectId, sessionId, metadata: {} });
    await reportActivity(this.dependencies, grant, projectId, null);
    return { success: true, value: undefined };
  }
}
