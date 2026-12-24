'use client';

import { useState } from 'react';
import { useCollabPresence, type AwarenessLike, type ParticipantPresence } from '@/hooks/use-collab-presence';
import { useAgentsAtWork } from '@/hooks/use-agents-at-work';
import { activityWords } from '@/components/agents/agent-activity-words';
import { AgentBadge } from '@/components/agents/agent-badge';
import { ParticipantAvatar } from '@/components/collab/participant-avatar';
import { useLingeringParticipants } from '@/hooks/use-lingering-participants';
import { cn } from '@/lib/utilities';

interface CollabPresenceBarProperties {
  /** The provider awareness, or null on the legacy/offline path. */
  awareness: AwarenessLike | null;
}

/**
 * A single participant chip: the collaborator's DiceBear avatar plus name. It fades in when it first
 * appears and fades out as it leaves; it never moves or scales.
 */
function ParticipantChip({ participant, leaving }: { participant: ParticipantPresence; leaving: boolean }) {
  return (
    <span
      data-testid="collab-presence-participant"
      data-leaving={leaving || undefined}
      className={cn(
        'flex items-center gap-1.5 rounded-full bg-muted/60 pl-0.5 pr-2 py-0.5 text-xs',
        leaving ? 'animate-fade-out' : 'animate-fade-in',
      )}
      title={participant.name}
      aria-hidden={leaving || undefined}
    >
      <ParticipantAvatar participant={participant} size={20} />
      <span>{participant.name}</span>
    </span>
  );
}

/**
 * A number that changes whenever `awareness` is a different object, that is, a different document's room.
 *
 * @param awareness - The current room's awareness.
 * @returns A key for the room.
 */
function useRoomKey(awareness: AwarenessLike | null): number {
  const [room, setRoom] = useState({ awareness, key: 0 });
  // Adjusting state while rendering: React renders again at once with the new key, before committing.
  if (room.awareness !== awareness) setRoom({ awareness, key: room.key + 1 });
  return room.awareness === awareness ? room.key : room.key + 1;
}

/**
 * Shows the other collaborators currently in the document: one chip per
 * distinct user with their DiceBear avatar, one badge per agent at work, plus a
 * count. A collaborator stays for a few seconds after leaving, so a dropped
 * connection does not flicker. Renders nothing when alone or off the collab path.
 * Opening another document starts afresh: nobody from the previous one lingers,
 * as if they had just left.
 */
export function CollabPresenceBar({ awareness }: CollabPresenceBarProperties) {
  return <RoomPresence key={useRoomKey(awareness)} awareness={awareness} />;
}

/** The presence of one room; it is mounted anew for each room, so nothing carries over. */
function RoomPresence({ awareness }: CollabPresenceBarProperties) {
  const shown = useLingeringParticipants(useCollabPresence(awareness));
  // An agent with several edit sessions here is one agent; its latest says what it does.
  const agents = new Map(useAgentsAtWork(awareness).map((agent) => [JSON.stringify([agent.user.agentName, agent.user.onBehalfOf]), agent]));
  const present = shown.filter((entry) => !entry.leaving).length + agents.size;

  if (shown.length + agents.size === 0) return null;

  return (
    <div
      data-testid="collab-presence-bar"
      className="flex items-center gap-1.5 px-2 py-1 border-b text-muted-foreground"
    >
      {/* Keyed by user, not by connection, so a collaborator who reconnects keeps the same chip. */}
      {shown.map(({ participant, leaving }) => (
        <ParticipantChip key={participant.userId} participant={participant} leaving={leaving} />
      ))}
      {[...agents].map(([key, { user, activity }]) => (
        <AgentBadge key={key} agentName={user.agentName} userName={user.onBehalfOf} doing={activityWords(activity)} />
      ))}
      {/* While the last collaborator fades out, nobody is left to count. */}
      {present > 0 && (
        <span data-testid="collab-presence-count" className="ml-1 text-xs tabular-nums">
          {present}
        </span>
      )}
    </div>
  );
}
