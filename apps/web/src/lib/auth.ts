import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { API_BASE_URL } from '@/lib/api/base-url';

/** Minimal session data returned by /auth/me. */
export interface SessionData {
  /** The authenticated user's ID. */
  userId: string;
}

/** Full profile data returned by /auth/me. */
export interface ProfileData {
  /** Unique identifier of the authenticated user. */
  userId: string;
  /** Display name of the authenticated user. */
  displayName: string;
  /** Email address of the authenticated user. */
  email: string;
  /** Whether the user has administrator privileges. */
  isAdmin: boolean;
  /** Whether the user has verified their email address. */
  emailVerified: boolean;
  /** DiceBear avatar style key, or null for the default. */
  avatarKey: string | null;
  /** UI theme preference: 'light', 'dark', or 'system'. */
  appTheme: string;
}

/** The browser's cookies as one header, to ask the API on its behalf. */
async function cookieHeader(): Promise<string> {
  const cookieStore = await cookies();
  return cookieStore
    .getAll()
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ');
}

/**
 * Fetches /auth/me and parses the JSON body, forwarding the browser's session cookies.
 * Memoized with React.cache() so layout and page share a single HTTP round-trip per render.
 * For use in Next.js Server Components only.
 */
const fetchMeData = cache(async (): Promise<ProfileData | null> => {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: { Cookie: await cookieHeader() },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  }
});

/**
 * Returns the current session by forwarding the browser's cookies to the API.
 * For use in Next.js Server Components only.
 */
export async function getSession(): Promise<SessionData | null> {
  const profile = await fetchMeData();
  if (!profile) return null;
  return { userId: profile.userId };
}

/**
 * Returns the full user profile by forwarding the browser's cookies to the API.
 * For use in Next.js Server Components only.
 */
export async function getProfile(): Promise<ProfileData | null> {
  return fetchMeData();
}

/** How far a visitor has signed in; an API that cannot say counts as signed out. */
async function signInState(): Promise<'signed-out' | 'unverified' | 'verified'> {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/session-status`, {
      headers: { Cookie: await cookieHeader() },
      cache: 'no-store',
    });
    if (!response.ok) return 'signed-out';
    const status: { authenticated: boolean; emailVerified?: boolean } = await response.json();
    if (!status.authenticated) return 'signed-out';
    return status.emailVerified === true ? 'verified' : 'unverified';
  } catch {
    return 'signed-out';
  }
}

/**
 * Lets only a signed-in person with a confirmed email address see a page. Anybody else is sent to sign in
 * or to confirm the address first, and back afterwards. For use in Next.js Server Components only.
 *
 * @param back - The page's own address, to come back to.
 * @returns Once the visitor may see the page.
 */
export async function requireVerifiedSession(back: string): Promise<void> {
  const state = await signInState();
  if (state === 'verified') return;
  redirect(`${state === 'unverified' ? '/verify-email-required' : '/login'}?redirect=${encodeURIComponent(back)}`);
}
