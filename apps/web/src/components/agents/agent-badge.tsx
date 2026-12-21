import { Bot } from "lucide-react";
import { cn } from "@/lib/utilities";

/** Props of an agent badge. */
interface AgentBadgeProperties {
  /** The agent's registered name: untrusted, rendered as plain text. */
  agentName: string;
  /** The display name of the member the agent acts for. */
  userName: string;
  /** Extra classes for where the badge sits. */
  className?: string;
}

/**
 * Marks something as an AI agent's: "<agent> for <user>" in text, an agent icon and the agent colour,
 * so the colour is never the only signal. Screen readers hear "AI agent <agent> for <user>".
 *
 * @param props - The agent's and the member's names.
 * @returns An icon beside the two names.
 */
export function AgentBadge({ agentName, userName, className }: AgentBadgeProperties) {
  const label = `${agentName} for ${userName}`;
  return (
    <span
      role="img"
      aria-label={`AI agent ${label}`}
      data-testid="agent-badge"
      className={cn(
        "inline-flex min-w-0 items-center gap-1 rounded-full border border-[hsl(var(--agent))] bg-[hsl(var(--agent-bg))] px-2 py-0.5 text-xs font-medium text-[hsl(var(--agent))]",
        className,
      )}
    >
      <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}
