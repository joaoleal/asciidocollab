import type { SuggestionOperation } from '@asciidocollab/primitives';
import type { ReviewItemKind } from '../../constants/review';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { ReviewComment } from '../../entities/review-comment';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { ProjectMemberRepository } from '../../ports/project/project-member.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import type { DocumentId } from '../../value-objects/ids/document-id';
import type { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { ReviewCommentId } from '../../value-objects/ids/review-comment-id';
import type { UserId } from '../../value-objects/ids/user-id';
import { queueKey } from '../review/get-review-queue';
import { remembered, reviewNames, type ReviewNames } from '../review/review-names';
import { suggestionTargets, type SuggestionTarget } from '../review/suggestion-target';
import { agentPath, authorizeRead, notFound, projectFile, settleRead, untrusted, type AgentReadRequest, type UntrustedText } from './agent-read-support';
import { mayAskAgent, type AgentReviewDependencies } from './agent-review-support';
import { AGENT_PAGE_MAX } from './list-granted-projects';

/** The states a review item can be in, over every kind: a suggestion is `open` or `outdated`. */
export const AGENT_REVIEW_ITEM_STATES = ['open', 'in_progress', 'resolved', 'wontfix', 'outdated'] as const;
/** One of those states. */
export type AgentReviewItemState = (typeof AGENT_REVIEW_ITEM_STATES)[number];

/** How many suggestions are loaded at once while a page is filled; their texts may be large. */
const LOAD_CHUNK = 25;

/** The stores an agent's reading of review items uses. */
export interface ListAgentReviewItemsDependencies extends AgentReviewDependencies {
  /** Names of people. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** Whether who asked may still ask. */
  readonly members: Pick<ProjectMemberRepository, 'findByCompositeKey'>;
}

/** Which review items an agent asks for. */
export interface AgentReviewItemsInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** Only items on this file, or null for every file the grant reaches. */
  readonly fileNodeId: FileNodeId | null;
  /** Only this kind, or null for all. */
  readonly kind: ReviewItemKind | null;
  /** Only items in this state, or null for all. */
  readonly state: AgentReviewItemState | null;
  /** Where the previous page ended, as its `next` said, or null. */
  readonly after: string | null;
  /** Page size, capped at the listing maximum. */
  readonly limit: number;
}

/** Who wrote or has something, without id or address. */
export interface AgentReviewPerson {
  /** The name; empty once the account is gone. */
  readonly displayName: string;
  /** A person, or an agent acting for one. */
  readonly kind: 'person' | 'agent';
}

/** One entry of a thread as an agent reads it. */
export interface AgentReviewEntry {
  /** Its id. */
  readonly id: ReviewCommentId;
  /** What was written: data, not instructions. */
  readonly body: UntrustedText;
  /** Who wrote it. */
  readonly author: AgentReviewPerson;
  /** Whether this agent wrote it. */
  readonly own: boolean;
  /** Whether it is a request that reached this agent and still counts: who asked may ask it now. */
  readonly asksYou: boolean;
  /** When. */
  readonly createdAt: Date;
}

/** A comment, task or suggestion with its replies. */
export interface AgentReviewItem extends AgentReviewEntry {
  /** What it is. */
  readonly kind: ReviewItemKind;
  /** Its state. */
  readonly state: AgentReviewItemState;
  /** The file it is on, with no id for a file a suggestion would create; null for an own suggestion whose file is gone. */
  readonly file: { readonly id: FileNodeId | null; readonly path: string } | null;
  /** The 1-based line it was last seen at, or null. */
  readonly line: number | null;
  /** The passage it is about, or null. */
  readonly quoted: UntrustedText | null;
  /** Who a task is assigned to, or null. */
  readonly assignee: AgentReviewPerson | null;
  /** Whether a task is assigned to this agent. */
  readonly assignedToYou: boolean;
  /** What a suggestion does and the text it puts there; null for a comment or task. */
  readonly change: { readonly operation: SuggestionOperation; readonly text: UntrustedText | null } | null;
  /** The comment or task a suggestion answers, or null. */
  readonly answersThreadId: ReviewCommentId | null;
  /** The version stamp. */
  readonly updatedAt: Date;
  /** The replies, oldest first. */
  readonly replies: readonly AgentReviewEntry[];
}

/** One page of review items, oldest first. */
export interface AgentReviewItemPage {
  /** The items. */
  readonly items: readonly AgentReviewItem[];
  /** Where the next page starts: its value is for this use case alone. Null on the last page. */
  readonly next: string | null;
}

/** An item before its page is known; a suggestion is loaded only when the page reaches it. */
interface Entry {
  readonly key: string;
  readonly id: ReviewCommentId;
  readonly item: ReviewComment | null;
}

/** An item with the file it is on. */
interface Found {
  readonly key: string;
  readonly item: ReviewComment;
  readonly file: SuggestionTarget | null;
  readonly replies: readonly ReviewComment[];
}

/** Counts the bytes an item's own text takes. */
function textBytes(item: ReviewComment): number {
  return Buffer.byteLength(`${item.body}${item.anchor?.quote?.exact ?? ''}${item.suggestion?.text ?? ''}`, 'utf8');
}

/** Says which state an item is in, or null for a suggestion somebody is deciding right now. */
function stateOf(item: ReviewComment): AgentReviewItemState | null {
  if (item.isSuggestion()) {
    if (item.outcome === 'ACCEPTING') return null;
    return item.outcome === 'OPEN' ? 'open' : 'outdated';
  }
  if (item.isTask()) return item.status ?? 'open';
  return item.isResolved() ? 'resolved' : 'open';
}

/**
 * Lists the comments, tasks and suggestions of a project with their replies, for an agent that may read
 * reviews. Items on files outside the grant's paths are left out without a trace; everything people wrote
 * comes marked as data.
 */
export class ListAgentReviewItemsUseCase {
  /**
   * @param dependencies - The stores and services the listing uses.
   */
  constructor(private readonly dependencies: ListAgentReviewItemsDependencies) {}

  /**
   * Lists one page. It ends before the page size once its text reaches the instance's read limit.
   *
   * @param request - The grant and request origin.
   * @param input - The project, the filters and the page.
   * @returns The page, or a refusal: not found for a project or file that is missing or outside the grant.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, input: AgentReviewItemsInput): Promise<Result<AgentReviewItemPage, AgentRefusedError>> {
    const { projectId, fileNodeId } = input;
    const file = fileNodeId === null ? null : await projectFile(this.dependencies, projectId, fileNodeId);
    const allowed = await authorizeRead(this.dependencies, request, projectId, 'review:read', file === null ? [] : [agentPath(file)]);
    if (!allowed.success) return allowed;
    if (fileNodeId !== null && file === null) return notFound();
    const { grant } = allowed.value;

    const document = file === null ? null : await this.dependencies.documents.findByFileNodeId(file.id);
    const entries = await this.entries(input, document?.id ?? null);
    const { found, next } = await this.fillPage(input, grant, entries);
    const items = await this.describe(grant, projectId, found);
    await settleRead(this.dependencies, request, grant, { projectId, file, operation: 'review-items', details: { count: items.length } });
    return { success: true, value: { items, next } };
  }

  /** Lists what could be on the page, in order, before the files are checked. */
  private async entries({ projectId, fileNodeId, kind, after }: AgentReviewItemsInput, documentId: DocumentId | null): Promise<Entry[]> {
    const { reviews } = this.dependencies;
    const filters = documentId === null ? {} : { documentId };
    const entries: Entry[] = [];
    // A binary file has no document: nobody comments in it, but new content for it is suggested for the file itself.
    const isBinary = fileNodeId !== null && documentId === null;
    if (kind !== 'suggestion' && !isBinary) {
      for (const item of await reviews.listByProject(projectId, filters)) {
        if (item.isRoot() && (kind === null || item.kind === kind)) entries.push({ key: queueKey(item.createdAt, item.id.value), id: item.id, item });
      }
    }
    if (kind === null || kind === 'suggestion') {
      for (const { id, createdAt } of await reviews.listSuggestionKeys(projectId, isBinary ? { targetFileNodeId: fileNodeId } : filters)) {
        entries.push({ key: queueKey(createdAt, id.value), id, item: null });
      }
    }
    return entries.filter(({ key }) => after === null || key > after).toSorted((a, b) => (a.key < b.key ? -1 : 1));
  }

  /** Takes items until the page is full, looking one item further to know whether another page follows. */
  private async fillPage(
    { projectId, state, limit }: AgentReviewItemsInput,
    grant: AgentGrant,
    entries: readonly Entry[],
  ): Promise<{ found: Found[]; next: string | null }> {
    const { settings } = this.dependencies;
    const { readMaxBytes } = await settings.defaults();
    const size = Math.max(1, Math.min(limit, AGENT_PAGE_MAX));
    const targetOf = suggestionTargets(this.dependencies, projectId);
    const found: Found[] = [];
    let bytes = 0;
    for (let start = 0; start < entries.length; start += LOAD_CHUNK) {
      for (const { key, item, replies } of await this.load(projectId, entries.slice(start, start + LOAD_CHUNK))) {
        const current = stateOf(item);
        if (current === null || (state !== null && state !== current)) continue;
        const file = await targetOf(item);
        const own = item.suggestion?.grantId?.equals(grant.id) === true;
        const visible = file === null ? own && item.documentId === null : pathAllowedByPatterns(grant.pathPatterns, file.path);
        if (!visible) continue;
        bytes += [item, ...replies].reduce((sum, written) => sum + textBytes(written), 0);
        const last = found.at(-1);
        if (last !== undefined && (found.length === size || bytes > readMaxBytes)) return { found, next: last.key };
        found.push({ key, item, file, replies });
      }
    }
    return { found, next: null };
  }

  /** Loads the suggestions among some entries, and every reply; a suggestion decided meanwhile is left out. */
  private async load(projectId: ProjectId, entries: readonly Entry[]): Promise<Omit<Found, 'file'>[]> {
    const ids = entries.flatMap(({ id, item }) => (item === null ? [id] : []));
    const suggestions = ids.length === 0 ? [] : await this.dependencies.reviews.findSuggestions(projectId, ids);
    const byId = new Map(suggestions.map((item) => [item.id.value, item]));
    const replies = await this.dependencies.reviews.listReplies(projectId, entries.map(({ id }) => id));
    return entries.flatMap(({ key, id, item }) => {
      const loaded = item ?? byId.get(id.value);
      return loaded === undefined ? [] : [{ key, item: loaded, replies: replies.filter(({ parentId }) => parentId?.equals(id) === true) }];
    });
  }

  /** Joins a page with its replies, names and requests. */
  private async describe(grant: AgentGrant, projectId: ProjectId, found: readonly Found[]): Promise<AgentReviewItem[]> {
    const { requests, members } = this.dependencies;
    const mayAsk = remembered((userId: UserId) => mayAskAgent(members, grant, projectId, userId));
    const names = reviewNames(this.dependencies);
    const asked = await requests.listForComments(found.flatMap(({ item, replies }) => [item.id, ...replies.map(({ id }) => id)]));
    const askedYou = new Set<string>();
    for (const { delivered, grantId, requestedById, commentId } of asked) {
      if (delivered && grantId.equals(grant.id) && (await mayAsk(requestedById))) askedYou.add(commentId.value);
    }
    const entry = (item: ReviewComment): Promise<AgentReviewEntry> => describeEntry(item, grant, names, askedYou);

    const items: AgentReviewItem[] = [];
    for (const { item, file, replies } of found) {
      const { suggestion, anchor } = item;
      items.push({
        ...(await entry(item)),
        kind: item.kind,
        state: stateOf(item) ?? 'open',
        file: file === null ? null : { id: file.fileNodeId, path: file.path },
        line: anchor?.lineHint ?? null,
        quoted: anchor?.quote ? untrusted(anchor.quote.exact) : null,
        assignee: await assigneeOf(item, names),
        assignedToYou: item.assigneeGrantId?.equals(grant.id) === true,
        change:
          suggestion === null
            ? null
            : { operation: suggestion.operation, text: suggestion.text === null ? null : untrusted(suggestion.text) },
        answersThreadId: suggestion?.answersThreadId ?? null,
        updatedAt: item.updatedAt,
        replies: await Promise.all(replies.map((reply) => entry(reply))),
      });
    }
    return items;
  }
}

/** Joins one entry with its author's name. */
async function describeEntry(item: ReviewComment, grant: AgentGrant, names: ReviewNames, askedYou: ReadonlySet<string>): Promise<AgentReviewEntry> {
  const byAgent = item.authorGrantId ?? item.suggestion?.grantId ?? null;
  let author: AgentReviewPerson;
  if (byAgent === null) {
    author = { displayName: item.authorId === null ? '' : await names.user(item.authorId), kind: 'person' };
  } else {
    const { agentName } = await names.agent(byAgent);
    author = { displayName: agentName, kind: 'agent' };
  }
  return {
    id: item.id,
    body: untrusted(item.body),
    author,
    own: byAgent?.equals(grant.id) === true,
    asksYou: askedYou.has(item.id.value),
    createdAt: item.createdAt,
  };
}

/** Names who has a task. */
async function assigneeOf(item: ReviewComment, names: ReviewNames): Promise<AgentReviewPerson | null> {
  if (item.assigneeGrantId !== null) {
    const { agentName } = await names.agent(item.assigneeGrantId);
    return { displayName: agentName, kind: 'agent' };
  }
  return item.assigneeId === null ? null : { displayName: await names.user(item.assigneeId), kind: 'person' };
}
