'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { ConfirmationDialog } from '@/components/confirmation-dialog';
import { authApi } from '@/lib/api';
import { abandonAllSessions, hasUnsentText } from '@/lib/collab/document-sessions';

/** Signing out from anywhere on the page. */
export interface SignOut {
  /** Signs out, after a question when that would lose typed text. */
  requestSignOut: () => void;
  /** The question; has to be rendered for it to be asked. */
  question: React.ReactNode;
}

/**
 * Signs the user out and goes to the sign-in page. Text the server has not received yet cannot be sent
 * afterwards and must not stay behind for the next person, so it is given up, but only once the user agrees.
 *
 * @returns The action and the question it may ask.
 */
export function useSignOut(): SignOut {
  const router = useRouter();
  const [asking, setAsking] = useState(false);

  const signOut = async () => {
    setAsking(false);
    abandonAllSessions();
    try {
      await authApi.logout();
    } catch {
      // Best effort: the sign-in page comes next either way.
    }
    router.push('/login');
  };

  return {
    requestSignOut: () => {
      if (hasUnsentText()) setAsking(true);
      else void signOut();
    },
    question: (
      <ConfirmationDialog
        open={asking}
        onOpenChange={setAsking}
        icon={LogOut}
        tone="warning"
        title="Sign out with unsaved text?"
        description="Some of what you typed has not reached the server yet."
        risk="It is lost when you sign out now."
        confirmLabel="Sign out anyway"
        cancelLabel="Stay signed in"
        onConfirm={signOut}
      />
    ),
  };
}
