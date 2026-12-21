"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, Unplug } from "lucide-react";
import type { ActiveProjectAgentDto } from "@asciidocollab/shared";
import { AgentBadge } from "@/components/agents/agent-badge";
import { agentActivityWords } from "@/components/agents/agent-activity-words";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import type { ActiveAgentsState } from "@/hooks/use-active-agents";
import { agentPolicyApi } from "@/lib/api/agent-policy";
import { agentsApi } from "@/lib/api/agents";

/** Props of the project header's agent list. */
interface ProjectAgentListProperties {
  /** The project the agents work in. */
  projectId: string;
  /** The agents active now, from `useActiveAgents`. */
  state: ActiveAgentsState;
}

/** An action a row offers, with the words its button and its failure use. */
type RowAction = "pause" | "resume" | "disconnect";

/** The verb each action's failure message uses. */
const VERB: Readonly<Record<RowAction, string>> = { pause: "pause", resume: "resume", disconnect: "disconnect" };

/**
 * Names an agent the way every indicator does.
 *
 * @param agent - Whose names are joined.
 * @returns "<agent> for <user>".
 */
function nameOf(agent: Pick<ActiveProjectAgentDto, "agentName" | "userName">): string {
  return `${agent.agentName} for ${agent.userName}`;
}

/**
 * Sends one row action to the server.
 *
 * @param projectId - The project, for a disconnection.
 * @param grantId - The agent's grant.
 * @param action - What to do.
 * @returns Once done; throws when the server refused or could not be reached.
 */
async function run(projectId: string, grantId: string, action: RowAction): Promise<void> {
  if (action === "disconnect") {
    await agentPolicyApi.disconnect(projectId, grantId);
    return;
  }
  await agentsApi.changeGrant(grantId, action);
}

/**
 * Builds the polite announcement for the agents that connected or disconnected between two lists.
 *
 * @param before - The agents shown before.
 * @param after - The agents shown now.
 * @returns The sentence, or the empty string when nobody came or went.
 */
function arrivalsAndDepartures(before: readonly ActiveProjectAgentDto[], after: readonly ActiveProjectAgentDto[]): string {
  const came = after.filter((agent) => !before.some((other) => other.grantId === agent.grantId));
  const went = before.filter((agent) => !after.some((other) => other.grantId === agent.grantId));
  return [
    ...came.map((agent) => `AI agent ${nameOf(agent)} connected.`),
    ...went.map((agent) => `AI agent ${nameOf(agent)} disconnected.`),
  ].join(" ");
}

/**
 * The project header's "N agents active": opens the list of the agents active now, each named with the
 * member it acts for and what it is doing, with the actions the server allows the viewer (an owner
 * disconnects; the agent's own user pauses, resumes, disconnects and opens its activity). Agents
 * connecting and disconnecting are announced politely; focus never moves.
 *
 * @param props - The project and the active agents.
 * @returns The button, its list and the announcement region.
 */
export function ProjectAgentList({ projectId, state }: ProjectAgentListProperties) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The agent whose disconnection waits for confirmation, kept after closing so the dialog can animate out.
  const [disconnecting, setDisconnecting] = useState<ActiveProjectAgentDto | null>(null);
  const [confirming, setConfirming] = useState(false);
  const shown = useRef<ActiveProjectAgentDto[] | null>(null);
  const { agents, status, reload } = state;

  // The first list read is what the page opened with; only later changes are announced. A failed read
  // says nothing about who left.
  useEffect(() => {
    if (status !== "ready") return;
    if (shown.current !== null) {
      const sentence = arrivalsAndDepartures(shown.current, agents);
      if (sentence !== "") setAnnouncement(sentence);
    }
    shown.current = agents;
  }, [agents, status]);

  async function act(agent: ActiveProjectAgentDto, action: RowAction): Promise<boolean> {
    setBusy(`${agent.grantId}:${action}`);
    setError(null);
    try {
      await run(projectId, agent.grantId, action);
      return true;
    } catch {
      setError(`Could not ${VERB[action]} ${nameOf(agent)}. Try again.`);
      return false;
    } finally {
      setBusy(null);
      reload();
    }
  }

  async function confirmDisconnect(): Promise<void> {
    if (disconnecting === null) return;
    if (await act(disconnecting, "disconnect")) setConfirming(false);
  }

  const count = agents.length;
  const label = `${count} ${count === 1 ? "agent" : "agents"} active`;

  return (
    <>
      <span aria-live="polite" className="sr-only" data-testid="agent-announcements">
        {announcement}
      </span>
      {status === "error" && <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">Active agents unknown</span>}
      {count > 0 && (
        <Button
          size="toolbar"
          variant="outline"
          opens="dialog"
          icon={<Bot />}
          tooltip="See the AI agents working in this project now"
          onClick={() => setOpen(true)}
          data-testid="project-agent-list-button"
        >
          {label}
        </Button>
      )}
      <AppDialog
        open={open}
        onOpenChange={setOpen}
        icon={Bot}
        title="AI agents active now"
        description="Agents that made a request in the last 10 minutes or are listening for changes, with the member each acts for."
        dismissal="escape-or-outside"
        error={confirming ? null : error}
        footer={
          <Button size="form" variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
        }
        data-testid="project-agent-list"
      >
        {count === 0 ? (
          <p className="text-sm text-muted-foreground">No agent is active in this project now.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {agents.map((agent) => (
              <li key={agent.grantId} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                <AgentBadge agentName={agent.agentName} userName={agent.userName} />
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{agentActivityWords(agent)}</span>
                {agent.allowedActions.includes("pause") && (
                  <Button size="compact" variant="outline" busy={busy === `${agent.grantId}:pause`} onClick={() => void act(agent, "pause")}>
                    Pause
                  </Button>
                )}
                {agent.allowedActions.includes("resume") && (
                  <Button size="compact" variant="outline" busy={busy === `${agent.grantId}:resume`} onClick={() => void act(agent, "resume")}>
                    Resume
                  </Button>
                )}
                {agent.allowedActions.includes("disconnect") && (
                  <Button
                    size="compact"
                    variant="outline"
                    opens="dialog"
                    onClick={() => {
                      setError(null);
                      setDisconnecting(agent);
                      setConfirming(true);
                    }}
                  >
                    Disconnect
                  </Button>
                )}
                {agent.allowedActions.includes("activity") && (
                  <Button asChild size="compact" variant="ghost">
                    <Link href="/dashboard/account?section=agents">Activity</Link>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </AppDialog>
      {disconnecting !== null && (
        <ConfirmationDialog
          open={confirming}
          onOpenChange={setConfirming}
          icon={Unplug}
          title={`Disconnect ${disconnecting.agentName} from this project?`}
          description={`${nameOf(disconnecting)} loses access to this project at once; its other projects stay.`}
          tone="destructive"
          risk="Connecting it to this project again needs a new consent."
          confirmLabel="Disconnect"
          loading={busy === `${disconnecting.grantId}:disconnect`}
          error={error}
          onConfirm={() => void confirmDisconnect()}
        />
      )}
    </>
  );
}
