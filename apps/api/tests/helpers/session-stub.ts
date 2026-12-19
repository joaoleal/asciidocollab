import type { FastifyRequest } from 'fastify';

/** The step names `startSession` is expected to leave behind, in the order they happened. */
export type SessionStep = 'regenerate' | 'save' | 'destroy' | 'end previous';

/** What the session of a stubbed request holds once somebody is signed in. */
export interface StubbedSession {
  /** The signed-in user. */
  userId?: string;
  /** Whether the session says the email address is verified. */
  emailVerified?: boolean;
}

/**
 * Gives a request a session that a sign-in can replace, without a session plugin.
 *
 * @param request - The request to give the session to.
 * @param signedIn - The object that becomes the session once it is regenerated.
 * @param onStep - Told about each thing done to the session; may throw to make that step fail.
 */
export function stubSession(
  request: FastifyRequest,
  signedIn: StubbedSession,
  onStep: (step: SessionStep) => void = () => {},
): void {
  const replacement = Object.assign(signedIn, {
    sessionId: 'new-session',
    save: async () => onStep('save'),
    destroy: async () => onStep('destroy'),
  });
  const session = {
    sessionId: 'previous-session',
    regenerate: async () => {
      onStep('regenerate');
      Object.assign(request, { session: replacement });
    },
  };
  const sessionStore = {
    destroy: (sessionId: string, callback: (error?: unknown) => void) => {
      if (sessionId !== session.sessionId) throw new Error(`Ended ${sessionId} instead of the previous session`);
      try {
        onStep('end previous');
        callback();
      } catch (error) {
        callback(error);
      }
    },
  };
  Object.defineProperty(request, 'sessionStore', { value: sessionStore });
  Object.assign(request, { session });
}
