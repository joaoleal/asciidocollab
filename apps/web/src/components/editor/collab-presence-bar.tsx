'use client';

import { useCollabPresence, type AwarenessLike, type ParticipantPresence } from '@/hooks/use-collab-presence';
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
 * Shows the other collaborators currently in the document: one chip per
 * distinct user with their DiceBear avatar, plus a count. A collaborator stays
 * for a few seconds after leaving, so a dropped connection does not flicker.
 * Renders nothing when alone or off the collab path.
 */
export function CollabPresenceBar({ awareness }: CollabPresenceBarProperties) {
  const shown = useLingeringParticipants(useCollabPresence(awareness));
  const staying = shown.filter((entry) => !entry.leaving).length;

  if (shown.length === 0) return null;

  return (
    <div
      data-testid="collab-presence-bar"
      className="flex items-center gap-1.5 px-2 py-1 border-b text-muted-foreground"
    >
      {/* Keyed by user, not by connection, so a collaborator who reconnects keeps the same chip. */}
      {shown.map(({ participant, leaving }) => (
        <ParticipantChip key={participant.userId} participant={participant} leaving={leaving} />
      ))}
      {/* While the last collaborator fades out, nobody is left to count. */}
      {staying > 0 && (
        <span data-testid="collab-presence-count" className="ml-1 text-xs tabular-nums">
          {staying}
        </span>
      )}
    </div>
  );
}
