"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agentsApi } from "@/lib/api/agents";
import { ApiError } from "@/lib/api/transport";
import { ConsentForm } from "./consent-form";

/** Props of the device-code entry. */
interface DeviceCodeEntryProperties {
  /** A code to prefill, from the agent's complete verification link. */
  initialCode: string;
  /** `approved` or `denied` after a decision; null before. */
  status: string | null;
}

/**
 * Explains why a code was refused.
 *
 * @param error - What the check threw.
 * @returns The message, naming the lockout when too many codes were wrong.
 */
function refusalMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return "Too many wrong codes. Wait a few minutes before trying again.";
  }
  if (error instanceof ApiError && error.status === 400) return "That code is not valid, or it has expired.";
  return "The code could not be checked. Try again.";
}

/**
 * The device-code page: the person types the code their agent shows, and then decides on the consent
 * form for that agent. After the decision the page says what happened.
 */
export function DeviceCodeEntry({ initialCode, status }: DeviceCodeEntryProperties) {
  const [code, setCode] = useState(initialCode);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  if (status === "approved" || status === "denied") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{status === "approved" ? "The agent is connected" : "The agent was denied"}</CardTitle>
          <CardDescription>
            {status === "approved" ? "Return to your agent: it can continue now." : "Nothing was shared. You can close this page."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (requestId !== null) return <ConsentForm requestId={requestId} />;

  async function check(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setChecking(true);
    try {
      const verified = await agentsApi.verifyDeviceCode(code.trim());
      setRequestId(verified.requestId);
    } catch (error_) {
      setError(refusalMessage(error_));
    } finally {
      setChecking(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect an agent</CardTitle>
        <CardDescription>Type the code your agent shows you.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={check} aria-label="Device code" className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="device-code">Code</Label>
            <Input
              id="device-code"
              value={code}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(event) => setCode(event.target.value)}
            />
          </div>
          {error !== null && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" layout="fill" busy={checking} disabledReason={code.trim() === "" ? "Type the code first" : null}>
            Continue
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
