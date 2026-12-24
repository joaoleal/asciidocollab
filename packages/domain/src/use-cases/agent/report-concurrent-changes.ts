import type { AgentEditSession } from '../../entities/agent/agent-edit-session';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import type { DocumentChange, LineSpan, RevisionAuthor, SessionDocumentChanges, SessionToReport } from '../../ports/storage/collaborative-document-service';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentNameOf } from './agent-edit-support';
import { agentPath, authorizeRead, projectFile, type AgentReadRequest, type AllowedRead } from './agent-read-support';
import { agentLabel, mayClaim, removeFromEditor, sessionPresence, textFilesOf, type AgentSessionDependencies, type SessionFile } from './agent-session-support';

/** How long the live side gets to tell what others changed before the answer goes out without it. */
const REPORT_DEADLINE_MS = 2000;

/** Most changes one answer lists. */
export const REPORTED_CHANGES_MAX = 100;

/** A person or an agent as an agent sees them: by the name shown to everyone, never by an id. */
export interface NamedAuthor {
  /** The display name. */
  readonly displayName: string;
  /** Which of the two. */
  readonly kind: 'person' | 'agent';
}

/** A change someone else made to a file an agent works on. */
export interface ConcurrentChange {
  /** The project the file is in. */
  readonly projectId: ProjectId;
  /** The file, by the id the agent named. */
  readonly fileNodeId: FileNodeId;
  /** Its path now, or null when the agent can no longer reach it. */
  readonly path: string | null;
  /** The agent can no longer reach the file: it was deleted, or left the agent's paths. */
  readonly gone: boolean;
  /** Who made it, or null when the file changed too long ago to tell. */
  readonly by: NamedAuthor | null;
  /** When, or null likewise. */
  readonly at: Date | null;
  /** The lines as they are now, or null when the whole file is to be read again. */
  readonly lines: LineSpan | null;
  /** Whether it reaches into a region the agent claimed. */
  readonly overlapsClaim: boolean;
}

/** What others did to the files an agent works on since it last saw them. */
export interface ConcurrentChanges {
  /** How many of the files changed or are gone. */
  readonly files: number;
  /** In how many of them a change reaches into a region the agent claimed. */
  readonly overlapping: number;
  /** The changes, at most {@link REPORTED_CHANGES_MAX}. */
  readonly changes: readonly ConcurrentChange[];
}

/** A session the agent may still work in, with the files it may still read. */
interface ReadableSession {
  readonly session: AgentEditSession;
  readonly files: readonly SessionFile[];
  readonly gone: readonly FileNodeId[];
}

/** A change before its author has a name. */
type UnnamedChange = Omit<ConcurrentChange, 'by'> & { readonly by: RevisionAuthor | null };

/** Identifies a change, so that one two sessions hear of is listed once. */
function keyOf({ fileNodeId, by, at, lines }: UnnamedChange): string {
  return [fileNodeId.value, by?.userId.value, by?.grantId?.value, at?.getTime(), lines?.from, lines?.to].join(' ');
}

/** Adds a change, or notes on the one known already that it reaches into a claimed region. */
function remember(found: Map<string, UnnamedChange>, change: UnnamedChange): void {
  const key = keyOf(change);
  const known = found.get(key);
  found.set(key, known === undefined ? change : { ...known, overlapsClaim: known.overlapsClaim || change.overlapsClaim });
}

/**
 * Tells an agent, with the answer to any of its requests, what others changed in the files of its open
 * edit sessions, and keeps those sessions going. It never tells of anything the agent may not read at
 * that moment, and never fails the request it accompanies.
 */
export class ReportConcurrentChanges {
  /**
   * @param dependencies - The stores and services edit sessions touch.
   */
  constructor(private readonly dependencies: AgentSessionDependencies) {}

  /**
   * Renews the agent's sessions and gathers the changes, in one call to the live side.
   *
   * @param request - The grant and request origin.
   * @returns The changes, or null when the agent has no open session it may work in or the live side did
   *   not answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest): Promise<ConcurrentChanges | null> {
    const { sessions, clock, collaboration, logger } = this.dependencies;
    const open = await sessions.renewOpen(request.principal.grantId, clock.now());
    if (open.length === 0) return null;
    const granted = await this.grantsOf(request, open);
    const kept = await this.closeUnlessGranted(open, granted);
    const readable = await Promise.all(kept.map(({ session, grant }) => this.readableFiles(session, grant)));

    const working = readable.filter(({ files }) => files.length > 0);
    const [grant] = [...granted.values()].map((allowed) => allowed.grant);
    let answers: readonly SessionDocumentChanges[] | null = [];
    if (working.length > 0 && grant !== undefined) {
      const label = await agentLabel(this.dependencies, grant);
      const claiming = await this.projectsToClaimIn(working, granted);
      const toReport = working.map(({ session, files }): SessionToReport => ({
        projectId: session.projectId,
        sessionId: session.id.value,
        presence: sessionPresence(label, grant, files, session.activity),
        mayClaim: claiming.has(session.projectId.value),
        seen: files.flatMap(({ file, yjsStateId }) => {
          const version = session.lastSeenOf(file.id);
          return version === null ? [] : [{ yjsStateId, version }];
        }),
      }));
      const answer = await collaboration.reportSessions(toReport, new Date(clock.now().getTime() + REPORT_DEADLINE_MS));
      if (!answer.success) logger?.warn('could not tell an agent what others changed', { error: answer.error.name });
      answers = answer.success ? answer.value : null;
    }

    // Access and sessions may have ended meanwhile, and the live side has just shown the agent again, also
    // when its answer was lost.
    const still = await this.stillOpen(readable, await this.grantsOf(request, readable.map(({ session }) => session)));
    return still.length === 0 || answers === null ? null : this.describe(still, answers);
  }

  /** Asks for each project of the sessions whether the agent may read there. */
  private async grantsOf(request: AgentReadRequest, sessions: readonly AgentEditSession[]): Promise<Map<string, AllowedRead>> {
    const granted = new Map<string, AllowedRead>();
    const projects = new Map(sessions.map(({ projectId }) => [projectId.value, projectId]));
    for (const projectId of projects.values()) {
      const allowed = await authorizeRead(this.dependencies, request, projectId, 'files:read', []);
      if (allowed.success) granted.set(projectId.value, allowed.value);
    }
    return granted;
  }

  /** Finds the projects where the agent may still claim regions; elsewhere it gives up those it has. */
  private async projectsToClaimIn(sessions: readonly ReadableSession[], granted: ReadonlyMap<string, AllowedRead>): Promise<Set<string>> {
    const projects = new Map(sessions.map(({ session: { projectId } }) => [projectId.value, projectId]));
    const claiming = new Set<string>();
    for (const projectId of projects.values()) {
      const allowed = granted.get(projectId.value);
      if (allowed !== undefined && (await mayClaim(this.dependencies, allowed, projectId))) claiming.add(projectId.value);
    }
    return claiming;
  }

  /** Ends the sessions in projects the agent may no longer read. */
  private async closeUnlessGranted(
    sessions: readonly AgentEditSession[],
    granted: ReadonlyMap<string, AllowedRead>,
  ): Promise<{ session: AgentEditSession; grant: AgentGrant }[]> {
    const kept: { session: AgentEditSession; grant: AgentGrant }[] = [];
    for (const session of sessions) {
      const grant = granted.get(session.projectId.value)?.grant;
      if (grant === undefined) await this.end(session);
      else kept.push({ session, grant });
    }
    return kept;
  }

  /** Splits a session's files into those the agent may read now and those it can no longer reach. */
  private async readableFiles(session: AgentEditSession, grant: AgentGrant): Promise<ReadableSession> {
    const nodes = await Promise.all(session.fileNodeIds.map((id) => projectFile(this.dependencies, session.projectId, id)));
    const reachable = nodes.filter((node) => node !== null && pathAllowedByPatterns(grant.pathPatterns, agentPath(node))).filter((node) => node !== null);
    const files = await textFilesOf(this.dependencies, reachable);
    const gone = session.fileNodeIds.filter((id) => !files.some(({ file }) => file.id.equals(id)));
    // Nothing is left to work on: the agent hears so once.
    if (files.length === 0) await this.end(session);
    return { session, files, gone };
  }

  /** Leaves out what the agent may no longer hear of, and takes it out of the editor there. */
  private async stillOpen(readable: readonly ReadableSession[], granted: ReadonlyMap<string, AllowedRead>): Promise<ReadableSession[]> {
    const { sessions, clock } = this.dependencies;
    const still: ReadableSession[] = [];
    for (const entry of readable) {
      const { session, files, gone } = entry;
      const grant = granted.get(session.projectId.value)?.grant;
      const ended = files.length > 0 && (await sessions.findOpen(session.grantId, session.id, clock.now())) === null;
      if (grant === undefined || ended) {
        await this.end(session);
        continue;
      }
      const allowed = files.filter(({ file }) => pathAllowedByPatterns(grant.pathPatterns, agentPath(file)));
      const lost = files.filter((file) => !allowed.includes(file)).map(({ file }) => file.id);
      still.push({ session, files: allowed, gone: [...gone, ...lost] });
    }
    return still;
  }

  /** Closes a session and takes its agent out of the editor. */
  private async end(session: AgentEditSession): Promise<void> {
    const { sessions, clock, logger } = this.dependencies;
    await sessions.close(session.grantId, session.id, clock.now());
    const removed = await removeFromEditor(this.dependencies, session, REPORT_DEADLINE_MS);
    if (!removed.success) logger?.warn('could not take an agent out of the editor', { error: removed.error.name });
  }

  /** Joins the live side's answers with paths and names, listing each change once. */
  private async describe(sessions: readonly ReadableSession[], answers: readonly SessionDocumentChanges[]): Promise<ConcurrentChanges> {
    const found = new Map<string, UnnamedChange>();
    for (const { session, files, gone } of sessions) {
      const { projectId } = session;
      for (const fileNodeId of gone) {
        remember(found, { projectId, fileNodeId, path: null, gone: true, by: null, at: null, lines: null, overlapsClaim: false });
      }
      for (const { file, yjsStateId } of files) {
        const answer = answers.find((candidate) => candidate.sessionId === session.id.value && candidate.yjsStateId.equals(yjsStateId));
        if (answer === undefined) continue;
        const place = { projectId, fileNodeId: file.id, path: agentPath(file), gone: false };
        const { changes } = answer;
        if (changes.kind === 'too_old') remember(found, { ...place, by: null, at: null, lines: null, overlapsClaim: changes.overlapsClaim });
        else for (const change of changes.changes) remember(found, { ...place, ...withoutText(change) });
      }
    }
    const all = [...found.values()];
    const countFiles = (changes: readonly UnnamedChange[]): number => new Set(changes.map(({ fileNodeId }) => fileNodeId.value)).size;
    const nameOf = authorNames(this.dependencies);
    const changes: ConcurrentChange[] = [];
    for (const change of all.slice(0, REPORTED_CHANGES_MAX)) changes.push({ ...change, by: change.by === null ? null : await nameOf(change.by) });
    return { files: countFiles(all), overlapping: countFiles(all.filter(({ overlapsClaim }) => overlapsClaim)), changes };
  }
}

/** Keeps of a change what a notice tells. */
function withoutText({ by, at, lines, overlapsClaim }: DocumentChange): Pick<UnnamedChange, 'by' | 'at' | 'lines' | 'overlapsClaim'> {
  return { by, at, lines, overlapsClaim };
}

/**
 * Names the authors of changes, looking each up once.
 *
 * @param dependencies - The people, the grants and the registered agents.
 * @returns Finds an author's display name.
 */
export function authorNames(
  dependencies: Pick<AgentSessionDependencies, 'users' | 'grants' | 'clients'>,
): (author: RevisionAuthor) => Promise<NamedAuthor> {
  const known = new Map<string, NamedAuthor>();
  const find = async ({ kind, userId, grantId }: RevisionAuthor): Promise<NamedAuthor> => {
    if (kind === 'user') {
      const user = await dependencies.users.findById(userId);
      return { displayName: user?.displayName ?? 'A former member', kind: 'person' };
    }
    const grant = grantId === null ? null : await dependencies.grants.findById(grantId);
    return { displayName: grant === null ? 'An agent' : await agentNameOf(dependencies.clients, grant), kind: 'agent' };
  };
  return async (author) => {
    const key = `${author.kind} ${author.grantId?.value ?? author.userId.value}`;
    const named = known.get(key) ?? (await find(author));
    known.set(key, named);
    return named;
  };
}
