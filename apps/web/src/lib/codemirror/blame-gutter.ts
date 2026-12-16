/**
 * Per-line authorship ("blame") gutter extension for the live CodeMirror 6 editor. Each line's
 * marker shows a resolved author label and a compact authored-at date, with the full
 * author/date/hash/commit-message as a native hover tooltip.
 *
 * The blame data arrives out-of-band (fetched when the toolbar toggle turns blame on, refetched on
 * a file switch), so it lives in {@link blameLinesField} — a StateField replaced wholesale by
 * {@link setBlameLinesEffect} — and the gutter reads its per-line info from there. This mirrors the
 * review-decorations layer, which likewise refreshes from a custom effect rather than a document
 * edit.
 *
 * What blame CANNOT do is sit still while the document moves underneath it. The map is keyed by line
 * number and the gutter looks a line up by its CURRENT number, so an edit that adds or removes a line
 * re-points every marker below it at somebody else's commit — a wrong author, a wrong date, a wrong
 * hash, shown with the same confidence as a right one and never corrected for the rest of the
 * session. So {@link blameLinesField} carries the map ACROSS each document change rather than through
 * it, keeping every entry attached to the text it was read from — see that field for the rules.
 */
import { StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { GutterMarker, gutter } from '@codemirror/view';

/** Whether a blame line's author is known — a tokenized style, never a literal color. */
export interface BlameAuthorStyle {
  /** Tailwind classes for the line's text color/style, built from design tokens only. */
  className: string;
}

/**
 * Maps whether a blame line's author resolved to a known project member to its style. Kept
 * JSX-free and pure so it is directly unit-testable (including for the no-hardcoded-color rule)
 * independent of the gutter marker that applies it.
 */
export function blameAuthorStyle(hasAuthor: boolean): BlameAuthorStyle {
  return hasAuthor ? { className: 'text-foreground' } : { className: 'text-muted-foreground italic' };
}

/**
 * Reduces an ISO 8601 timestamp to its compact calendar-date portion (`YYYY-MM-DD`) for the
 * gutter's per-line date label — deterministic (no locale/timezone-dependent formatting) and still
 * recognizably ISO 8601. Returns an empty string for an unparseable input.
 */
export function formatBlameDate(authoredAt: string): string {
  const match = /^\d{4}-\d{2}-\d{2}/.exec(authoredAt);
  return match ? match[0] : '';
}

/**
 * The commit a blamed line came from, with what opening it needs: the commit view's header, and
 * the line to reveal there — its text is the reliable key, since the commit's version of the file
 * may number it differently than the file does now.
 */
export interface BlameCommitReference {
  /** The commit's full hash. */
  hash: string;
  /** The commit's subject line. */
  message: string;
  /** ISO 8601 authoring time. */
  authoredAt: string;
  /** The author name git recorded. */
  authorName: string;
  /** The author's platform user id, when the commit maps to one. */
  authorUserId?: string;
  /** The line's 1-based number in the file when blame was read. */
  lineNumber: number;
  /** The line's text when blame was read. */
  lineText: string;
}

/** One line's resolved blame info, as shown by its gutter marker. */
export interface BlameLineInfo {
  /** The resolved author's display name, or a neutral fallback label. */
  authorLabel: string;
  /** Whether `authorLabel` names an actual resolved project member. */
  hasAuthor: boolean;
  /** The line's compact authored-at date label (see {@link formatBlameDate}). */
  dateLabel: string;
  /** The subject/summary line of the commit that last touched this line (may be empty). */
  message: string;
  /** Full author + date + short hash + commit message, shown as the marker's hover tooltip. */
  tooltip: string;
  /** The commit the line came from; when present the marker opens it on click. */
  commit?: BlameCommitReference;
}

/**
 * What the gutter calls to open a blamed line's commit — installed by the host editor, which owns
 * the commit view.
 */
export type BlameCommitOpener = (commit: BlameCommitReference) => void;

/** Installs (or, with `null`, removes) the function the gutter opens a clicked line's commit with. */
export const setBlameCommitOpenerEffect = StateEffect.define<BlameCommitOpener | null>();

/** Holds the installed commit opener, if any. */
const blameCommitOpenerField = StateField.define<BlameCommitOpener | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setBlameCommitOpenerEffect)) next = effect.value;
    }
    return next;
  },
});

/** The per-line blame info the gutter renders, keyed by 1-based line number; null when blame is off. */
export type BlameLines = Map<number, BlameLineInfo> | null;

/**
 * Out-of-band effect replacing the full per-line blame map (a fresh fetch when blame is toggled on
 * or the open file changes). `null` clears it — the gutter then renders no markers.
 */
export const setBlameLinesEffect = StateEffect.define<BlameLines>();

/**
 * Carries a blame map across one transaction's document changes, so each line's recorded authorship
 * stays attached to the TEXT it was read from rather than to a line number the edit has since handed
 * to somebody else. Every entry survives on one condition — that the same text still exists as a
 * whole line — and is filed under the number that line now has:
 *
 * - Untouched text keeps its author and moves with the edit. Inserting a line at the top pushes the
 *   whole map down by one instead of re-pointing every marker at the commit above it.
 * - Text the edit rewrote loses its entry, and the gutter renders nothing for it. The recorded commit
 *   is no longer who wrote what is there, and no author is the only honest answer left; the previous
 *   one is simply wrong. It comes back on the next fetch (a file switch, or toggling blame off and
 *   on) — until then the cell stays blank.
 *
 * The two-stage test is what makes that hold at line boundaries, where the interesting cases live.
 * Lines the change did not come near are mapped straight across. For the rest, the old line's ends
 * are mapped so that text inserted AT either boundary falls outside them (`assoc` 1 then -1), and the
 * entry is kept only if the result is exactly one whole line reading exactly what it read before —
 * which is true for the line below a deletion, and false for a line someone typed into the front of,
 * even though a plain range overlap cannot tell those two apart.
 */
function carryBlameLinesThroughChanges(lines: Map<number, BlameLineInfo>, tr: Transaction): BlameLines {
  const previousDocument = tr.startState.doc;
  const editedRanges: Array<{ from: number; to: number }> = [];
  tr.changes.iterChanges((fromA, toA) => {
    editedRanges.push({ from: fromA, to: toA });
  });

  const carried = new Map<number, BlameLineInfo>();
  for (const [lineNumber, info] of lines) {
    if (lineNumber < 1 || lineNumber > previousDocument.lines) continue;
    const line = previousDocument.line(lineNumber);

    // Nowhere near a change (endpoints included), so its text cannot have moved on: only its number
    // has. This is the path all but a handful of lines take on any one edit, and it does no string
    // work — the whole map is reconciled per keystroke, so the common case has to stay cheap.
    const touchable = editedRanges.some((range) => range.from <= line.to && range.to >= line.from);
    if (!touchable) {
      carried.set(tr.newDoc.lineAt(tr.changes.mapPos(line.from, 1)).number, info);
      continue;
    }

    const from = tr.changes.mapPos(line.from, 1);
    const to = tr.changes.mapPos(line.to, -1);
    if (to < from) continue;
    const movedTo = tr.newDoc.lineAt(from);
    if (movedTo.from !== from || movedTo.to !== to || movedTo.text !== line.text) continue;
    carried.set(movedTo.number, info);
  }
  return carried;
}

/**
 * StateField holding the current per-line blame map (or `null` when blame is off). A fresh map from
 * {@link setBlameLinesEffect} replaces it wholesale; a document edit carries the existing one across
 * via {@link carryBlameLinesThroughChanges}, which moves untouched lines with their text and drops
 * edited ones. The gutter reads each line's info from here, so a dropped line simply renders no
 * marker until the next fetch supplies one.
 */
export const blameLinesField = StateField.define<BlameLines>({
  create() {
    return null;
  },
  update(value, tr) {
    let next = value;
    // Before anything else: the map on hand describes the document as it was, so reconcile it with
    // this transaction's edits. An effect below then overrides the result outright — a map arriving
    // with the transaction was fetched for the new text and needs no reconciling.
    if (tr.docChanged && next) next = carryBlameLinesThroughChanges(next, tr);
    for (const effect of tr.effects) {
      if (effect.is(setBlameLinesEffect)) next = effect.value;
    }
    return next;
  },
});

/** Builds the tooltip string for one blame line: author · date · short hash · message. */
export function blameTooltip(authorLabel: string, dateLabel: string, hash: string, message: string): string {
  const parts = [authorLabel, dateLabel, hash.slice(0, 7)];
  if (message.length > 0) parts.push(message);
  return parts.join(' · ');
}

/** Renders one blame gutter cell: a truncated author label and a compact date, both tokenized. */
class BlameGutterMarker extends GutterMarker {
  constructor(private readonly info: BlameLineInfo) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return (
      other instanceof BlameGutterMarker &&
      other.info.authorLabel === this.info.authorLabel &&
      other.info.dateLabel === this.info.dateLabel &&
      other.info.tooltip === this.info.tooltip &&
      other.info.commit?.hash === this.info.commit?.hash
    );
  }

  override toDOM(): Node {
    const wrapper = document.createElement('span');
    wrapper.className = `flex items-center gap-1.5 px-1.5 text-xs ${blameAuthorStyle(this.info.hasAuthor).className}`;
    wrapper.title = this.info.tooltip;
    if (this.info.commit) {
      // Opened by the gutter's mousedown handler; marked as a link so it reads as one.
      wrapper.setAttribute('role', 'button');
      wrapper.setAttribute('aria-label', `Open commit ${this.info.commit.hash.slice(0, 7)} by ${this.info.authorLabel}`);
      wrapper.classList.add('cursor-pointer', 'hover:underline');
    }

    const author = document.createElement('span');
    author.className = 'max-w-[8rem] truncate';
    author.textContent = this.info.authorLabel;

    const date = document.createElement('span');
    date.className = 'shrink-0 text-muted-foreground';
    date.textContent = this.info.dateLabel;

    wrapper.append(author, date);
    return wrapper;
  }
}

/**
 * Builds the blame gutter extension. It reads each line's info from {@link blameLinesField} (register
 * that field alongside this extension), so a line with no blame — or all lines while the field is
 * `null` — renders no marker. Rebuilds its markers whenever {@link setBlameLinesEffect} replaces the
 * map, and whenever a document edit reshuffles it.
 */
export function blameGutter(): Extension {
  return gutter({
    class: 'cm-blame-gutter',
    lineMarker: (view, line) => {
      const lines = view.state.field(blameLinesField, false);
      if (!lines) return null;
      const lineNumber = view.state.doc.lineAt(line.from).number;
      const info = lines.get(lineNumber);
      return info ? new BlameGutterMarker(info) : null;
    },
    domEventHandlers: {
      // Opening a blamed line's commit: the marker carries it, the host editor supplies the opener.
      mousedown: (view, line) => {
        const info = view.state.field(blameLinesField, false)?.get(view.state.doc.lineAt(line.from).number);
        const open = view.state.field(blameCommitOpenerField, false);
        if (!info?.commit || !open) return false;
        open(info.commit);
        return true;
      },
    },
    // The map arrives out-of-band via setBlameLinesEffect, so rebuild the markers when it lands. A
    // document edit rebuilds them too, and not merely because the text moved: the field reconciles
    // the map against that edit, so which lines carry a marker at all has just changed.
    lineMarkerChange: (update) =>
      update.docChanged ||
      update.transactions.some((tr) => tr.effects.some((effect) => effect.is(setBlameLinesEffect))),
  });
}

/** Convenience: the field + gutter as one extension, for hosts that always want both together. */
export function blameExtension(): Extension {
  return [blameLinesField, blameCommitOpenerField, blameGutter()];
}
