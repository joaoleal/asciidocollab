import {
  AgentGrantId,
  CollaborativeDocumentUnavailableError,
  EDIT_SESSION_FILES_MAX,
  EDIT_SESSION_REGIONS_MAX,
  FileNodeId,
  OPEN_EDIT_SESSIONS_MAX,
  ProjectId,
  YjsStateId,
} from '@asciidocollab/domain';
import type {
  AgentPresenceRequest,
  AgentSessionPresence,
  ChangesSince,
  DocumentChange,
  LiveDocumentKey,
  LineSpan,
  ReadChangesSinceUseCase,
  ReadFilePresenceUseCase,
  RecordAgentFileActivityUseCase,
  RegionClaimRequest,
  ReportAgentSessionsUseCase,
  RevisionAuthor,
  SessionToReport,
  UpdateAgentPresenceUseCase,
} from '@asciidocollab/domain';
import { isAgentActivity } from '@asciidocollab/primitives';
import { INVALID, isCount, isRecord, parseDocument, parseJson, parseList, UUID_REGEX, type EndpointAnswer } from './endpoint-body.js';

/** Path of the internal endpoint the API calls to report an agent's request, or what its edit session shows and claims. */
export const AGENT_PRESENCE_PATH = '/internal/collab/agent-presence';

/** Path of the internal endpoint the API calls to learn what was changed in a document since a version. */
export const CHANGES_SINCE_PATH = '/internal/collab/changes-since';

/** Path of the internal endpoint the API calls after an agent's request, for all its edit sessions at once. */
export const SESSION_CHANGES_PATH = '/internal/collab/session-changes';

/** Path of the internal endpoint the API calls to learn who is in a file. */
export const PRESENCE_READ_PATH = '/internal/collab/presence-read';

/** The live use cases the presence endpoints translate to. */
export interface PresenceUseCases {
  /** Records an agent's use of a file. */
  recordAgentFileActivity: Pick<RecordAgentFileActivityUseCase, 'execute'>;
  /** Shows, renews or removes an edit session with its claims. */
  updatePresence: Pick<UpdateAgentPresenceUseCase, 'execute'>;
  /** Reads what was changed in a document. */
  readChanges: Pick<ReadChangesSinceUseCase, 'execute'>;
  /** Renews an agent's sessions and reads what others changed in them. */
  reportSessions: Pick<ReportAgentSessionsUseCase, 'execute'>;
  /** Reads who is in a file. */
  readFilePresence: Pick<ReadFilePresenceUseCase, 'execute'>;
}

const UNAVAILABLE: EndpointAnswer = { status: 503, body: { error: 'unavailable' } };
const DEADLINE_EXCEEDED: EndpointAnswer = { status: 200, body: { deadlineExceeded: true } };

function isId(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/** Reads a list that may not be longer than a limit. */
function parseShortList<T>(value: unknown, most: number, parse: (entry: unknown) => T | null): T[] | null {
  return Array.isArray(value) && value.length <= most ? parseList(value, parse) : null;
}

function parseTouch(value: unknown): AgentPresenceRequest['touch'] {
  if (!isRecord(value) || !isId(value.grantId)) return null;
  const { grantId, fileNodeId } = value;
  if (fileNodeId === undefined) return { grantId: AgentGrantId.create(grantId), fileNodeId: null };
  return isId(fileNodeId) ? { grantId: AgentGrantId.create(grantId), fileNodeId: FileNodeId.create(fileNodeId) } : null;
}

function parseFile(value: unknown): AgentSessionPresence['files'][number] | null {
  if (!isRecord(value) || !isId(value.yjsStateId) || !isId(value.fileNodeId)) return null;
  return { yjsStateId: YjsStateId.create(value.yjsStateId), fileNodeId: FileNodeId.create(value.fileNodeId) };
}

function parsePresence(value: unknown): AgentSessionPresence | null {
  if (!isRecord(value) || !isId(value.grantId) || !isAgentActivity(value.activity)) return null;
  const files = parseShortList(value.files, EDIT_SESSION_FILES_MAX, parseFile);
  const { agentName, onBehalfOf } = value;
  if (files === null || typeof agentName !== 'string' || typeof onBehalfOf !== 'string') return null;
  return { grantId: AgentGrantId.create(value.grantId), files, agentName, onBehalfOf, activity: value.activity };
}

function parseClaim(value: unknown): RegionClaimRequest | null {
  if (!isRecord(value) || !isId(value.yjsStateId)) return null;
  const { baseVersion, from, to } = value;
  if (!isCount(baseVersion) || !isCount(from) || !isCount(to) || from > to) return null;
  return { yjsStateId: YjsStateId.create(value.yjsStateId), baseVersion, from, to };
}

function parseUpsert(value: unknown): AgentPresenceRequest['upsert'] {
  const presence = parsePresence(value);
  if (presence === null || !isRecord(value)) return null;
  if (value.claims === undefined) return { ...presence, claims: null };
  const claims = parseShortList(value.claims, EDIT_SESSION_REGIONS_MAX, parseClaim);
  return claims === null ? null : { ...presence, claims };
}

function parsePresenceBody(raw: string): AgentPresenceRequest | null {
  const json = parseJson(raw);
  if (json === null || !isId(json.projectId) || !isCount(json.deadline)) return null;
  const { sessionId } = json;
  const touch = parseTouch(json.touch);
  const upsert = parseUpsert(json.upsert);
  if ((json.touch !== undefined && touch === null) || (json.upsert !== undefined && upsert === null)) return null;
  const remove = json.remove === true;
  if (upsert === null && !remove ? touch === null : !isId(sessionId)) return null;
  if (upsert !== null && remove) return null;
  return {
    projectId: ProjectId.create(json.projectId),
    sessionId: isId(sessionId) ? sessionId : null,
    touch,
    upsert,
    remove,
    deadline: new Date(json.deadline),
  };
}

async function answerAgentPresence(raw: string, { updatePresence, recordAgentFileActivity }: PresenceUseCases): Promise<EndpointAnswer> {
  const request = parsePresenceBody(raw);
  if (request === null) return INVALID;
  const result = await updatePresence.execute(request);
  if (!result.success) return result.error instanceof CollaborativeDocumentUnavailableError ? UNAVAILABLE : DEADLINE_EXCEEDED;
  if (request.touch !== null) await recordAgentFileActivity.execute({ projectId: request.projectId, ...request.touch });
  const refused = result.value.refused.map((claim) => ({ ...claim, yjsStateId: claim.yjsStateId.value }));
  return { status: 200, body: { ok: true, refused } };
}

function linesToWire({ from, to }: LineSpan): [number, number] {
  return [from, to];
}

function authorToWire({ kind, userId, grantId }: RevisionAuthor): Record<string, unknown> {
  return { kind, userId: userId.value, ...(grantId === null ? {} : { grantId: grantId.value }) };
}

/** Names each field, so that nothing else of a change can reach the wire, such as the text it removed. */
function changeToWire({ by, at, lines, text, overlapsClaim }: DocumentChange): Record<string, unknown> {
  return { by: authorToWire(by), at, lines: linesToWire(lines), text, overlapsClaim };
}

function changesToWire(changes: ChangesSince): Record<string, unknown> {
  if (changes.kind === 'too_old') return { tooOld: true, version: changes.version, overlapsClaim: changes.overlapsClaim };
  return { version: changes.version, changes: changes.changes.map((change) => changeToWire(change)) };
}

function parseChangesBody(raw: string): { document: LiveDocumentKey; since: number; excludeGrantId: AgentGrantId | null } | null {
  const json = parseJson(raw);
  const document = json === null ? null : parseDocument(json);
  if (json === null || document === null || !isCount(json.since)) return null;
  const { since, excludeGrantId } = json;
  if (excludeGrantId === undefined) return { document, since, excludeGrantId: null };
  return isId(excludeGrantId) ? { document, since, excludeGrantId: AgentGrantId.create(excludeGrantId) } : null;
}

async function answerChangesSince(raw: string, { readChanges }: PresenceUseCases): Promise<EndpointAnswer> {
  const request = parseChangesBody(raw);
  if (request === null) return INVALID;
  const { document, since, excludeGrantId } = request;
  const result = await readChanges.execute(document, since, { excludeGrantId, sessionId: null, withText: true });
  return result.success ? { status: 200, body: changesToWire(result.value) } : UNAVAILABLE;
}

function parseSeen(value: unknown): SessionToReport['seen'][number] | null {
  if (!isRecord(value) || !isId(value.yjsStateId) || !isCount(value.version)) return null;
  return { yjsStateId: YjsStateId.create(value.yjsStateId), version: value.version };
}

function parseSession(value: unknown): SessionToReport | null {
  if (!isRecord(value) || !isId(value.projectId) || !isId(value.sessionId)) return null;
  const presence = parsePresence(value.presence);
  const seen = parseShortList(value.seen, EDIT_SESSION_FILES_MAX, parseSeen);
  if (presence === null || seen === null || typeof value.mayClaim !== 'boolean') return null;
  return { projectId: ProjectId.create(value.projectId), sessionId: value.sessionId, presence, mayClaim: value.mayClaim, seen };
}

async function answerSessionChanges(raw: string, { reportSessions }: PresenceUseCases): Promise<EndpointAnswer> {
  const json = parseJson(raw);
  const sessions = json === null ? null : parseShortList(json.sessions, OPEN_EDIT_SESSIONS_MAX, parseSession);
  if (json === null || sessions === null || !isCount(json.deadline)) return INVALID;
  const result = await reportSessions.execute(sessions, new Date(json.deadline));
  if (!result.success) return result.error instanceof CollaborativeDocumentUnavailableError ? UNAVAILABLE : DEADLINE_EXCEEDED;
  const documents = result.value.map(({ sessionId, yjsStateId, changes }) => ({ sessionId, yjsStateId: yjsStateId.value, ...changesToWire(changes) }));
  return { status: 200, body: { documents } };
}

async function answerPresenceRead(raw: string, { readFilePresence }: PresenceUseCases): Promise<EndpointAnswer> {
  const json = parseJson(raw);
  if (json === null || !isId(json.projectId) || !isId(json.fileNodeId)) return INVALID;
  const { agents, people } = await readFilePresence.execute(ProjectId.create(json.projectId), FileNodeId.create(json.fileNodeId));
  return {
    status: 200,
    body: {
      agents: agents.map(({ claims, ...agent }) => ({ ...agent, claims: claims.map(({ lines, until }) => ({ lines: linesToWire(lines), until })) })),
      people: people.map(({ userId, line }) => ({ userId: userId.value, line })),
    },
  };
}

/** The presence endpoints by path; each only translates between the wire and the live use cases. */
export const PRESENCE_ENDPOINTS: ReadonlyMap<string, (raw: string, useCases: PresenceUseCases) => Promise<EndpointAnswer>> = new Map([
  [AGENT_PRESENCE_PATH, answerAgentPresence],
  [CHANGES_SINCE_PATH, answerChangesSince],
  [SESSION_CHANGES_PATH, answerSessionChanges],
  [PRESENCE_READ_PATH, answerPresenceRead],
]);
