'use client';

import { useEffect, useRef, useState } from 'react';
import type { ParticipantPresence } from '@/hooks/use-collab-presence';

/** How long a departed collaborator stays shown, in ms, so a dropped connection that comes back never flickers. */
export const PRESENCE_LINGER_MS = 5000;
/** How long the fade-out of a departed collaborator lasts, in ms; `--motion-exit` in CSS. */
export const PRESENCE_EXIT_MS = 80;

/** A collaborator to show, and whether their chip is fading out. */
export interface ShownParticipant {
  /** The collaborator, as last seen while present. */
  participant: ParticipantPresence;
  /** True during the fade-out after their linger ran out. */
  leaving: boolean;
}

/**
 * Holds on to a collaborator for a few seconds after they leave, then fades them out. Someone whose
 * connection drops and returns inside that window keeps their place and never animates. Chips keep
 * their order; newcomers join at the end.
 *
 * @param participants - The collaborators present now, one per user.
 * @param lingerMs - How long a departed collaborator stays.
 * @param exitMs - How long their fade-out lasts before they are removed.
 * @returns The collaborators to show.
 */
export function useLingeringParticipants(
  participants: readonly ParticipantPresence[],
  lingerMs = PRESENCE_LINGER_MS,
  exitMs = PRESENCE_EXIT_MS,
): ShownParticipant[] {
  const [shown, setShown] = useState<ShownParticipant[]>(() => participants.map((participant) => ({ participant, leaving: false })));
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const present = new Map(participants.map((participant) => [participant.userId, participant]));
    for (const userId of present.keys()) {
      const timer = timers.current.get(userId);
      if (timer !== undefined) {
        clearTimeout(timer);
        timers.current.delete(userId);
      }
    }
    setShown((previous) => {
      const kept = previous.map((entry) => {
        const now = present.get(entry.participant.userId);
        return now ? { participant: now, leaving: false } : entry;
      });
      const known = new Set(kept.map((entry) => entry.participant.userId));
      const joined = participants.filter((participant) => !known.has(participant.userId));
      return [...kept, ...joined.map((participant) => ({ participant, leaving: false }))];
    });
  }, [participants]);

  // Departures: start a countdown for anyone shown who is no longer present.
  useEffect(() => {
    const present = new Set(participants.map((participant) => participant.userId));
    for (const { participant } of shown) {
      const { userId } = participant;
      if (present.has(userId) || timers.current.has(userId)) continue;
      timers.current.set(userId, setTimeout(() => {
        setShown((previous) => previous.map((entry) => (entry.participant.userId === userId ? { ...entry, leaving: true } : entry)));
        timers.current.set(userId, setTimeout(() => {
          timers.current.delete(userId);
          setShown((previous) => previous.filter((entry) => entry.participant.userId !== userId));
        }, exitMs));
      }, lingerMs));
    }
  }, [participants, shown, lingerMs, exitMs]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
    };
  }, []);

  return shown;
}
