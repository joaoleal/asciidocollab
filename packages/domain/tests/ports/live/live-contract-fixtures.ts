/**
 * @file Keys, authors and ids the live-port contracts use, built from the id classes of the caller's copy
 * of the domain: the fakes run against the domain's source, the adapters against its build, and the two
 * copies of a class with a private member are not assignable to each other. The contracts only read the
 * ids' `value`, and compare keys and authors by content.
 */

/** Builds one id class. */
export interface IdFactory<I> {
  /**
   * Wraps a UUID.
   *
   * @param value - The UUID.
   * @returns The id.
   */
  create(value: string): I;
}

/** A live document key over the caller's id classes. */
export interface DocumentKeyOf<P, Y> {
  /** Project of the document. */
  readonly projectId: P;
  /** Collaborative state of the document. */
  readonly yjsStateId: Y;
}

/** A revision author over the caller's id classes. */
export interface AuthorOf<U, G> {
  /** Person or agent. */
  readonly kind: 'user' | 'agent';
  /** The person. */
  readonly userId: U;
  /** The agent's grant, or null. */
  readonly grantId: G | null;
}

/** The id classes a caller passes in. */
export interface LiveIdClasses<P, Y, U, G, F> {
  /** Project ids. */
  readonly ProjectId: IdFactory<P>;
  /** Yjs state ids. */
  readonly YjsStateId: IdFactory<Y>;
  /** User ids. */
  readonly UserId: IdFactory<U>;
  /** Grant ids. */
  readonly AgentGrantId: IdFactory<G>;
  /** File node ids. */
  readonly FileNodeId: IdFactory<F>;
}

/**
 * Builds the contracts' fixtures from the caller's id classes.
 *
 * @param ids - The id classes of the caller's copy of the domain.
 * @returns Two projects, three documents, two people, an agent, two grants and thirty-two files.
 */
export function liveContractFixtures<P, Y, U, G, F>(ids: LiveIdClasses<P, Y, U, G, F>) {
  const project = ids.ProjectId.create('550e8400-e29b-41d4-a716-446655440010');
  const otherProject = ids.ProjectId.create('550e8400-e29b-41d4-a716-446655440021');
  const alice = ids.UserId.create('550e8400-e29b-41d4-a716-446655440013');
  const grant = ids.AgentGrantId.create('550e8400-e29b-41d4-a716-446655440015');
  const document: DocumentKeyOf<P, Y> = { projectId: project, yjsStateId: ids.YjsStateId.create('550e8400-e29b-41d4-a716-446655440011') };
  const otherDocument: DocumentKeyOf<P, Y> = { projectId: project, yjsStateId: ids.YjsStateId.create('550e8400-e29b-41d4-a716-446655440012') };
  const aliceAuthor: AuthorOf<U, G> = { kind: 'user', userId: alice, grantId: null };
  const bobAuthor: AuthorOf<U, G> = { kind: 'user', userId: ids.UserId.create('550e8400-e29b-41d4-a716-446655440014'), grantId: null };
  const agentAuthor: AuthorOf<U, G> = { kind: 'agent', userId: alice, grantId: grant };
  return {
    project,
    otherProject,
    document,
    otherDocument,
    alice: aliceAuthor,
    bob: bobAuthor,
    agent: agentAuthor,
    grant,
    otherGrant: ids.AgentGrantId.create('550e8400-e29b-41d4-a716-446655440023'),
    files: Array.from({ length: 32 }, (_, index) => ids.FileNodeId.create(`550e8400-e29b-41d4-a716-4466554401${String(index).padStart(2, '0')}`)),
    person: alice,
  };
}

/** The fixtures for one copy of the domain. */
export type LiveContractFixtures<P, Y, U, G, F> = ReturnType<typeof liveContractFixtures<P, Y, U, G, F>>;
