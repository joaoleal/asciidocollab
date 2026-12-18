import * as Y from 'yjs';
import type { Logger } from 'pino';
import {
  withUnixLineEndings,
  type LineBreakRecoveryStore,
  type ProjectId,
  type ReviewComment,
  type ReviewCommentRepository,
  type YjsStateId,
} from '@asciidocollab/domain';
import { packRelativePositionPair, unpackRelativePositionPair } from '@asciidocollab/shared';
import {
  applyLineBreakRepair,
  assessLineBreakDamage,
  assessLostWindowsLineBreaks,
  type LineBreakAssessment,
  type LineBreakRepair,
} from './line-break-damage.js';
import { lineBreaksSettled, markLineBreaksSettled, settleLineEndings } from './line-endings.js';
import { lineNumberAt } from './extensions/review-anchor-hints.js';
import type { DocumentByYjsStateLookup } from './server.js';

/** The Y.Text name the CodeMirror binding uses for document content. */
const CODEMIRROR_TEXT = 'codemirror';

/** A review anchor to place again once the line breaks are settled, with where its passage was meant to start. */
interface AnchorToRealign {
  readonly item: ReviewComment;
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  /** Where the editor that made the anchor put its start, counting a Windows line break as one character. */
  readonly meant: number;
}

/** What {@link LineBreakCorrections} needs. */
export interface LineBreakCorrectionsOptions {
  /** Where the copy of a document is kept before anything in it is corrected. */
  readonly recoveryStore: LineBreakRecoveryStore;
  /** Finds the document behind a room, whose id scopes its review items. */
  readonly documentRepo: DocumentByYjsStateLookup;
  /** The review items whose anchors are placed again; left out where there are none. */
  readonly reviewCommentRepo?: ReviewCommentRepository;
  /** Where a review anchor that could not be placed again is reported. */
  readonly logger: Logger;
  /** The clock a kept copy is stamped with. */
  readonly now?: () => Date;
}

/** Resolves a packed relative position's start against `document`, or null when it no longer resolves. */
function resolveStart(relativePos: Uint8Array, document: Y.Doc): number | null {
  const unpacked = unpackRelativePositionPair(relativePos);
  if (!unpacked) return null;
  try {
    return Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(unpacked.start), document)?.index ?? null;
  } catch {
    return null;
  }
}

/** Every index at which `exact` occurs in `text`. */
function occurrences(text: string, exact: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(exact); at !== -1; at = text.indexOf(exact, at + 1)) found.push(at);
  return found;
}

/**
 * Where an anchor's passage is in the settled text: among the places its quote occurs, the ones its
 * context still surrounds, and of those the one nearest to where the editor put it. Null when the
 * quote is gone, or two places are equally near; then the anchor stays as it is.
 */
function placeOf(text: string, anchor: AnchorToRealign): number | null {
  const all = occurrences(text, anchor.exact);
  const inContext = all.filter(
    (at) => text.slice(0, at).endsWith(anchor.prefix) && text.slice(at + anchor.exact.length).startsWith(anchor.suffix),
  );
  const candidates = inContext.length > 0 ? inContext : all;
  const ranked = candidates.toSorted((left, right) => Math.abs(left - anchor.meant) - Math.abs(right - anchor.meant));
  const [nearest, next] = ranked;
  if (nearest === undefined) return null;
  if (next !== undefined && Math.abs(next - anchor.meant) === Math.abs(nearest - anchor.meant)) return null;
  return nearest;
}

/** The text a repair leaves, read off the text before it. */
function repairedText(text: string, repair: LineBreakRepair): string {
  const without = text.slice(0, repair.from) + text.slice(repair.from + repair.text.length);
  return without.slice(0, repair.to) + repair.text + without.slice(repair.to);
}

/**
 * Brings a document saved with Windows line breaks to `\n` alone, and corrects what the editors of that
 * time did wrong in it.
 *
 * Those editors counted a Windows line break as one character and the shared text as two, so text typed
 * after one landed too early, and review anchors were attached too early, by one character per line
 * break before them. A copy of the document is kept before anything in it changes. Text is moved back
 * only where the saved state proves where it was typed ({@link assessLineBreakDamage}); every other file
 * that may hold misplaced text is kept as `may-be-affected`, for a person to compare and restore. Review
 * anchors, open and resolved, are placed again from the quote their editor took, which was right.
 */
export class LineBreakCorrections {
  private readonly now: () => Date;

  /** @param options - The stores, repositories and logger the corrections use. */
  constructor(private readonly options: LineBreakCorrectionsOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Corrects a document just loaded from its saved state, when it holds carriage returns. One that an
   * earlier server saved without any is looked at once for signs that editors deleted every Windows
   * line break in it, and kept as `may-be-affected` when it shows them; a copy kept before is never
   * replaced that way.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's shared state.
   * @param document - The document as it was saved.
   * @returns Whether it changed; it must then be saved before anybody sees it.
   * @throws {Error} When the copy cannot be kept; then nothing in the document has changed.
   */
  async settle(projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc): Promise<boolean> {
    const asSaved = document.getText(CODEMIRROR_TEXT).toString();
    if (!asSaved.includes('\r')) return this.checkOnce(projectId, yjsStateId, document, asSaved);
    const assessment = assessLineBreakDamage(document);
    await this.keepCopy(projectId, yjsStateId, asSaved, assessment);
    const anchors = await this.anchorsToRealign(projectId, yjsStateId, document);
    if (assessment.kind === 'repairable') applyLineBreakRepair(document, assessment.repair);
    settleLineEndings(document);
    await this.realign(anchors, document);
    return true;
  }

  /** Looks once at a document an earlier server saved without carriage returns; see {@link settle}. */
  private async checkOnce(projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc, asSaved: string): Promise<boolean> {
    if (lineBreaksSettled(document)) return false;
    const assessment = assessLostWindowsLineBreaks(document);
    if (assessment.kind !== 'intact' && !(await this.options.recoveryStore.load(projectId, yjsStateId))) {
      await this.keepCopy(projectId, yjsStateId, asSaved, assessment);
    }
    markLineBreaksSettled(document);
    return true;
  }

  private async keepCopy(projectId: ProjectId, yjsStateId: YjsStateId, asSaved: string, assessment: LineBreakAssessment): Promise<void> {
    if (assessment.kind === 'intact') return;
    await this.options.recoveryStore.save(projectId, yjsStateId, {
      verdict: assessment.kind === 'repairable' ? 'repaired' : 'may-be-affected',
      recordedAt: this.now(),
      asSaved: withUnixLineEndings(asSaved),
      firstOpened: assessment.firstOpened === null ? null : withUnixLineEndings(assessment.firstOpened),
      repaired: assessment.kind === 'repairable' ? withUnixLineEndings(repairedText(asSaved, assessment.repair)) : null,
      replaced: null,
      reviewedAt: null,
    });
  }

  private async anchorsToRealign(projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc): Promise<AnchorToRealign[]> {
    const { reviewCommentRepo, documentRepo, logger } = this.options;
    if (!reviewCommentRepo) return [];
    try {
      const record = await documentRepo.findByYjsStateId(yjsStateId);
      if (!record) return [];
      const items = await reviewCommentRepo.listByDocument(projectId, record.id, { includeResolved: true });
      const anchors: AnchorToRealign[] = [];
      for (const item of items) {
        const relativePos = item.anchor?.relPos;
        const quote = item.anchor?.quote;
        if (!relativePos || !quote) continue;
        // The editor applied its own position to the shared text unchanged, so the index the anchor
        // resolves to now, before the line breaks change, is the position the editor meant.
        const meant = resolveStart(relativePos, document);
        if (meant !== null) anchors.push({ item, ...quote, meant });
      }
      return anchors;
    } catch (error) {
      logger.warn({ err: error, yjsStateId: yjsStateId.value }, 'Could not read the review anchors to place again after correcting line breaks');
      return [];
    }
  }

  private async realign(anchors: readonly AnchorToRealign[], document: Y.Doc): Promise<void> {
    const { reviewCommentRepo, logger } = this.options;
    if (!reviewCommentRepo) return;
    const shared = document.getText(CODEMIRROR_TEXT);
    const text = shared.toString();
    for (const anchor of anchors) {
      const place = placeOf(text, anchor);
      const relativePos = anchor.item.anchor?.relPos;
      if (place === null || !relativePos || resolveStart(relativePos, document) === place) continue;
      const packed = packRelativePositionPair(
        Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(shared, place)),
        Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(shared, place + anchor.exact.length)),
      );
      try {
        anchor.item.realignAnchor(packed, lineNumberAt(text, place));
        await reviewCommentRepo.update(anchor.item);
      } catch (error) {
        logger.warn({ err: error, reviewCommentId: anchor.item.id.value }, 'Could not place a review anchor again after correcting line breaks');
      }
    }
  }
}
