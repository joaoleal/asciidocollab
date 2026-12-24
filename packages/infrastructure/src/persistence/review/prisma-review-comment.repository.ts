import { PrismaClient } from '@prisma/client';
import type { Prisma, ReviewComment as ReviewCommentRecord } from '@prisma/client';
import {
  ReviewComment,
  ReviewCommentId,
  ReviewAnchor,
  ProjectId,
  DocumentId,
  UserId,
  Timestamps,
  ReviewCommentRepository,
  ListByDocumentOptions,
  ListByProjectFilters,
  ReviewItemKind,
  ReviewItemStatus,
  AnchorState,
  AgentGrantId,
  FileNodeId,
  ProposalId,
} from '@asciidocollab/domain';
import type {
  SuggestionDetails,
  SuggestionExpiry,
  SuggestionFilters,
  SuggestionKey,
  SuggestionVersion,
} from '@asciidocollab/domain';

/**
 * A comment or task whose file was deleted has lost its document and is gone for every reader; a
 * suggestion outlives its file.
 */
const PRESENT: Prisma.ReviewCommentWhereInput = { OR: [{ documentId: { not: null } }, { kind: 'SUGGESTION' }] };

/** Comments and tasks with their replies: everything but suggestions and what was said about them. */
const DISCUSSION: Prisma.ReviewCommentWhereInput = {
  documentId: { not: null },
  kind: { not: 'SUGGESTION' },
  OR: [{ parentId: null }, { parent: { kind: { not: 'SUGGESTION' } } }],
};

/**
 * Suggestions that can still be accepted: open, with the file they change still there and, for a binary
 * one, the staged file whose bytes it brings.
 */
const ACCEPTABLE: Prisma.ReviewCommentWhereInput = {
  kind: 'SUGGESTION',
  outcome: 'OPEN',
  OR: [
    { suggestionOp: { in: ['REPLACE', 'INSERT', 'DELETE'] }, documentId: { not: null } },
    { suggestionOp: 'CREATE_FILE' },
    { suggestionOp: 'ADD_BINARY', suggestionAssetId: { not: null } },
    { suggestionOp: 'REPLACE_BINARY', targetFileNodeId: { not: null }, suggestionAssetId: { not: null } },
  ],
};

/**
 * Prisma-backed implementation of the `ReviewCommentRepository` interface.
 * Maps between domain `ReviewComment` aggregates and the `ReviewComment` table.
 * Every read and write is tenant-scoped by `projectId`; deleting a root relies on
 * the database `onDelete: Cascade` to remove its replies and reactions.
 */
export class PrismaReviewCommentRepository implements ReviewCommentRepository {
  /** Creates a new PrismaReviewCommentRepository. */
  constructor(
    /** The Prisma client used for database operations. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param comment - The review item to persist.
   */
  async create(comment: ReviewComment): Promise<void> {
    await this.prisma.reviewComment.create({ data: toPersistenceReviewComment(comment) });
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @param id - The review item identifier.
   * @returns The item if found within the project, null otherwise.
   */
  async findById(projectId: ProjectId, id: ReviewCommentId): Promise<ReviewComment | null> {
    const record = await this.prisma.reviewComment.findFirst({
      where: { id: id.value, projectId: projectId.value, ...PRESENT },
    });
    return record ? toDomainReviewComment(record) : null;
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @param documentId - The document to list items for.
   * @param options - When `includeResolved` is false, resolved roots are omitted (replies are kept).
   * @returns The document's review items within the project.
   */
  async listByDocument(
    projectId: ProjectId,
    documentId: DocumentId,
    options: ListByDocumentOptions,
  ): Promise<ReviewComment[]> {
    const where: Prisma.ReviewCommentWhereInput = {
      projectId: projectId.value,
      documentId: documentId.value,
    };
    if (!options.includeResolved) {
      // Omit resolved roots but keep replies (replies never carry a resolution stamp).
      where.OR = [{ parentId: { not: null } }, { resolvedAt: null }];
    }
    const records = await this.prisma.reviewComment.findMany({ where });
    return records.map(toDomainReviewComment);
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @param filters - Optional assignee, status, and document filters.
   * @returns The project's review items matching the filters.
   */
  async listByProject(projectId: ProjectId, filters: ListByProjectFilters): Promise<ReviewComment[]> {
    const where: Prisma.ReviewCommentWhereInput = { projectId: projectId.value, AND: [DISCUSSION] };
    if (filters.assigneeId) where.assigneeId = filters.assigneeId.value;
    if (filters.status) where.status = toPrismaStatus(filters.status);
    if (filters.documentId) where.documentId = filters.documentId.value;
    const records = await this.prisma.reviewComment.findMany({ where });
    return records.map(toDomainReviewComment);
  }

  /**
   * One conditional update, which Postgres serialises on the row, so of two changes of the same version
   * exactly one matches.
   *
   * @param comment - The changed item.
   * @returns True when stored; false when the item changed or was deleted since it was read.
   * @throws {Error} Only on a storage failure.
   */
  async update(comment: ReviewComment): Promise<boolean> {
    const { updatedAt, lineHint } = comment.loaded;
    const stored = await this.prisma.reviewComment.updateMany({
      where: { id: comment.id.value, projectId: comment.projectId.value, updatedAt, anchorLineHint: lineHint },
      data: toPersistenceReviewComment(comment),
    });
    return stored.count === 1;
  }

  /**
   * Deletes one item within a project. Cross-tenant deletes are no-ops. The DB
   * cascade removes the item's replies and reactions.
   *
   * @param projectId - The owning project (tenant key).
   * @param id - The review item to delete.
   */
  async delete(projectId: ProjectId, id: ReviewCommentId): Promise<void> {
    await this.prisma.reviewComment.deleteMany({
      where: { id: id.value, projectId: projectId.value },
    });
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @param documentId - The document to clear.
   * @returns The number of items removed.
   */
  async deleteByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number> {
    const result = await this.prisma.reviewComment.deleteMany({
      where: { projectId: projectId.value, documentId: documentId.value, AND: [DISCUSSION] },
    });
    return result.count;
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @returns The number of items removed.
   */
  async deleteByProject(projectId: ProjectId): Promise<number> {
    const result = await this.prisma.reviewComment.deleteMany({
      where: { projectId: projectId.value, AND: [DISCUSSION] },
    });
    return result.count;
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @param documentId - The document to count items for.
   * @returns The number of items on the document.
   */
  async countByDocument(projectId: ProjectId, documentId: DocumentId): Promise<number> {
    return this.prisma.reviewComment.count({
      where: { projectId: projectId.value, documentId: documentId.value, AND: [DISCUSSION] },
    });
  }

  /**
   * @param projectId - The owning project (tenant key).
   * @returns The number of items across the project.
   */
  async countByProject(projectId: ProjectId): Promise<number> {
    return this.prisma.reviewComment.count({ where: { projectId: projectId.value, AND: [DISCUSSION] } });
  }

  /**
   * @param comment - The item with its new hint, in the version it was read.
   * @returns True when stored, false when the item changed or was deleted meanwhile.
   * @throws {Error} Only on a storage failure.
   */
  async saveLineHint(comment: ReviewComment): Promise<boolean> {
    const updatedAt = comment.updatedAt;
    const stored = await this.prisma.reviewComment.updateMany({
      where: { id: comment.id.value, projectId: comment.projectId.value, updatedAt },
      // Naming the unchanged time keeps Prisma from stamping a new version for a housekeeping write.
      data: { anchorLineHint: comment.anchor?.lineHint ?? null, updatedAt },
    });
    return stored.count === 1;
  }

  /**
   * One conditional update per suggestion, which Postgres serialises on the row, so of two racing
   * decisions exactly one matches.
   *
   * @param projectId - The tenant scope.
   * @param versions - What the reviewer saw.
   * @param now - When the accept started.
   * @returns The claimed suggestions in the order listed.
   * @throws {Error} Only on a storage failure.
   */
  async claimForAccept(projectId: ProjectId, versions: readonly SuggestionVersion[], now: Date): Promise<ReviewComment[]> {
    const claimed: ReviewComment[] = [];
    for (const suggestion of await this.seen(projectId, versions)) {
      if (suggestion.outcome !== 'OPEN') continue;
      const { updatedAt: seenAt } = suggestion;
      suggestion.startAccepting(now);
      const updated = await this.prisma.reviewComment.updateMany({
        where: { id: suggestion.id.value, projectId: projectId.value, updatedAt: seenAt, AND: [ACCEPTABLE] },
        data: { outcome: 'ACCEPTING', updatedAt: suggestion.updatedAt },
      });
      if (updated.count === 1) claimed.push(suggestion);
    }
    return claimed;
  }

  /**
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions whose change is in the document.
   * @returns Resolves once they are gone.
   * @throws {Error} Only on a storage failure.
   */
  async deleteAccepted(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<void> {
    await this.prisma.reviewComment.deleteMany({
      where: { id: { in: ids.map((id) => id.value) }, projectId: projectId.value, outcome: 'ACCEPTING' },
    });
  }

  /**
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions that could not be applied.
   * @param now - When that was found.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async markAcceptOutdated(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void> {
    await this.prisma.reviewComment.updateMany({
      where: { id: { in: ids.map((id) => id.value) }, projectId: projectId.value, outcome: 'ACCEPTING' },
      data: { outcome: 'OUTDATED', updatedAt: now },
    });
  }

  /**
   * @param projectId - The tenant scope.
   * @param ids - Claimed suggestions whose document could not be reached.
   * @param now - When that was found.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async reopenClaimed(projectId: ProjectId, ids: readonly ReviewCommentId[], now: Date): Promise<void> {
    await this.prisma.reviewComment.updateMany({
      where: { id: { in: ids.map((id) => id.value) }, projectId: projectId.value, outcome: 'ACCEPTING' },
      data: { outcome: 'OPEN', updatedAt: now },
    });
  }

  /**
   * One conditional delete per suggestion, so of a rejection racing an accept exactly one matches.
   *
   * @param projectId - The tenant scope.
   * @param versions - What the caller saw.
   * @param grantId - Only suggestions made under this grant, or null for anyone's.
   * @returns The deleted suggestions in the order listed.
   * @throws {Error} Only on a storage failure.
   */
  async closeSuggestions(
    projectId: ProjectId,
    versions: readonly SuggestionVersion[],
    grantId: AgentGrantId | null,
  ): Promise<ReviewComment[]> {
    const closed: ReviewComment[] = [];
    for (const suggestion of await this.seen(projectId, versions)) {
      if (grantId !== null && suggestion.suggestion?.grantId?.equals(grantId) !== true) continue;
      const deleted = await this.prisma.reviewComment.deleteMany({
        where: {
          id: suggestion.id.value,
          projectId: projectId.value,
          updatedAt: suggestion.updatedAt,
          outcome: { in: ['OPEN', 'OUTDATED'] },
        },
      });
      if (deleted.count === 1) closed.push(suggestion);
    }
    return closed;
  }

  /**
   * @param projectId - The tenant scope.
   * @param ids - The suggestions to load.
   * @returns Those found, in the order asked for.
   * @throws {Error} Only on a storage failure.
   */
  async findSuggestions(projectId: ProjectId, ids: readonly ReviewCommentId[]): Promise<ReviewComment[]> {
    const records = await this.prisma.reviewComment.findMany({
      where: { id: { in: ids.map((id) => id.value) }, projectId: projectId.value, kind: 'SUGGESTION' },
    });
    const byId = new Map(records.map((record) => [record.id, record]));
    return ids.flatMap((id) => {
      const record = byId.get(id.value);
      return record === undefined ? [] : [toDomainReviewComment(record)];
    });
  }

  /**
   * @param projectId - The tenant scope.
   * @param filters - Which suggestions.
   * @returns Their keys, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  async listSuggestionKeys(projectId: ProjectId, filters: SuggestionFilters): Promise<SuggestionKey[]> {
    const where: Prisma.ReviewCommentWhereInput = {
      projectId: projectId.value,
      kind: 'SUGGESTION',
      outcome: { in: ['OPEN', 'OUTDATED'] },
      ...(filters.grantId === undefined ? {} : { grantId: filters.grantId.value }),
      ...(filters.documentId === undefined ? {} : { documentId: filters.documentId.value }),
      ...(filters.targetFileNodeId === undefined ? {} : { targetFileNodeId: filters.targetFileNodeId.value }),
    };
    const rows = await this.prisma.reviewComment.findMany({
      where,
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const open = await this.prisma.reviewComment.findMany({ where: { AND: [where, ACCEPTABLE] }, select: { id: true } });
    const openIds = new Set(open.map((row) => row.id));
    return rows.map((row) => ({ id: ReviewCommentId.create(row.id), createdAt: row.createdAt, open: openIds.has(row.id) }));
  }

  /**
   * @param projectId - The tenant scope.
   * @param grantId - Only those made under this grant, or null for all.
   * @returns How many can still be accepted.
   * @throws {Error} Only on a storage failure.
   */
  async countOpenSuggestions(projectId: ProjectId, grantId: AgentGrantId | null): Promise<number> {
    return countOpenSuggestions(this.prisma, projectId, grantId);
  }

  /**
   * @param projectId - The tenant scope.
   * @param rootIds - The first items of the threads.
   * @returns Their replies, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  async listReplies(projectId: ProjectId, rootIds: readonly ReviewCommentId[]): Promise<ReviewComment[]> {
    if (rootIds.length === 0) return [];
    const records = await this.prisma.reviewComment.findMany({
      where: {
        projectId: projectId.value,
        parentId: { in: rootIds.map((id) => id.value) },
        // A comment's thread is gone with its file, even before the sweep removes it; a suggestion's stays.
        OR: [{ documentId: { not: null } }, { parent: { kind: 'SUGGESTION' } }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return records.map((record) => toDomainReviewComment(record));
  }

  /**
   * @param projectId - The tenant scope.
   * @param threadId - The comment or task answered.
   * @returns How many suggestions answering it are open or being accepted.
   * @throws {Error} Only on a storage failure.
   */
  async countOpenAnswers(projectId: ProjectId, threadId: ReviewCommentId): Promise<number> {
    return this.prisma.reviewComment.count({
      where: { projectId: projectId.value, answersThreadId: threadId.value, OR: [ACCEPTABLE, { outcome: 'ACCEPTING' }] },
    });
  }

  /**
   * @param expiry - Up to when each kind counts as too old.
   * @returns The suggestions this call changed.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore({ acceptingSince, untouchedSince, now }: SuggestionExpiry): Promise<ReviewComment[]> {
    const records = await this.prisma.reviewComment.updateManyAndReturn({
      where: {
        OR: [
          { outcome: 'ACCEPTING', updatedAt: { lte: acceptingSince } },
          { outcome: 'OPEN', updatedAt: { lte: untouchedSince } },
        ],
      },
      data: { outcome: 'OUTDATED', updatedAt: now },
    });
    return records.map((record) => toDomainReviewComment(record));
  }

  /**
   * @returns How many comments and tasks were removed because their file is gone.
   * @throws {Error} Only on a storage failure.
   */
  async deleteWithoutDocument(): Promise<number> {
    const removed = await this.prisma.reviewComment.deleteMany({
      where: { documentId: null, parentId: null, kind: { not: 'SUGGESTION' } },
    });
    return removed.count;
  }

  /** Loads the listed suggestions that are still in the version somebody saw. */
  private async seen(projectId: ProjectId, versions: readonly SuggestionVersion[]): Promise<ReviewComment[]> {
    const wanted = new Map(versions.map((version) => [version.id.value, version.updatedAt.getTime()]));
    const found = await this.findSuggestions(projectId, versions.map((version) => version.id));
    return found.filter((suggestion) => wanted.get(suggestion.id.value) === suggestion.updatedAt.getTime());
  }
}

/**
 * Counts the suggestions of a project that can still be accepted, inside or outside a transaction.
 *
 * @param client - The client or the running transaction.
 * @param projectId - The tenant scope.
 * @param grantId - Only those made under this grant, or null for all.
 * @returns How many are open.
 * @throws {Error} Only on a storage failure.
 */
export async function countOpenSuggestions(
  client: Pick<Prisma.TransactionClient, 'reviewComment'>,
  projectId: ProjectId,
  grantId: AgentGrantId | null,
): Promise<number> {
  return client.reviewComment.count({
    where: { projectId: projectId.value, ...(grantId === null ? {} : { grantId: grantId.value }), AND: [ACCEPTABLE] },
  });
}

function toPrismaKind(value: ReviewItemKind): 'COMMENT' | 'TASK' | 'SUGGESTION' {
  if (value === 'comment') return 'COMMENT';
  if (value === 'task') return 'TASK';
  if (value === 'suggestion') return 'SUGGESTION';
  throw new Error(`Unknown review item kind: ${value}`);
}

function toDomainKind(value: string): ReviewItemKind {
  if (value === 'COMMENT') return 'comment';
  if (value === 'TASK') return 'task';
  if (value === 'SUGGESTION') return 'suggestion';
  throw new Error(`Unknown review item kind: ${value}`);
}

function toPrismaStatus(value: ReviewItemStatus): 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'WONTFIX' {
  if (value === 'open') return 'OPEN';
  if (value === 'in_progress') return 'IN_PROGRESS';
  if (value === 'resolved') return 'RESOLVED';
  if (value === 'wontfix') return 'WONTFIX';
  throw new Error(`Unknown review item status: ${value}`);
}

function toDomainStatus(value: string | null): ReviewItemStatus | null {
  if (value === null) return null;
  if (value === 'OPEN') return 'open';
  if (value === 'IN_PROGRESS') return 'in_progress';
  if (value === 'RESOLVED') return 'resolved';
  if (value === 'WONTFIX') return 'wontfix';
  throw new Error(`Unknown review item status: ${value}`);
}

function toPrismaAnchorState(value: AnchorState): 'LOCATED' | 'SECTION' | 'DETACHED' {
  if (value === 'located') return 'LOCATED';
  if (value === 'section') return 'SECTION';
  if (value === 'detached') return 'DETACHED';
  throw new Error(`Unknown anchor state: ${value}`);
}

function toDomainAnchorState(value: string): AnchorState {
  if (value === 'LOCATED') return 'located';
  if (value === 'SECTION') return 'section';
  if (value === 'DETACHED') return 'detached';
  throw new Error(`Unknown anchor state: ${value}`);
}

/**
 * Rebuilds a review item from its row, through the entity's own validation.
 *
 * @param record - The stored row.
 * @returns The item.
 */
export function toDomainReviewComment(record: ReviewCommentRecord): ReviewComment {
  // A root with a captured passage carries an anchor; a reply (or a root without a
  // quoted passage) has none. All anchor columns collapse to a null domain anchor.
  const anchor =
    record.parentId === null && record.anchorQuoteExact !== null
      ? new ReviewAnchor(
          record.anchorRelPos === null ? null : new Uint8Array(record.anchorRelPos),
          {
            prefix: record.anchorQuotePrefix ?? '',
            exact: record.anchorQuoteExact,
            suffix: record.anchorQuoteSuffix ?? '',
          },
          record.anchorLineHint,
          record.anchorSectionId,
          toDomainAnchorState(record.anchorState),
        )
      : null;

  return new ReviewComment(
    ReviewCommentId.create(record.id),
    ProjectId.create(record.projectId),
    record.documentId ? DocumentId.create(record.documentId) : null,
    record.parentId ? ReviewCommentId.create(record.parentId) : null,
    toDomainKind(record.kind),
    record.body,
    record.authorId ? UserId.create(record.authorId) : null,
    toDomainStatus(record.status),
    record.assigneeId ? UserId.create(record.assigneeId) : null,
    record.dueDate,
    record.resolvedAt,
    record.resolvedById ? UserId.create(record.resolvedById) : null,
    anchor,
    new Timestamps(record.createdAt, record.updatedAt),
    toSuggestionDetails(record),
    record.assigneeGrantId ? AgentGrantId.create(record.assigneeGrantId) : null,
    record.parentId !== null && record.grantId !== null ? AgentGrantId.create(record.grantId) : null,
  );
}

/** Reads the suggestion columns, which only a suggestion fills. */
function toSuggestionDetails(record: ReviewCommentRecord): SuggestionDetails | null {
  if (record.kind !== 'SUGGESTION') return null;
  if (record.suggestionOp === null || record.outcome === null) {
    throw new Error(`Suggestion ${record.id} has no operation or outcome`);
  }
  return {
    operation: record.suggestionOp,
    text: record.suggestionText,
    assetId: record.suggestionAssetId,
    targetPath: record.suggestionTargetPath,
    targetFileNodeId: record.targetFileNodeId === null ? null : FileNodeId.create(record.targetFileNodeId),
    baseAssetSha256: record.baseAssetSha256,
    outcome: record.outcome,
    rejectReason: record.rejectReason,
    proposalId: record.proposalId === null ? null : ProposalId.create(record.proposalId),
    grantId: record.grantId === null ? null : AgentGrantId.create(record.grantId),
    answersThreadId: record.answersThreadId === null ? null : ReviewCommentId.create(record.answersThreadId),
    requestedById: record.requestedById === null ? null : UserId.create(record.requestedById),
  };
}

/** Writes the suggestion columns; all empty for a comment or task. */
function suggestionColumns(details: SuggestionDetails | null) {
  return {
    suggestionOp: details?.operation ?? null,
    suggestionText: details?.text ?? null,
    suggestionAssetId: details?.assetId ?? null,
    suggestionTargetPath: details?.targetPath ?? null,
    targetFileNodeId: details?.targetFileNodeId?.value ?? null,
    baseAssetSha256: details?.baseAssetSha256 ?? null,
    outcome: details?.outcome ?? null,
    rejectReason: details?.rejectReason ?? null,
    proposalId: details?.proposalId?.value ?? null,
    grantId: details?.grantId?.value ?? null,
    answersThreadId: details?.answersThreadId?.value ?? null,
    requestedById: details?.requestedById?.value ?? null,
  };
}

/**
 * Builds the row of a review item.
 *
 * @param comment - The item as it should be stored.
 * @returns Every column.
 */
export function toPersistenceReviewComment(comment: ReviewComment): Prisma.ReviewCommentUncheckedCreateInput {
  const anchor = comment.anchor;
  const quote = anchor?.quote ?? null;
  const relativePos = anchor?.relPos ?? null;

  return {
    id: comment.id.value,
    projectId: comment.projectId.value,
    documentId: comment.documentId?.value ?? null,
    parentId: comment.parentId?.value ?? null,
    kind: toPrismaKind(comment.kind),
    body: comment.body,
    authorId: comment.authorId?.value ?? null,
    status: comment.status === null ? null : toPrismaStatus(comment.status),
    assigneeId: comment.assigneeId?.value ?? null,
    dueDate: comment.dueDate,
    resolvedAt: comment.resolvedAt,
    resolvedById: comment.resolvedById?.value ?? null,
    anchorRelPos: relativePos === null ? null : Buffer.from(relativePos),
    anchorQuotePrefix: quote?.prefix ?? null,
    anchorQuoteExact: quote?.exact ?? null,
    anchorQuoteSuffix: quote?.suffix ?? null,
    anchorLineHint: anchor?.lineHint ?? null,
    anchorSectionId: anchor?.sectionId ?? null,
    anchorState: toPrismaAnchorState(anchor?.state ?? 'located'),
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    ...suggestionColumns(comment.suggestion),
    assigneeGrantId: comment.assigneeGrantId?.value ?? null,
    // One column names the originating agent, of a suggestion as of a reply.
    grantId: (comment.authorGrantId ?? comment.suggestion?.grantId)?.value ?? null,
  };
}
