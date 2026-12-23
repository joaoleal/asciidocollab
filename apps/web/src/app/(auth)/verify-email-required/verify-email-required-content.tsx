"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { adminApi } from "@/lib/api";
import { navigateTo } from "@/lib/navigate";

/** Props of the email-confirmation prompt. */
interface VerifyEmailRequiredContentProperties {
  /** An agent authorization request to go back to once the address is confirmed, or null. */
  agentAuthorization: string | null;
}

/**
 * Asks a signed-in person to confirm their email address, with a resend button. When an agent's
 * authorization request brought them here, it says so and offers to continue to that request, which is
 * loaded in full because it is served by the API, not this app.
 */
export function VerifyEmailRequiredContent({ agentAuthorization }: VerifyEmailRequiredContentProperties) {
  const [message, setMessage] = useState<string | null>(null);

  async function handleResend() {
    try {
      await adminApi.resendVerification();
      setMessage("Verification email sent. Please check your inbox.");
    } catch {
      setMessage("Failed to resend. Please try again later.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Verify your email</CardTitle>
        <CardDescription>
          {agentAuthorization === null
            ? "You need to verify your email address before accessing the application."
            : "An agent asked to work in your projects. Confirm your email address first, then continue to its request."}{" "}
          Check your inbox for a verification email.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button onClick={handleResend} variant="outline">
            Resend verification email
          </Button>
          {agentAuthorization !== null && (
            <Button
              tooltip="Once you have confirmed your email address"
              onClick={() => navigateTo(agentAuthorization)}
            >
              Continue to the agent&apos;s request
            </Button>
          )}
        </div>
        {message && (
          <p className="text-sm text-muted-foreground">{message}</p>
        )}
      </CardContent>
    </Card>
  );
}
