import { DeviceCodeEntry } from "@/components/agents/device-code-entry";
import { Logo } from "@/components/logo";
import { requireVerifiedSession } from "@/lib/auth";

/** Query of the device page: a code to prefill, or the outcome of a decision. */
interface DevicePageProperties {
  /** `user_code` prefills the code; `status` shows the outcome after a decision. */
  searchParams: Promise<{ user_code?: string; status?: string }>;
}

/**
 * Where a person types the code an agent shows them, then decides on the consent form for that agent.
 */
export default async function DevicePage({ searchParams }: DevicePageProperties) {
  const { user_code: userCode, status } = await searchParams;
  await requireVerifiedSession(userCode === undefined ? "/device" : `/device?user_code=${encodeURIComponent(userCode)}`);
  return (
    <main className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <div className="flex justify-center">
          <Logo href="/dashboard" iconSize={38} />
        </div>
        <DeviceCodeEntry initialCode={userCode ?? ""} status={status ?? null} />
      </div>
    </main>
  );
}
