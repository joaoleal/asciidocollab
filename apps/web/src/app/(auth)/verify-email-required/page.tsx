import { isAgentAuthorizationPath } from "@/lib/redirect";
import { VerifyEmailRequiredContent } from "./verify-email-required-content";

/** Route segment props for the email-confirmation page. */
interface VerifyEmailRequiredPageProperties {
  /** Next.js async search params; `redirect` names an agent authorization request to go back to. */
  searchParams: Promise<{ redirect?: string | string[] }>;
}

/**
 * Page shown to a signed-in person whose email is not yet verified. An agent authorization request that
 * sent them here is kept, so they can continue to it once they have confirmed; any other address is dropped.
 */
export default async function VerifyEmailRequiredPage({ searchParams }: VerifyEmailRequiredPageProperties) {
  const { redirect } = await searchParams;
  const agentAuthorization = typeof redirect === "string" && isAgentAuthorizationPath(redirect) ? redirect : null;
  return <VerifyEmailRequiredContent agentAuthorization={agentAuthorization} />;
}
