import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { UserRepository } from '../../ports/user/user.repository';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** The stores names come from. */
export interface ReviewNamesDependencies {
  /** The grants agents work under. */
  readonly grants: Pick<AgentGrantRepository, 'findById'>;
  /** Agent names. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Member names. */
  readonly users: Pick<UserRepository, 'findById'>;
}

/** An agent by name: untrusted plain text, empty when its registration or its user is gone. */
export interface AgentNames {
  /** The agent's registered name. */
  readonly agentName: string;
  /** The member it acts for. */
  readonly userName: string;
}

/** Names people and agents, reading each at most once. */
export interface ReviewNames {
  /**
   * Reads a display name, empty once the account is gone.
   *
   * @param id - The member.
   */
  readonly user: (id: UserId) => Promise<string>;
  /**
   * Reads what an agent is called and whom it acts for.
   *
   * @param id - The agent's grant.
   */
  readonly agent: (id: AgentGrantId) => Promise<AgentNames>;
}

/**
 * Remembers what a lookup answered per id, so that many items naming the same record cost one read.
 *
 * @param find - The lookup.
 * @returns The same lookup, asked once per id.
 */
export function remembered<K extends { readonly value: string }, T>(find: (id: K) => Promise<T>): (id: K) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return async (id) => {
    const answer = answers.get(id.value) ?? find(id);
    answers.set(id.value, answer);
    return answer;
  };
}

/**
 * Prepares naming for one list of items.
 *
 * @param dependencies - The stores names come from.
 * @returns The lookups, which remember what they read.
 */
export function reviewNames(dependencies: ReviewNamesDependencies): ReviewNames {
  const user = remembered(async (id: UserId) => {
    const found = await dependencies.users.findById(id);
    return found?.displayName ?? '';
  });
  const agent = remembered(async (id: AgentGrantId) => {
    const grant = await dependencies.grants.findById(id);
    const client = grant === null ? null : await dependencies.clients.findById(grant.agentClientId);
    return { agentName: client?.name ?? '', userName: grant === null ? '' : await user(grant.userId) };
  });
  return { user, agent };
}
