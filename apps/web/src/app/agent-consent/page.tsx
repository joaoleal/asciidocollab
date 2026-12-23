import { ConsentForm } from "@/components/agents/consent-form";
import { Logo } from "@/components/logo";
import { requireVerifiedSession } from "@/lib/auth";

/** The consent request the page decides, from the query the authorization server redirected with. */
interface AgentConsentPageProperties {
  /** Query parameters; `requestId` names the consent request. */
  searchParams: Promise<{ requestId?: string }>;
}

/**
 * Where a person decides what an agent may do, after the authorization server sends them here. A
 * signed-out visitor signs in first and comes back, and so does one who has yet to confirm their email address.
 */
export default async function AgentConsentPage({ searchParams }: AgentConsentPageProperties) {
  const { requestId } = await searchParams;
  await requireVerifiedSession(requestId === undefined ? "/agent-consent" : `/agent-consent?requestId=${encodeURIComponent(requestId)}`);
  return (
    <main className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <div className="flex justify-center">
          <Logo href="/dashboard" iconSize={38} />
        </div>
        {requestId === undefined || requestId === "" ? (
          <p role="alert" className="text-sm text-destructive">
            This page needs a consent request. Start again from your agent.
          </p>
        ) : (
          <ConsentForm requestId={requestId} />
        )}
      </div>
    </main>
  );
}
