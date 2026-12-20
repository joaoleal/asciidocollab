import { redirect } from "next/navigation";
import { ConsentForm } from "@/components/agents/consent-form";
import { Logo } from "@/components/logo";
import { getSession } from "@/lib/auth";

/** The consent request the page decides, from the query the authorization server redirected with. */
interface AgentConsentPageProperties {
  /** Query parameters; `requestId` names the consent request. */
  searchParams: Promise<{ requestId?: string }>;
}

/**
 * Where a person decides what an agent may do, after the authorization server sends them here. A
 * signed-out visitor signs in first and comes back.
 */
export default async function AgentConsentPage({ searchParams }: AgentConsentPageProperties) {
  const { requestId } = await searchParams;
  const session = await getSession();
  if (session === null) {
    const back = requestId === undefined ? "/agent-consent" : `/agent-consent?requestId=${encodeURIComponent(requestId)}`;
    redirect(`/login?redirect=${encodeURIComponent(back)}`);
  }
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
