/**
 * @file Stored rows the credential contracts reference, which each adapter's test seeds first.
 *
 * The contracts are generic over the id classes: the in-memory fakes run against the domain's source,
 * the Prisma adapters against its build, and the two copies of a class with a protected member are not
 * assignable to each other. Only the ids' `value` is read here.
 */
import type { AgentAuthorizationCodeRecord } from '../../../src/ports/agent/agent-authorization-code.repository';
import type { AgentDeviceAuthorizationRecord, AgentDeviceRequest } from '../../../src/ports/agent/agent-device-authorization.repository';
import type { AgentTokenRecord } from '../../../src/ports/agent/agent-token.repository';

/** Any id value object. */
export interface IdLike {
  /** The wrapped UUID. */
  readonly value: string;
}

/** The id classes one adapter's copy of the domain uses. */
export interface ContractIds {
  /** Grant id class. */
  readonly grant: IdLike;
  /** Client id class. */
  readonly client: IdLike;
  /** User id class. */
  readonly user: IdLike;
  /** Project id class. */
  readonly project: IdLike;
}

/** Ids of rows that exist in the store before every credential contract test. */
export interface AgentCredentialFixtures<I extends ContractIds> {
  /** Two grants of the same user and client. */
  readonly grants: { readonly first: I['grant']; readonly second: I['grant'] };
  /** The client both grants belong to. */
  readonly clientId: I['client'];
  /** The user both grants belong to. */
  readonly userId: I['user'];
  /** A project both grants cover. */
  readonly projectId: I['project'];
}

/** A repository under test with the rows it may reference. */
export interface ContractSubject<R, I extends ContractIds> {
  /** The adapter, over a store holding only the fixtures. */
  readonly repository: R;
  /** The seeded rows. */
  readonly fixtures: AgentCredentialFixtures<I>;
}

/** A token record over the adapter's id classes. */
export type TokenShape<I extends ContractIds> = Omit<AgentTokenRecord, 'grantId'> & { readonly grantId: I['grant'] };

/** A code record over the adapter's id classes. */
export type CodeShape<I extends ContractIds> = Omit<AgentAuthorizationCodeRecord, 'agentClientId' | 'userId' | 'grantId' | 'requested'> & {
  readonly agentClientId: I['client'];
  readonly userId: I['user'];
  readonly grantId: I['grant'];
  readonly requested: Omit<AgentAuthorizationCodeRecord['requested'], 'projectIds'> & {
    readonly projectIds: readonly I['project'][];
  };
};

/** A device authorization record over the adapter's id classes. */
export type DeviceShape<I extends ContractIds> = Omit<
  AgentDeviceAuthorizationRecord,
  'agentClientId' | 'approvedGrantId' | 'requested'
> & {
  readonly agentClientId: I['client'];
  readonly approvedGrantId: I['grant'] | null;
  readonly requested: Omit<AgentDeviceRequest, 'projectIds'> & { readonly projectIds: readonly I['project'][] };
};
