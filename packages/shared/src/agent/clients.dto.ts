/** @file Wire shapes for the programs people may connect: administration, consent, and the MCP server's token exchange. */
import { z } from 'zod';
import type {
  AgentClientCreationRoute,
  AgentClientIdentity,
  AgentClientState,
  AgentReturnKind,
  AgentScope,
  AgentTokenAudience,
} from '@asciidocollab/primitives';

/** The person whose attempt to connect asked for a program. */
export interface AgentClientRequesterDto {
  /** User id. */
  id: string;
  /** Name shown to other people. */
  displayName: string;
}

/** One program as an administrator sees it; a secret is never part of it. */
export interface AgentClientDto {
  /** Internal row id, used in the administration routes. */
  id: string;
  /** The OAuth `client_id`: an issued or shipped id, or the address of the program's ID page. */
  clientId: string;
  /** Name shown on consent pages; the ID page's host until an administrator reviewed a request. */
  name: string;
  /** Lifecycle state. */
  state: AgentClientState;
  /** How the client came to exist. */
  createdVia: AgentClientCreationRoute;
  /** Whether the program's own ID page vouches for it. */
  identity: AgentClientIdentity;
  /** Host of the ID page, or null for a client without one. */
  idPageHost: string | null;
  /** Addresses access may be sent to. */
  redirectUris: string[];
  /** ISO time an administrator last read the ID page, or null when nobody has. */
  reviewedAt: string | null;
  /** Whether the ID page now says something that needs another review. */
  changedSinceReview: boolean;
  /** Who asked for the program, or null when nobody did. */
  requestedBy: AgentClientRequesterDto | null;
  /** Grants that are not revoked. */
  grantCount: number;
  /** ISO creation time. */
  createdAt: string;
  /** ISO version stamp; approve and remove send it back so nothing unseen is decided. */
  updatedAt: string;
}

/** Answer of `GET /admin/agents/clients`. */
export interface AgentClientPageDto {
  /** One page of clients, pending requests first. */
  data: AgentClientDto[];
  /** Number of clients the filters match. */
  total: number;
  /** Opaque position of the next page, or null on the last one. */
  nextCursor: string | null;
}

const isoTimeSchema = z.iso.datetime({ offset: true });

/** Body of `POST /admin/agents/clients/:id/approve` and `reinstate`: the version the administrator was shown. */
export const approveAgentClientSchema = z.object({ updatedAt: isoTimeSchema }).strict();
/** A parsed approval or reinstatement. */
export type ApproveAgentClientInput = z.infer<typeof approveAgentClientSchema>;

/** Body of `POST /admin/agents/clients/:id/remove`: the version and the number of connections that end with it. */
export const removeAgentClientSchema = z
  .object({ updatedAt: isoTimeSchema, grantCount: z.number().int().min(0) })
  .strict();
/** A parsed removal. */
export type RemoveAgentClientInput = z.infer<typeof removeAgentClientSchema>;

/** Error code of a review whose ID page could not be used. */
export const CLIENT_PAGE_REFUSED_CODE = 'client_page_refused';

/** One approved program a person may connect. */
export interface ConnectableAgentClientDto {
  /** The OAuth `client_id`, by which the page picks its instructions. */
  clientId: string;
  /** Name shown in the list. */
  name: string;
  /** Whether the program's own ID page vouches for it. */
  identity: AgentClientIdentity;
}

/** Answer of `GET /auth/me/agents/connect`. */
export interface ConnectAgentDto {
  /** Whether agents are on for the instance. */
  enabled: boolean;
  /** Address of the MCP server a person gives the program. */
  serverUrl: string;
  /** Every approved program, by name. */
  clients: ConnectableAgentClientDto[];
}

/** Where a consent request sends access once it is approved. */
export interface AgentConsentReturnDto {
  /** A website, or a program on the person's own computer. */
  kind: AgentReturnKind;
  /** The host for a website, and the host with its port for this computer. */
  address: string;
}

/** What the consent page shows before the person decides. */
export interface AgentConsentDto {
  /** The program that asks. */
  agent: {
    /** Name of the program. */
    name: string;
    /** Its approval state. */
    state: AgentClientState;
    /** Whether the program's own ID page vouches for the name. */
    identity: AgentClientIdentity;
    /** Host of the ID page, or null for a claimed name. */
    idPageHost: string | null;
  };
  /** Where access is sent. */
  returnsTo: AgentConsentReturnDto;
  /** The account the agent would act for. */
  account: {
    /** Name shown to other people. */
    displayName: string;
    /** Sign-in address. */
    email: string;
  };
  /** Scopes the program asked for. */
  scopes: AgentScope[];
  /** Ids of the projects it asked for. */
  projects: string[];
  /** Path patterns it asked for. */
  paths: string[];
  /** ISO time of the latest end date that may be chosen. */
  latestExpiry: string;
  /** What the resulting access is valid for. */
  audience: AgentTokenAudience;
}

/** Where a program stands for a person who tried to connect it: never asked for, or what an administrator decided. */
export const AGENT_REQUEST_STATUSES = ['unknown', 'waiting', 'suspended', 'removed', 'approved'] as const;
/** One of {@link AGENT_REQUEST_STATUSES}. */
export type AgentRequestStatus = (typeof AGENT_REQUEST_STATUSES)[number];

/** A program a person tried to connect and cannot, or not yet: the body's `data` of `GET` and `POST /auth/me/agent-request`. */
export interface AgentRequestDto {
  /** What the program sent as `client_id`; for a program with an ID page, the page's address. */
  clientId: string;
  /** Host that publishes the ID page, or null for a program without one. */
  host: string | null;
  /** Name to show, or null while no administrator has read the ID page it would come from. */
  name: string | null;
  /** Where the program stands. */
  status: AgentRequestStatus;
}

/** Body of `POST /auth/me/agent-request`: the ID page's address. */
export const requestAgentClientSchema = z.object({ clientId: z.string().min(1).max(512) }).strict();
/** A parsed request for a program. */
export type RequestAgentClientInput = z.infer<typeof requestAgentClientSchema>;

/** Error code when too many requested programs wait for an administrator. */
export const AGENT_REQUESTS_FULL_CODE = 'agent_requests_full';

/** Header that proves a call to the internal agent routes comes from the MCP server. */
export const AGENT_INTERNAL_SECRET_HEADER = 'x-agent-internal-secret';

/** Longest token an exchange accepts, in characters; far longer than any this server issues. */
export const AGENT_TOKEN_EXCHANGE_MAX_LENGTH = 512;

/** Body of `POST /internal/agent/exchange`. */
export const agentTokenExchangeSchema = z.object({ token: z.string().min(1).max(AGENT_TOKEN_EXCHANGE_MAX_LENGTH) }).strict();
/** A parsed exchange request. */
export type AgentTokenExchangeInput = z.infer<typeof agentTokenExchangeSchema>;

/** Answer of a successful `POST /internal/agent/exchange`. */
export interface AgentTokenExchangeDto {
  /** Token for the agent interface, never shown to the agent. */
  accessToken: string;
  /** Seconds the token stays good. */
  expiresIn: number;
  /** Id of the person the assistant acts for; for the MCP server's own limits, never shown to the assistant. */
  personId: string;
}
