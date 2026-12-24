import { AgentRequest } from "@/components/agents/agent-request";
import { Logo } from "@/components/logo";
import { requireVerifiedSession } from "@/lib/auth";

/** The program the page is about, from the query the authorization server redirected with. */
interface AgentRequestPageProperties {
  /** Query parameters; `client_id` is what the program sent. A repeated one names no program. */
  searchParams: Promise<{ client_id?: string | string[] }>;
}

/**
 * Where a person lands whose program is not allowed on this server: it says why, and lets them ask an administrator.
 * Signing in or confirming an email address first leads back here.
 */
export default async function AgentRequestPage({ searchParams }: AgentRequestPageProperties) {
  const { client_id: given } = await searchParams;
  const clientId = typeof given === "string" && given !== "" ? given : null;
  await requireVerifiedSession(clientId === null ? "/agent-request" : `/agent-request?client_id=${encodeURIComponent(clientId)}`);
  return (
    <main className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <div className="flex justify-center">
          <Logo href="/dashboard" iconSize={38} />
        </div>
        {clientId === null ? (
          <p role="alert" className="text-sm text-destructive">
            This page needs a program. Start the connection again from the program.
          </p>
        ) : (
          <AgentRequest clientId={clientId} />
        )}
      </div>
    </main>
  );
}
