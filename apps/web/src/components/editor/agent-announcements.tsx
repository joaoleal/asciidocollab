'use client';

import { useEffect, useRef, useState } from 'react';
import type { AgentAwarenessState } from '@asciidocollab/shared';
import { useAgentsAtWork } from '@/hooks/use-agents-at-work';
import type { AwarenessLike } from '@/hooks/use-collab-presence';
import { nameInvisibleChars } from '@/lib/codemirror/invisible-char-marks';

/** Props of the announcements. */
interface AgentAnnouncementsProperties {
  /** The open document's awareness. */
  awareness: AwarenessLike;
  /** The open document, as agents' claims name it. */
  yjsStateId: string;
}

/** What is worth hearing about an agent. */
interface Known {
  readonly name: string;
  readonly claims: number;
}

function describe(agents: readonly AgentAwarenessState[], yjsStateId: string): Map<string, Known> {
  return new Map(
    agents.map(({ sessionId, user, claimedRanges }) => [
      sessionId,
      {
        name: `AI agent ${nameInvisibleChars(`${user.agentName} for ${user.onBehalfOf}`)}`,
        claims: claimedRanges.filter((claim) => claim.yjsStateId === yjsStateId).length,
      },
    ]),
  );
}

/** Says what changed between two moments, or nothing. */
function news(before: ReadonlyMap<string, Known>, now: ReadonlyMap<string, Known>): string {
  const said: string[] = [];
  for (const [sessionId, { name, claims }] of now) {
    const known = before.get(sessionId);
    if (claims > (known?.claims ?? 0)) said.push(`${name} marked a part of this file it works on. You can still edit it.`);
    else if (known === undefined) said.push(`${name} is working in this file.`);
  }
  for (const [sessionId, { name }] of before) {
    if (!now.has(sessionId)) said.push(`${name} left this file.`);
  }
  return said.join(' ');
}

/**
 * Tells people who do not see the editor's marks when an agent comes to the open file, claims a part of it
 * or leaves. It speaks when they pause, and stays silent about everything else an agent does.
 *
 * @param props - The open document and its awareness.
 * @returns A status only assistive technology notices.
 */
export function AgentAnnouncements({ awareness, yjsStateId }: AgentAnnouncementsProperties) {
  const agents = useAgentsAtWork(awareness);
  const known = useRef<ReadonlyMap<string, Known>>(new Map());
  const [message, setMessage] = useState('');

  useEffect(() => {
    const now = describe(agents, yjsStateId);
    const said = news(known.current, now);
    known.current = now;
    if (said !== '') setMessage(said);
  }, [agents, yjsStateId]);

  return (
    <div role="status" aria-live="polite" className="sr-only" data-testid="agent-announcements">
      {message}
    </div>
  );
}
