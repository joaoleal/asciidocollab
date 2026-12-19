'use client';

/**
 * The gutter between two panes that show two versions of one text, in every side-by-side diff and
 * between the conflict resolver's three panes: a ribbon per change joining the change on the left to
 * the same change on the right (meld- and IntelliJ-style). Between a file's two versions a ribbon runs
 * from the removed red to the added green; in the resolver it has its conflict's colour, and each
 * conflict still undecided gets an arrow button that takes the outer pane's text for it. React renders
 * the shapes once per change of the regions; their geometry is written straight onto the elements by a
 * per-frame redraw (`drawConnectorGutter`), so scrolling never re-renders anything.
 */
import { useId, type Ref } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { IconButton } from '@/components/ui/button';
import { DIFF_ADDED_TOKEN, DIFF_REMOVED_TOKEN } from '@/lib/codemirror/diff-theme';
import { MERGE_TONES } from '@/lib/codemirror/merge-resolution';
import { rangeSpan, ribbonPath, type ConnectorPane } from '@/lib/codemirror/merge-connectors';
import type { TextRange } from '@/lib/git/three-way-merge';

/**
 * A ribbon's colour: an index into `MERGE_TONES` for a conflict, null for a change that merged on its
 * own, or — between two versions of one file — what the change does.
 */
export type ConnectorTone = number | null | 'removed' | 'added' | 'changed';

/** What a gutter needs to know about one changed region. */
export interface ConnectorHunk {
  /** The region's index among the changes. */
  index: number;
  /** Its conflict's 1-based number, or null for a change that is not a conflict. */
  conflictNumber: number | null;
  /** See {@link ConnectorTone}. */
  tone: ConnectorTone;
  /** Whether it is the region the toolbar acts on. */
  active: boolean;
  /** Whether it is a conflict still waiting for a decision — the only kind with arrow buttons. */
  unresolved: boolean;
}

/** Which gutter: between ours and the result (`left`), or between the result and theirs (`right`). */
export type ConnectorGutterSide = 'left' | 'right';

/** What the arrow buttons take, and from which pane. */
export interface ConnectorTake {
  /** The outer pane's short name ("yours", "incoming"), for the arrow buttons' names. */
  sideName: string;
  /** The outer pane's full heading, for the arrow buttons' tooltips. */
  sideHeading: string;
  /**
   * Takes the outer pane's text for a conflict, when its arrow is clicked.
   *
   * @param index - The region's index.
   */
  onTake: (index: number) => void;
}

/** Props for {@link MergeConnectorGutter}. */
export interface MergeConnectorGutterProperties {
  /** Which gutter this is; the arrows point from its outer pane into the result. */
  side: ConnectorGutterSide;
  /** Every changed region, in document order. */
  hunks: readonly ConnectorHunk[];
  /** The arrow buttons of the conflict resolver; none in a plain diff. */
  take?: ConnectorTake;
  /** The gutter's root element, measured by the redraw. */
  containerRef: Ref<HTMLDivElement>;
  /**
   * Aims the toolbar at a region, when its ribbon is clicked.
   *
   * @param index - The region's index.
   */
  onActivate?: (index: number) => void;
}

/** The theme tokens at a ribbon's left and right end; the same one twice for a single colour. */
function toneTokens(tone: ConnectorTone): { left: string; right: string } {
  switch (tone) {
    case 'removed': {
      return { left: DIFF_REMOVED_TOKEN, right: DIFF_REMOVED_TOKEN };
    }
    case 'added': {
      return { left: DIFF_ADDED_TOKEN, right: DIFF_ADDED_TOKEN };
    }
    case 'changed': {
      return { left: DIFF_REMOVED_TOKEN, right: DIFF_ADDED_TOKEN };
    }
    default: {
      const token = tone === null ? '--info' : MERGE_TONES[tone];
      return { left: token, right: token };
    }
  }
}

/** How strongly a ribbon is filled and outlined: the active conflict stands out from the others. */
function strength(active: boolean): { fill: number; stroke: number; width: number } {
  return active ? { fill: 0.38, stroke: 1, width: 1.5 } : { fill: 0.2, stroke: 0.6, width: 1 };
}

/** A left-to-right fade between a ribbon's two colours. */
function Fade({ id, tokens, opacity }: { id: string; tokens: { left: string; right: string }; opacity: number }) {
  return (
    <linearGradient id={id}>
      <stop offset="0" style={{ stopColor: `hsl(var(${tokens.left}))`, stopOpacity: opacity }} />
      <stop offset="1" style={{ stopColor: `hsl(var(${tokens.right}))`, stopOpacity: opacity }} />
    </linearGradient>
  );
}

/** Width of every gutter, in px: a compact icon button and a little air. */
export const CONNECTOR_GUTTER_WIDTH = 28;

/**
 * Draws one gutter's ribbons, and its arrows where there is a side to take.
 *
 * @param props - The side, the regions and the actions.
 * @returns The gutter element: an SVG of ribbons under absolutely placed arrow buttons.
 */
export function MergeConnectorGutter({ side, hunks, take, containerRef, onActivate }: MergeConnectorGutterProperties) {
  const Arrow = side === 'left' ? ArrowRight : ArrowLeft;
  const fadeId = useId().replaceAll(':', '');
  return (
    <div
      ref={containerRef}
      data-testid={`merge-connectors-${side}`}
      style={{ width: CONNECTOR_GUTTER_WIDTH }}
      className="relative h-full min-h-0 overflow-hidden"
    >
      <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
        <defs>
          <Fade id={`${fadeId}-fill`} tokens={toneTokens('changed')} opacity={strength(false).fill} />
          <Fade id={`${fadeId}-stroke`} tokens={toneTokens('changed')} opacity={strength(false).stroke} />
        </defs>
        {hunks.map((hunk) => {
          const { left } = toneTokens(hunk.tone);
          const { fill, stroke, width } = strength(hunk.active);
          const fades = hunk.tone === 'changed';
          return (
            <path
              key={hunk.index}
              data-hunk={hunk.index}
              data-active={hunk.active ? 'true' : 'false'}
              className={`merge-connector merge-connector-tone-${hunk.tone ?? 'none'} ${onActivate ? 'cursor-pointer' : ''}`}
              style={{
                fill: fades ? `url(#${fadeId}-fill)` : `hsl(var(${left}) / ${fill})`,
                stroke: fades ? `url(#${fadeId}-stroke)` : `hsl(var(${left}) / ${stroke})`,
                strokeWidth: width,
              }}
              onClick={onActivate && (() => onActivate(hunk.index))}
            />
          );
        })}
      </svg>
      {take &&
        hunks
          .filter((hunk) => hunk.unresolved && hunk.conflictNumber !== null)
          .map((hunk) => (
            // Pressing an arrow must not take the cursor out of the result pane.
            <div
              key={hunk.index}
              data-hunk-action={hunk.index}
              className="absolute left-0.5 top-0"
              onMouseDown={(event) => event.preventDefault()}
            >
              <IconButton
                size="compact"
                variant="outline"
                icon={<Arrow />}
                label={`Use ${take.sideName} for conflict ${hunk.conflictNumber}`}
                tooltip={`Use ${take.sideHeading} (${side} pane) for conflict ${hunk.conflictNumber}`}
                onClick={() => take.onTake(hunk.index)}
              />
            </div>
          ))}
    </div>
  );
}

/** One region's place in the two panes a gutter joins. */
export interface ConnectorRegion {
  /** The region in the gutter's left pane. */
  left: TextRange;
  /** The region in the gutter's right pane. */
  right: TextRange;
}

/**
 * Writes the current geometry onto one gutter's ribbons and arrows: each ribbon joins its region in
 * the left pane to the same region in the right one, and each arrow sits level with the top of its
 * region in the outer pane. Regions wholly above or below the gutter are left undrawn.
 *
 * @param gutter - The gutter's root element.
 * @param side - Which gutter, deciding which pane is the outer one for the arrows.
 * @param leftPane - The pane on the gutter's left.
 * @param rightPane - The pane on the gutter's right.
 * @param regionAt - The region's two ranges, by hunk index (undefined for a stale index).
 */
export function drawConnectorGutter(
  gutter: HTMLElement,
  side: ConnectorGutterSide,
  leftPane: ConnectorPane,
  rightPane: ConnectorPane,
  regionAt: (index: number) => ConnectorRegion | undefined,
): void {
  const box = gutter.getBoundingClientRect();
  // Not laid out yet: there is nothing to measure, and every region would count as out of view.
  if (box.height === 0) return;
  const spans = new Map<number, { left: ReturnType<typeof rangeSpan>; right: ReturnType<typeof rangeSpan> } | null>();
  const spanOf = (index: number) => {
    if (!spans.has(index)) {
      const region = regionAt(index);
      if (region) {
        const left = rangeSpan(leftPane, region.left, box.top);
        const right = rangeSpan(rightPane, region.right, box.top);
        const above = left.bottom < 0 && right.bottom < 0;
        const below = left.top > box.height && right.top > box.height;
        spans.set(index, above || below ? null : { left, right });
      } else {
        spans.set(index, null);
      }
    }
    return spans.get(index) ?? null;
  };
  for (const path of gutter.querySelectorAll<SVGPathElement>('path[data-hunk]')) {
    const span = spanOf(Number(path.dataset.hunk));
    path.setAttribute('d', span ? ribbonPath(span.left, span.right, box.width) : '');
  }
  for (const arrow of gutter.querySelectorAll<HTMLElement>('[data-hunk-action]')) {
    const span = spanOf(Number(arrow.dataset.hunkAction));
    const outer = span ? (side === 'left' ? span.left : span.right) : null;
    arrow.style.visibility = outer ? 'visible' : 'hidden';
    if (outer) arrow.style.transform = `translateY(${Math.round(Math.max(0, outer.top + 1))}px)`;
  }
}
