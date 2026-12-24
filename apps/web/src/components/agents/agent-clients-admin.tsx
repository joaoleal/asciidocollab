"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Trash2 } from "lucide-react";
import type { AgentClientDto } from "@asciidocollab/shared";
import type { AgentClientCreationRoute, AgentClientState } from "@asciidocollab/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { AddAgentClientDialog } from "@/components/agents/add-agent-client-dialog";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { usePagedList } from "@/hooks/use-paged-list";
import { isFallbackClientId } from "@/lib/agents/connect-guides";
import { agentPolicyApi } from "@/lib/api/agent-policy";

const STATE_WORDS: Readonly<Record<AgentClientState, string>> = {
  PENDING: "Waiting for approval",
  APPROVED: "Approved",
  SUSPENDED: "Suspended",
  REMOVED: "Removed",
};

const ORIGIN_WORDS: Readonly<Record<AgentClientCreationRoute, string>> = {
  PRECONFIGURED: "Preconfigured",
  ADMIN: "Added by hand",
  DYNAMIC_REGISTRATION: "Registered itself",
  METADATA_DOCUMENT: "Requested",
};

/** The states to choose from; the empty one is every program that was not removed. */
type StateFilter = AgentClientState | "";

const STATE_OPTIONS: ReadonlyArray<{ value: StateFilter; label: string }> = [
  { value: "", label: "Any state" },
  { value: "PENDING", label: STATE_WORDS.PENDING },
  { value: "APPROVED", label: STATE_WORDS.APPROVED },
  { value: "SUSPENDED", label: STATE_WORDS.SUSPENDED },
  { value: "REMOVED", label: STATE_WORDS.REMOVED },
];

type ClientAction = "review" | "approve" | "suspend" | "reinstate" | "remove";

/** What each action was doing, after "Could not". */
const ACTION_WORDS: Readonly<Record<ClientAction, string>> = {
  review: "review it",
  approve: "approve it; reload the list and check it again",
  suspend: "suspend it",
  reinstate: "reinstate it; reload the list and check it again",
  remove: "remove it; reload the list and check it again",
};

/**
 * Says how far a program's name can be trusted.
 *
 * @param client - The program as listed.
 * @returns A sentence naming the ID page's host, or saying the name is only claimed.
 */
function identityWords(client: AgentClientDto): string {
  if (isFallbackClientId(client.clientId)) {
    return "The ID people put in the program's settings when its own way to sign in does not work. Its name is not verified.";
  }
  if (client.identity === "claimed") return "Name not verified: it is only what the program or an administrator says.";
  if (client.createdVia === "METADATA_DOCUMENT" && client.reviewedAt === null) {
    return client.state === "REMOVED"
      ? `Its ID page on ${client.idPageHost} was never read.`
      : `Its ID page on ${client.idPageHost} has not been read yet. Review it to see its name and return addresses.`;
  }
  return client.state === "PENDING" ? `Published by ${client.idPageHost}. Approve it only if you trust that website.` : `Published by ${client.idPageHost}.`;
}

/**
 * Counts a program's connections in words.
 *
 * @param count - How many grants it holds.
 * @returns The number with its noun.
 */
function connectionWords(count: number): string {
  return `${count} ${count === 1 ? "connection" : "connections"}`;
}

/** Props of one program's row. */
interface ClientRowProperties {
  /** The program as listed. */
  client: AgentClientDto;
  /**
   * Called with the program as changed.
   *
   * @param changed - The program after the change.
   */
  onChanged: (changed: AgentClientDto) => void;
  /** Called once it is removed. */
  onRemoved: () => void;
}

/**
 * One program: who it is, where it may receive access, and what an administrator can do with it. One with an ID page
 * is approved only after a review has shown what the page says. Approve, reinstate and remove send the version shown, so the
 * server refuses them when the program changed since.
 */
function ClientRow({ client, onChanged, onRemoved }: ClientRowProperties) {
  const [busy, setBusy] = useState<ClientAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [detailed, setDetailed] = useState(false);
  // Where a program receives access is what an approval rests on, so it is never folded away while one is to be given.
  const alwaysDetailed = client.state !== "APPROVED" || client.changedSinceReview;
  const reviewable = client.identity === "verified" && client.state !== "REMOVED";
  const mustReview = reviewable && (client.reviewedAt === null || client.changedSinceReview);
  const needsReviewNow = mustReview && (client.state === "PENDING" || client.changedSinceReview);

  async function run(action: ClientAction, request: () => Promise<{ client: AgentClientDto }>, done: (changed: AgentClientDto) => void) {
    setBusy(action);
    setError(null);
    try {
      const { client: changed } = await request();
      done(changed);
    } catch (error_) {
      setError(agentFailureMessage(error_, ACTION_WORDS[action]));
    } finally {
      setBusy(null);
    }
  }

  const change = (action: "review" | "suspend") =>
    void run(action, () => agentPolicyApi.changeClient(client.id, action), (changed) => {
      // A review is asked for to see what the ID page says.
      if (action === "review") setDetailed(true);
      onChanged(changed);
    });
  const waitFor = (action: ClientAction): string | null => (busy !== null && busy !== action ? "Wait until it is done" : null);

  return (
    <li className="space-y-2 rounded-md border p-3 text-sm" aria-label={client.name}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-64 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Bot aria-hidden="true" className="h-4 w-4" />
            <span className="font-medium">{client.name}</span>
            <Badge variant={client.state === "APPROVED" ? "default" : "secondary"}>{STATE_WORDS[client.state]}</Badge>
            <Badge variant="outline">{ORIGIN_WORDS[client.createdVia]}</Badge>
            {client.state !== "REMOVED" && <span className="text-muted-foreground">{connectionWords(client.grantCount)}</span>}
          </div>
          <p className="text-muted-foreground">{identityWords(client)}</p>
        </div>
        {client.state !== "REMOVED" && (
          <div className="flex flex-wrap gap-2">
            {!alwaysDetailed && (
              <Button size="compact" variant="ghost" aria-expanded={detailed} onClick={() => setDetailed((shown) => !shown)}>
                {detailed ? "Hide details" : "Details"}
              </Button>
            )}
            {reviewable && (
              <Button
                size="compact"
                variant={needsReviewNow ? "default" : "outline"}
                tooltip="Reads the program's ID page and shows what it says"
                busy={busy === "review"}
                disabledReason={waitFor("review")}
                onClick={() => change("review")}
              >
                {client.reviewedAt === null ? "Review" : "Review again"}
              </Button>
            )}
            {client.state === "PENDING" && (
              <Button
                size="compact"
                variant={mustReview ? "outline" : "default"}
                busy={busy === "approve"}
                disabledReason={mustReview ? "Review it first" : waitFor("approve")}
                onClick={() => void run("approve", () => agentPolicyApi.approveClient(client), onChanged)}
              >
                Approve
              </Button>
            )}
            {client.state === "APPROVED" && (
              <Button size="compact" variant="outline" busy={busy === "suspend"} disabledReason={waitFor("suspend")} onClick={() => change("suspend")}>
                Suspend
              </Button>
            )}
            {client.state === "SUSPENDED" && (
              <Button size="compact" variant="outline" busy={busy === "reinstate"} disabledReason={waitFor("reinstate")} onClick={() => void run("reinstate", () => agentPolicyApi.reinstateClient(client), onChanged)}>
                Reinstate
              </Button>
            )}
            <Button size="compact" variant="outline" opens="dialog" disabledReason={waitFor("remove")} onClick={() => setConfirming(true)}>
              Remove
            </Button>
          </div>
        )}
      </div>
      {client.changedSinceReview && client.state !== "REMOVED" && (
        <p className="font-medium">Changed since its last review. What was approved stays in use until you review it.</p>
      )}
      {(alwaysDetailed || detailed) && (
        <dl className="grid gap-x-3 gap-y-1 text-muted-foreground sm:grid-cols-[auto_1fr]">
          <dt>Client ID</dt>
          <dd className="break-all font-mono text-xs leading-5 text-foreground">{client.clientId}</dd>
          {client.redirectUris.length > 0 && (
            <>
              <dt>Return addresses</dt>
              <dd>
                <ul className="font-mono text-xs leading-5 text-foreground">
                  {client.redirectUris.map((address) => (
                    <li key={address} className="break-all">
                      {address}
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          )}
          {client.requestedBy !== null && (
            <>
              <dt>Requested by</dt>
              <dd className="text-foreground">{client.requestedBy.displayName}</dd>
            </>
          )}
        </dl>
      )}
      {error !== null && !confirming && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        icon={Trash2}
        title={`Remove ${client.name}?`}
        description={`Removes ${client.name} (${client.clientId}) and ends its ${connectionWords(client.grantCount)}, as listed.`}
        tone="destructive"
        risk="Everyone who uses it loses access at once, and it cannot be reinstated. To stop it for a while, suspend it instead."
        confirmLabel="Remove"
        loading={busy === "remove"}
        error={error}
        onConfirm={() =>
          run("remove", () => agentPolicyApi.removeClient(client), () => {
            setConfirming(false);
            onRemoved();
          })
        }
      />
    </li>
  );
}

/** Props of a titled group of programs. */
interface ClientGroupProperties {
  /** What the group holds. */
  title: string;
  /** Its programs. */
  clients: AgentClientDto[];
  /**
   * Called with a program as changed.
   *
   * @param changed - The program after the change.
   */
  onChanged: (changed: AgentClientDto) => void;
  /** Called once one is removed. */
  onRemoved: () => void;
}

/** A group of programs under its heading, or nothing when it is empty. */
function ClientGroup({ title, clients, onChanged, onRemoved }: ClientGroupProperties) {
  if (clients.length === 0) return null;
  return (
    <section className="space-y-2">
      <h4 className="font-semibold">{title}</h4>
      <ul className="space-y-2" aria-label={title}>
        {clients.map((client) => (
          <ClientRow key={client.id} client={client} onChanged={onChanged} onRemoved={onRemoved} />
        ))}
      </ul>
    </section>
  );
}

/** Says why the programs could not be loaded. */
function describeClientsFailure(error: unknown): string {
  return agentFailureMessage(error, "load the programs");
}

/**
 * The programs people may connect: how many wait for approval, the waiting ones first, then every other one, with
 * search, a state filter, paging and adding one by hand. The server lists removed ones only under their own filter.
 */
export function AgentClientsAdmin() {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<StateFilter>("");
  const [adding, setAdding] = useState(false);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const fetchClients = useCallback((cursor: string | null) => agentPolicyApi.clients(query, state, cursor), [query, state]);
  const { items: clients, hasMore, loading, error, showMore, reload, update } = usePagedList<AgentClientDto>(fetchClients, describeClientsFailure);

  const countPending = useCallback(async () => {
    try {
      setPendingCount(await agentPolicyApi.pendingClientCount());
    } catch {
      // The list below says what failed; without a count the heading just leaves it out.
      setPendingCount(null);
    }
  }, []);
  useEffect(() => {
    void countPending();
  }, [countPending]);

  function replace(changed: AgentClientDto) {
    update((current) => current.map((item) => (item.id === changed.id ? changed : item)));
    void countPending();
  }
  function refresh() {
    void reload();
    void countPending();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Programs people may connect
          {pendingCount !== null && pendingCount > 0 && <Badge>{pendingCount} waiting for approval</Badge>}
        </CardTitle>
        <CardDescription>
          The common programs come approved. Any other one waits here until you approve it. Restarts and upgrades keep what you decide.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-48 flex-1">
            <Input className="h-9" aria-label="Search programs" placeholder="Search programs" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
          <Select<StateFilter> aria-label="State" layout="hug" value={state} onChange={setState} options={STATE_OPTIONS} />
          <Button variant="outline" opens="dialog" onClick={() => setAdding(true)}>
            Add a program
          </Button>
        </div>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <ClientGroup title="Waiting for approval" clients={clients.filter((client) => client.state === "PENDING")} onChanged={replace} onRemoved={refresh} />
        <ClientGroup
          title="Approved and suspended"
          clients={clients.filter((client) => client.state === "APPROVED" || client.state === "SUSPENDED")}
          onChanged={replace}
          onRemoved={refresh}
        />
        <ClientGroup title="Removed" clients={clients.filter((client) => client.state === "REMOVED")} onChanged={replace} onRemoved={refresh} />
        {loading && <p className="text-sm text-muted-foreground">Loading the programs…</p>}
        {!loading && clients.length === 0 && error === null && (
          <p className="text-sm text-muted-foreground">{query === "" && state === "" ? "No program is registered." : "No program matches."}</p>
        )}
        {hasMore && (
          <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
            Show more programs
          </Button>
        )}
        {adding && <AddAgentClientDialog onClose={() => setAdding(false)} onAdded={refresh} />}
      </CardContent>
    </Card>
  );
}
