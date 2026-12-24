"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bot, ClipboardCheck, Unplug } from "lucide-react";
import type { ActiveProjectAgentDto } from "@asciidocollab/shared";
import { AgentBadge } from "@/components/agents/agent-badge";
import { agentActivityWords } from "@/components/agents/agent-activity-words";
import { POLICY_MODE_SHORT } from "@/components/agents/agent-policy-words";
import { ReviewQueueButton } from "@/components/agents/review-queue-count";
import { ReviewQueueDialog } from "@/components/agents/review-queue-dialog";
import { AnchoredPanel } from "@/components/ui/anchored-panel";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import type { ActiveAgentsState } from "@/hooks/use-active-agents";
import { useProjectAgentPolicyMode, type KnownPolicyMode } from "@/hooks/use-project-agent-policy-mode";
import { useReviewQueueTotal, type ReviewQueueTotal } from "@/hooks/use-review-queue-total";
import { agentPolicyApi } from "@/lib/api/agent-policy";
import { agentsApi } from "@/lib/api/agents";

/** Props of the project header's part about agents. */
interface ProjectAgentsProperties {
  /** The project the agents work in. */
  projectId: string;
  /** The agents active now, from `useActiveAgents`. */
  state: ActiveAgentsState;
  /** Whether the viewer may change the project's settings. */
  canManage: boolean;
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

/** What agents may do here, in a sentence. */
const POLICY_SENTENCE: Readonly<Record<KnownPolicyMode, string>> = {
  DISABLED: "Agents are off in this project",
  SUGGEST_ONLY: "Agents may read, and suggest changes",
  ALLOWED: "Agents may read and edit this project",
  unknown: "What agents may do here could not be read",
};

/**
 * The button's accessible name: the policy, and how many agents are active.
 *
 * @param mode - The policy, or null while it is read.
 * @param active - The number of active agents, or null when it is not known.
 * @returns Such as "Agents: suggest only, 1 active".
 */
function buttonName(mode: KnownPolicyMode | null, active: number | null): string {
  let policy = "reading the policy";
  if (mode === "unknown") policy = "policy unknown";
  else if (mode !== null) policy = POLICY_MODE_SHORT[mode];
  if (active === null) return `Agents: ${policy}, active agents unknown`;
  return active === 0 ? `Agents: ${policy}` : `Agents: ${policy}, ${active} active`;
}

/**
 * Says what waits for review, in a sentence.
 *
 * @param total - The count.
 * @returns The sentence the panel shows.
 */
function waitingWords(total: ReviewQueueTotal): string {
  if (total === null) return "Counting what waits for review";
  if (total === "unknown") return "What waits for review could not be counted";
  return total === 0 ? "Nothing waits for review" : `${total} waiting for review`;
}

/**
 * The project header's part about agents: one button that opens what agents may do here, which are active now and
 * what waits for review, and beside it, only while something waits, the way to it. Each active agent is named with
 * the member it acts for and what it is doing, with the actions the server allows the viewer (an owner disconnects;
 * the agent's own user pauses, resumes, disconnects and opens its activity). Agents connecting and disconnecting are
 * announced politely; focus never moves.
 */
export function ProjectAgents({ projectId, state, canManage }: ProjectAgentsProperties) {
  const mode = useProjectAgentPolicyMode(projectId);
  const waiting = useReviewQueueTotal(projectId);
  const [reviewing, setReviewing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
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

  /** Closes the panel, which is drawn above everything, and leaves the focus where the dialog will return it. */
  function leavePanel(): void {
    button.current?.focus();
    setOpen(false);
  }

  const count = agents.length;
  const unknown = status === "error";

  return (
    <>
      <span aria-live="polite" className="sr-only" data-testid="agent-announcements">
        {announcement}
      </span>
      <Button
        ref={button}
        size="toolbar"
        variant="outline"
        opens="panel"
        icon={<Bot />}
        aria-label={buttonName(mode, unknown ? null : count)}
        aria-expanded={open}
        tooltip="What AI agents may do here, and what they are doing"
        onClick={() => setOpen((shown) => !shown)}
        data-testid="project-agents-button"
      >
        <span className="flex items-center gap-1.5">
          {mode === "DISABLED" ? "Agents off" : "Agents"}
          {count > 0 && (
            <>
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[hsl(var(--success))]" />
              {count}
            </>
          )}
          {unknown && " ?"}
        </span>
      </Button>
      <ReviewQueueButton total={waiting} size="toolbar" onOpen={() => setReviewing(true)} />
      {reviewing && <ReviewQueueDialog projectId={projectId} onClose={() => setReviewing(false)} />}
      {open && (
        <AnchoredPanel anchor={button} label="AI agents in this project" onClose={() => setOpen(false)} data-testid="project-agents-panel">
          <section className="space-y-1 border-b p-3">
            <p className="font-medium">{mode === null ? "Reading what agents may do here" : POLICY_SENTENCE[mode]}</p>
            <p className="text-muted-foreground">
              {canManage ? (
                <Link href={`/dashboard/projects/${encodeURIComponent(projectId)}/settings?section=agents`} className="underline underline-offset-2">
                  Change in the project settings
                </Link>
              ) : (
                "An owner of the project can change this."
              )}
            </p>
          </section>
          <section className="space-y-2 border-b p-3">
            <h3 className="text-xs font-medium text-muted-foreground">Active now</h3>
            {error !== null && !confirming && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {unknown && <p className="text-muted-foreground">The active agents could not be read.</p>}
            {!unknown && count === 0 && <p className="text-muted-foreground">No agent is active in this project now.</p>}
            {count > 0 && (
              <ul className="space-y-3">
                {agents.map((agent) => (
                  <li key={agent.grantId} className="space-y-1.5">
                    <AgentBadge agentName={agent.agentName} userName={agent.userName} />
                    <p className="break-words text-muted-foreground">{agentActivityWords(agent)}</p>
                    {agent.allowedActions.length > 0 && (
                      <div className="flex flex-wrap gap-2">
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
                              leavePanel();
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
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="flex items-center gap-2 p-3">
            <ClipboardCheck aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{waitingWords(waiting)}</span>
            {waiting !== null && waiting !== 0 && (
              <Button
                size="compact"
                variant="outline"
                opens="dialog"
                onClick={() => {
                  leavePanel();
                  setReviewing(true);
                }}
              >
                Review
              </Button>
            )}
          </section>
        </AnchoredPanel>
      )}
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
