'use client';

/** One consequence of a git action: a short title sentence and an optional line of detail. */
export interface ConsequencePoint {
  /** Stable key for the list. */
  key: string;
  /** One plain sentence saying what happens — for example, that uncommitted changes come along. */
  title: string;
  /** One or two short sentences of detail; omitted when the title says it all. */
  detail?: string;
}

/** Props for {@link ConsequencePoints}. */
export interface ConsequencePointsProperties {
  /** The list's accessible name, e.g. "What happens when you switch". */
  label: string;
  /** The consequences, most important first. */
  points: readonly ConsequencePoint[];
}

/**
 * What a git action is about to do, as scannable points rather than one dense paragraph: each point
 * leads with a short title sentence in bold and keeps any detail to a line beneath it. Shared by the
 * branch-switch and pull warnings so both read the same way.
 *
 * @param props - The list's name and its points.
 * @returns The list.
 */
export function ConsequencePoints({ label, points }: ConsequencePointsProperties) {
  return (
    <ul aria-label={label} className="space-y-2 text-sm">
      {points.map((point) => (
        <li key={point.key} className="flex gap-2">
          <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />
          <span className="min-w-0">
            <strong className="font-medium text-foreground">{point.title}</strong>
            {point.detail !== undefined && ' '}
            {point.detail !== undefined && <span className="block text-muted-foreground">{point.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
