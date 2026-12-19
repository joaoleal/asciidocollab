"use client";

import { Button } from "@/components/ui/button";
import { useSignOut } from "@/hooks/use-sign-out";

/**
 * Nav bar button that calls logout and redirects to /login.
 */
export function SignOutButton() {
  const { requestSignOut, question } = useSignOut();

  return (
    <>
      <Button variant="outline" onClick={requestSignOut}>
        Sign Out
      </Button>
      {question}
    </>
  );
}
