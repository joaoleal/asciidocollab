/** How a tool shows after fitting: with its name, as its icon only, or moved into More tools. */
export type FitState = 'named' | 'bare' | 'more';

/** One tool as the fitting sees it: its ranks and its two measured widths. */
export interface FitItem {
  /** Stable key, the key of the result. */
  id: string;
  /** Names drop lowest rank first, a whole rank at a time; without one the tool never shows its name. */
  nameRank?: number;
  /** Tools move into More lowest rank first; without one the tool never moves. */
  keepRank?: number;
  /** Width in px with its name. */
  named: number;
  /** Width in px as its icon only. */
  bare: number;
}

/** The room and spacing the fitting works with. */
export interface FitOptions {
  /** Width in px the row has. */
  available: number;
  /** Lines of tools: one, or two with each group split into two lines. */
  rows: 1 | 2;
  /** Px between two tools of a group. */
  gap: number;
  /** Px between two groups, separator included. */
  groupGap: number;
  /** Width in px of the More tools button, added when anything moved into it. */
  moreWidth: number;
}

const sum = (values: readonly number[], gap: number): number =>
  values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) + gap * (values.length - 1);

/**
 * Where a group of tools splits into two lines so that the wider line is as narrow as it can be.
 *
 * @param widths - The tools' widths, in order.
 * @param gap - Px between two tools.
 * @returns How many tools go on the first line; all of them when there is only one.
 */
export function lineCut(widths: readonly number[], gap: number): number {
  if (widths.length < 2) return widths.length;
  let best = 1;
  let bestWidth = Number.POSITIVE_INFINITY;
  for (let cut = 1; cut < widths.length; cut++) {
    const wider = Math.max(sum(widths.slice(0, cut), gap), sum(widths.slice(cut), gap));
    if (wider < bestWidth) {
      best = cut;
      bestWidth = wider;
    }
  }
  return best;
}

function rowWidth(groups: readonly (readonly FitItem[])[], states: ReadonlyMap<string, FitState>, options: FitOptions): number {
  const widths: number[] = [];
  for (const group of groups) {
    const shown = group.filter((item) => states.get(item.id) !== 'more').map((item) => (states.get(item.id) === 'named' ? item.named : item.bare));
    if (shown.length === 0) continue;
    if (options.rows === 1) {
      widths.push(sum(shown, options.gap));
    } else {
      const cut = lineCut(shown, options.gap);
      widths.push(Math.max(sum(shown.slice(0, cut), options.gap), sum(shown.slice(cut), options.gap)));
    }
  }
  if ([...states.values()].includes('more')) widths.push(options.moreWidth);
  return sum(widths, options.groupGap);
}

/**
 * Fits a row of grouped tools into the available width: first names drop, lowest rank first and a whole rank at a
 * time, then tools move into More tools, lowest keep rank first, then names come back, highest rank first, while they
 * still fit.
 *
 * @param groups - The row's groups of tools, left to right.
 * @param options - Available width, line count and spacing.
 * @returns How each tool shows, by id.
 */
export function fitRibbon(groups: readonly (readonly FitItem[])[], options: FitOptions): Map<string, FitState> {
  const items = groups.flat();
  const states = new Map<string, FitState>(items.map((item) => [item.id, item.nameRank === undefined ? 'bare' : 'named']));
  const over = () => rowWidth(groups, states, options) > options.available;
  const ranksOf = (filter: (item: FitItem) => boolean) =>
    [...new Set(items.filter(filter).map((item) => item.nameRank ?? 0))];

  for (const rank of ranksOf((item) => item.nameRank !== undefined).toSorted((a, b) => a - b)) {
    if (!over()) break;
    for (const item of items) if (item.nameRank === rank) states.set(item.id, 'bare');
  }

  const movable = items.filter((item) => item.keepRank !== undefined).toSorted((a, b) => (a.keepRank ?? 0) - (b.keepRank ?? 0));
  for (const item of movable) {
    if (!over()) break;
    states.set(item.id, 'more');
  }

  const unnamed = (item: FitItem) => item.nameRank !== undefined && states.get(item.id) === 'bare';
  for (const rank of ranksOf(unnamed).toSorted((a, b) => b - a)) {
    const returning = items.filter((item) => unnamed(item) && item.nameRank === rank);
    for (const item of returning) states.set(item.id, 'named');
    if (over()) {
      for (const item of returning) states.set(item.id, 'bare');
      break;
    }
  }
  return states;
}
