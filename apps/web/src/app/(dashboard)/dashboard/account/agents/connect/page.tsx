import { ConnectAssistant } from "@/components/agents/connect-assistant";
import { BackButton } from "@/components/back-button";

/** The account's page that explains how to connect an AI assistant to this server. */
export default function ConnectAssistantPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center gap-3">
        <BackButton href="/dashboard/account?section=agents" label="Back to connected agents" />
        <h2 className="text-2xl font-bold tracking-tight">Connect an assistant</h2>
      </div>
      <ConnectAssistant />
    </div>
  );
}
