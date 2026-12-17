'use client';

/**
 * One gutter between two of the conflict resolver's panes: a ribbon per merge region joining the
 * region on the left to the same region on the right (meld- and IntelliJ-style), in the region's
 * conflict colour, plus — for each conflict still undecided — an arrow button that takes the outer
 * pane's text for it. React renders the shapes once per change of the regions; their geometry is
 * written straight onto the elements by the resolver's per-frame redraw (`drawConnectorGutter`), so
 * scrolling never re-renders anything.
 */
import type { Ref } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { MERGE_TONES } from '@/lib/codemirror/merge-resolution';
import { rangeSpan, ribbonPath, type ConnectorPane } from '@/lib/codemirror/merge-connectors';
import type { TextRange } from '@/lib/git/three-way-merge';

/** What a gutter needs to know about one merge region. */
export interface ConnectorHunk {
  /** The region's index among the merge's hunks. */
  index: number;
  /** Its conflict's 1-based number, or null for a change that merged on its own. */
  conflictNumber: number | null;
  /** Its colour (an index into `MERGE_TONES`), or null for a change that merged on its own. */
  tone: number | null;
  /** Whether it is the region the toolbar acts on. */
  active: boolean;
  /** Whether it is a conflict still waiting for a decision — the only kind with arrow buttons. */
  unresolved: boolean;
}

/** Which gutter: between ours and the result (`left`), or between the result and theirs (`right`). */
export type ConnectorGutterSide = 'left' | 'right';

/** Props for {@link MergeConnectorGutter}. */
export interface MergeConnectorGutterProperties {
  /** Which gutter this is; the arrows point from its outer pane into the result. */
  side: ConnectorGutterSide;
  /** Every merge region, in document order. */
  hunks: readonly ConnectorHunk[];
  /** The outer pane's short name ("yours", "incoming"), for the arrow buttons' names. */
  sideName: string;
  /** The outer pane's full heading, for the arrow buttons' tooltips. */
  sideHeading: string;
  /** The gutter's root element, measured by the redraw. */
  containerRef: Ref<HTMLDivElement>;
  /**
   * Aims the toolbar at a region, when its ribbon is clicked.
   *
   * @param index - The region's index.
   */
  onActivate: (index: number) => void;
  /**
   * Takes the outer pane's text for a conflict, when its arrow is clicked.
   *
   * @param index - The region's index.
   */
  onTake: (index: number) => void;
}

/** A tone's fill and outline, straight from its theme token. */
function toneStyle(tone: number | null, active: boolean): { fill: string; stroke: string; strokeWidth: number } {
  const token = tone === null ? '--info' : MERGE_TONES[tone];
  return {
    fill: `hsl(var(${token}) / ${active ? 0.38 : 0.16})`,
    stroke: `hsl(var(${token}) / ${active ? 1 : 0.55})`,
    strokeWidth: active ? 1.5 : 1,
  };
}

/** Width of an arrow button, in px; the gutter is a little wider. */
const ARROW_SIZE = 20;

/**
 * Draws one gutter's ribbons and arrows between two panes.
 *
 * @param props - The side, the regions and the actions.
 * @returns The gutter element: an SVG of ribbons under absolutely placed arrow buttons.
 */
export function MergeConnectorGutter({
  side,
  hunks,
  sideName,
  sideHeading,
  containerRef,
  onActivate,
  onTake,
}: MergeConnectorGutterProperties) {
  const Arrow = side === 'left' ? ArrowRight : ArrowLeft;
  const pane = side === 'left' ? 'left' : 'right';
  return (
    <div ref={containerRef} data-testid={`merge-connectors-${side}`} className="relative min-h-0 overflow-hidden">
      <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
        {hunks.map((hunk) => (
          <path
            key={hunk.index}
            data-hunk={hunk.index}
            data-active={hunk.active ? 'true' : 'false'}
            className={`merge-connector merge-connector-tone-${hunk.tone ?? 'none'} cursor-pointer`}
            style={toneStyle(hunk.tone, hunk.active)}
            onClick={() => onActivate(hunk.index)}
          />
        ))}
      </svg>
      {hunks
        .filter((hunk) => hunk.unresolved && hunk.conflictNumber !== null)
        .map((hunk) => (
          <button
            key={hunk.index}
            type="button"
            data-hunk-action={hunk.index}
            aria-label={`Use ${sideName} for conflict ${hunk.conflictNumber}`}
            title={`Use ${sideHeading} (${pane} pane) for conflict ${hunk.conflictNumber}`}
            className={`absolute top-0 flex items-center justify-center rounded-full border bg-background text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              side === 'left' ? 'left-0.5' : 'right-0.5'
            }`}
            style={{ width: ARROW_SIZE, height: ARROW_SIZE, borderColor: toneStyle(hunk.tone, true).stroke }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onTake(hunk.index)}
          >
            <Arrow className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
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
  for (const button of gutter.querySelectorAll<HTMLElement>('[data-hunk-action]')) {
    const span = spanOf(Number(button.dataset.hunkAction));
    const outer = span ? (side === 'left' ? span.left : span.right) : null;
    button.style.visibility = outer ? 'visible' : 'hidden';
    if (outer) button.style.transform = `translateY(${Math.round(Math.max(0, outer.top + 1))}px)`;
  }
}
