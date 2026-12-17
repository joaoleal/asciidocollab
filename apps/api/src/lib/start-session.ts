import type { FastifyRequest } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import '../types/session';

/** What a sign-in was decided on, as read from the stored user. */
export interface SignInEvidence {
  /** The user who is signing in. */
  userId: string;
  /** Whether the email address of the user was verified. */
  emailVerified: boolean;
  /** Whether the user had administrator rights. */
  isAdmin: boolean;
  /** The stored password hash, or null for an account that signs in through an identity provider. */
  passwordHash: string | null;
}

/**
 * Signs the browser of this request in. Every way of signing in creates its session here.
 *
 * Deciding on a sign-in takes time, and meanwhile the password can be reset, administrator rights taken away
 * or the user removed. Each of those changes the user first and ends the sessions after. So the session is
 * stored first and the user read again after that: an ending that ran before the session was stored shows in
 * the user, and one that runs later finds the session. A stored session that was ended is never stored again
 * when the request finishes.
 *
 * @param request - The request that signs in.
 * @param evidence - What the sign-in was decided on.
 * @returns True when the user is signed in, false when the user changed in the meantime and is not.
 * @throws {Error} When the session cannot be stored although the user is still the same.
 */
export async function startSession(request: FastifyRequest, evidence: SignInEvidence): Promise<boolean> {
  const { session } = request;
  session.userId = evidence.userId;
  session.emailVerified = evidence.emailVerified;
  session.isAdmin = evidence.isAdmin;

  let storeError: unknown;
  try {
    await session.save();
  } catch (error) {
    // Storing a session for a user who was just removed fails. Whether that is why shows below.
    storeError = error;
  }

  const user = await request.server.repos.user.findById(UserId.create(evidence.userId));
  if (!user || user.passwordHash !== evidence.passwordHash || user.isAdmin !== evidence.isAdmin) {
    await session.destroy();
    return false;
  }
  if (storeError !== undefined) throw storeError;
  return true;
}
