import { randomUUID } from 'node:crypto';
import type * as Domain from '@asciidocollab/domain';
import type { ContractAuthor, ContractProject, SeenSuggestion, SuggestionContractDriver } from '../../../domain/tests/ports/review/suggestion-repositories.contract';

/** What the stores under test already hold: two projects with a document each, two grants and a member. */
export interface SuggestionWorld {
  /** Ids of the two projects. */
  readonly projects: Record<ContractProject, string>;
  /** Ids of their documents. */
  readonly documents: Record<ContractProject, string>;
  /** Ids of the two grants. */
  readonly grants: Record<Exclude<ContractAuthor, 'person'>, string>;
  /** A member of both projects. */
  readonly userId: string;
  // Deletes a document the way deleting its file does.
  deleteDocument(documentId: string): Promise<void>;
  // Runs `replace`, with `between` run once after the proposal store has read the suggestion it replaces and before it writes.
  duringReplace<T>(between: () => Promise<unknown>, replace: () => Promise<T>): Promise<T>;
}

/**
 * Drives the two stores through one build of the domain, so the contract itself never touches a class.
 *
 * @param domain - The build of the domain the stores are written against.
 * @param reviews - The review item store.
 * @param proposals - The proposal store over the same data.
 * @param world - What the stores already hold.
 * @returns The driver.
 */
export function suggestionDriver(
  domain: Pick<
    typeof Domain,
    | 'AgentGrantId'
    | 'DocumentId'
    | 'ProjectId'
    | 'Proposal'
    | 'ProposalId'
    | 'ReviewAnchor'
    | 'ReviewComment'
    | 'ReviewCommentId'
    | 'Timestamps'
    | 'UserId'
  >,
  reviews: Domain.ReviewCommentRepository,
  proposals: Domain.ProposalRepository,
  world: SuggestionWorld,
): SuggestionContractDriver {
  const projectOf = (project: ContractProject): Domain.ProjectId => domain.ProjectId.create(world.projects[project]);
  const documentOf = (project: ContractProject): Domain.DocumentId => domain.DocumentId.create(world.documents[project]);
  const idOf = (id: string): Domain.ReviewCommentId => domain.ReviewCommentId.create(id);
  const user = domain.UserId.create(world.userId);
  const grantOf = (author: ContractAuthor): Domain.AgentGrantId | null =>
    author === 'person' ? null : domain.AgentGrantId.create(world.grants[author]);
  const agent = domain.AgentGrantId.create(world.grants.agent);
  const versions = (seen: readonly SeenSuggestion[]): Domain.SuggestionVersion[] =>
    seen.map(({ id, updatedAt }) => ({ id: idOf(id), updatedAt }));
  const anchor = (): Domain.ReviewAnchor => new domain.ReviewAnchor(new Uint8Array([1, 2]), { prefix: 'a', exact: 'old', suffix: 'b' }, 3, null);
  const suggestion = (project: ContractProject, author: ContractAuthor, at: Date, proposalId: string | null, answers: string | null = null): Domain.ReviewComment =>
    new domain.ReviewComment(
      idOf(randomUUID()),
      projectOf(project),
      documentOf(project),
      null,
      'suggestion',
      '',
      user,
      null,
      null,
      null,
      null,
      null,
      anchor(),
      new domain.Timestamps(at, at),
      {
        operation: 'REPLACE',
        text: 'new',
        assetId: null,
        targetPath: null,
        targetFileNodeId: null,
        baseAssetSha256: null,
        outcome: 'OPEN',
        rejectReason: null,
        proposalId: proposalId === null ? null : domain.ProposalId.create(proposalId),
        grantId: grantOf(author),
        answersThreadId: answers === null ? null : idOf(answers),
        requestedById: null,
      },
    );
  const answerOf = (write: Domain.ProposalWrite): string => (write.kind === 'limit' ? `limit:${write.open}` : write.kind);
  const many = (project: ContractProject, count: number, proposalId: string | null): Domain.ReviewComment[] =>
    Array.from({ length: count }, () => suggestion(project, 'agent', new Date(), proposalId));
  const reply = async (project: ContractProject, rootId: string): Promise<string> => {
    const id = randomUUID();
    await reviews.create(new domain.ReviewComment(idOf(id), projectOf(project), documentOf(project), idOf(rootId), 'comment', 'reply', user));
    return id;
  };

  return {
    suggest: async ({ project, author, at, answers = null }) => {
      const item = suggestion(project, author, at, null, answers);
      await reviews.create(item);
      return { id: item.id.value, updatedAt: at };
    },
    suggestFile: async (project, operation, at) => {
      const item = new domain.ReviewComment(
        idOf(randomUUID()), projectOf(project), null, null, 'suggestion', '', user, null, null, null, null, null, null, new domain.Timestamps(at, at),
        {
          operation,
          text: operation === 'CREATE_FILE' ? 'New.\n' : null,
          assetId: null,
          targetPath: operation === 'CREATE_FILE' ? 'new.adoc' : 'new.png',
          targetFileNodeId: null,
          baseAssetSha256: null,
          outcome: 'OPEN',
          rejectReason: null,
          proposalId: null,
          grantId: agent,
          answersThreadId: null,
          requestedById: null,
        },
      );
      await reviews.create(item);
      return { id: item.id.value, updatedAt: at };
    },
    comment: async (project) => {
      const id = randomUUID();
      await reviews.create(
        new domain.ReviewComment(idOf(id), projectOf(project), documentOf(project), null, 'comment', 'c', user, null, null, null, null, null, anchor()),
      );
      await reply(project, id);
      return id;
    },
    reply,
    read: async (project, id) => {
      const item = await reviews.findById(projectOf(project), idOf(id));
      return item === null || item.outcome === null
        ? null
        : { outcome: item.outcome, updatedAt: item.updatedAt, lineHint: item.anchor?.lineHint ?? null };
    },
    task: async (project) => {
      const id = randomUUID();
      await reviews.create(
        new domain.ReviewComment(idOf(id), projectOf(project), documentOf(project), null, 'task', 'Fix it', user, 'open', null, null, null, null, anchor()),
      );
      return id;
    },
    readTask: async (project, id) => {
      const item = await reviews.findById(projectOf(project), idOf(id));
      return item === null
        ? null
        : { body: item.body, status: item.status, assigned: item.assigneeId !== null, lineHint: item.anchor?.lineHint ?? null };
    },
    changeTask: async (project, id, change, between) => {
      const item = await reviews.findById(projectOf(project), idOf(id));
      if (item === null) return false;
      if (change === 'body') item.editBody('reworded');
      else if (change === 'status') item.setStatus('in_progress', user);
      else item.assign(user, null);
      await between?.();
      return reviews.update(item);
    },
    remove: (project, id) => reviews.delete(projectOf(project), idOf(id)),
    claim: async (project, seen, now) => {
      const claimed = await reviews.claimForAccept(projectOf(project), versions(seen), now);
      return claimed.map((item) => item.id.value);
    },
    deleteAccepted: (project, ids) => reviews.deleteAccepted(projectOf(project), ids.map((id) => idOf(id))),
    markAcceptOutdated: (project, ids, now) => reviews.markAcceptOutdated(projectOf(project), ids.map((id) => idOf(id)), now),
    reopenClaimed: (project, ids, now) => reviews.reopenClaimed(projectOf(project), ids.map((id) => idOf(id)), now),
    close: async (project, seen, author) => {
      const closed = await reviews.closeSuggestions(projectOf(project), versions(seen), author === null ? null : grantOf(author));
      return closed.map((item) => item.id.value);
    },
    keys: async (project, author) => {
      const grantId = author === null ? null : grantOf(author);
      const keys = await reviews.listSuggestionKeys(projectOf(project), grantId === null ? {} : { grantId });
      return keys.map(({ id, open }) => ({ id: id.value, open }));
    },
    countOpen: (project, author) => reviews.countOpenSuggestions(projectOf(project), author === null ? null : grantOf(author)),
    replies: async (project, rootIds) => {
      const items = await reviews.listReplies(projectOf(project), rootIds.map((id) => idOf(id)));
      return items.map((item) => item.id.value);
    },
    countOpenAnswers: (project, threadId) => reviews.countOpenAnswers(projectOf(project), idOf(threadId)),
    expire: async (acceptingSince, untouchedSince, now) => {
      const changed = await reviews.expireBefore({ acceptingSince, untouchedSince, now });
      return changed.map((item) => item.id.value);
    },
    saveLineHint: async (project, id, line, between) => {
      const item = await reviews.findById(projectOf(project), idOf(id));
      if (item === null) return false;
      item.refreshAnchorLineHint(line);
      await between?.();
      return reviews.saveLineHint(item);
    },
    deleteDocument: (project) => world.deleteDocument(world.documents[project]),
    countDiscussion: (project) => reviews.countByProject(projectOf(project)),
    clearDiscussion: (project) => reviews.deleteByProject(projectOf(project)),
    listDiscussion: async (project) => {
      const items = await reviews.listByProject(projectOf(project), {});
      return items.map((item) => item.id.value);
    },
    listDocument: async (project) => {
      const items = await reviews.listByDocument(projectOf(project), documentOf(project), { includeResolved: true });
      return items.map((item) => item.id.value);
    },
    deleteWithoutDocument: () => reviews.deleteWithoutDocument(),
    propose: async (project, count, openLimit) => {
      const proposalId = randomUUID();
      const proposal = domain.Proposal.create({
        id: domain.ProposalId.create(proposalId),
        projectId: projectOf(project),
        grantId: agent,
        authorUserId: user,
        title: 'Spelling',
        rationale: 'Fixes typos.',
        answersThreadId: null,
        requestedById: null,
        createdAt: new Date(),
      });
      return { answer: answerOf(await proposals.create(proposal, many(project, count, proposalId), openLimit)), proposalId };
    },
    proposalTitle: async (project, id) => {
      const [found] = await proposals.findByIds(projectOf(project), [domain.ProposalId.create(id)]);
      return found?.title ?? null;
    },
    replace: async (project, seen, count, openLimit, between) => {
      const replace = () =>
        proposals.replaceSuggestion({
          projectId: projectOf(project),
          grantId: agent,
          outdated: versions([seen])[0],
          suggestions: many(project, count, null),
          openLimit,
        });
      return answerOf(await (between === undefined ? replace() : world.duringReplace(between, replace)));
    },
    detachAnchor: async (project, id) => {
      const item = await reviews.findById(projectOf(project), idOf(id));
      if (item === null) return false;
      item.detachAnchor();
      return reviews.update(item);
    },
  };
}
