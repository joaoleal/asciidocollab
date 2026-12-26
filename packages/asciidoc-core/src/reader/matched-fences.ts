import { readsLine, type Reading } from './read-structure';
import type { FencedBlock, Place } from './structure';

/** A fence with the block it opens or closes. */
interface MatchedFence {
  readonly place: Place;
  readonly block: FencedBlock;
  readonly isOpening: boolean;
  /** Where it is read: the includes that lead to its file, and then its own place. */
  readonly path: readonly number[];
  /** Tells it from the others, and is the same in another reading. */
  readonly key: string;
}

/** A fence that a block can be blamed on. */
export interface Culprit {
  /** Where it stands. */
  readonly place: Place;
  /** The line that closes a block it opens. */
  readonly terminator: string;
}

/** Tells the files that are included from each other, and the times one of them is. */
const inclusionOf = (file: string, repeat = 0): string => `${file}\t${repeat}`;

/** Whether what one path leads to is read before what the other leads to. */
function isBefore(one: readonly number[], other: readonly number[]): boolean {
  const index = one.findIndex((part, position) => part !== other[position]);
  return index === -1 ? one.length < other.length : (one[index] ?? 0) < (other[index] ?? -1);
}

/** For each time a reading includes a file, the path to it. */
function pathsToFiles({ events }: Reading): ReadonlyMap<string, readonly number[]> {
  const paths = new Map<string, readonly number[]>();
  for (const event of events) {
    if (event.type !== 'include' || event.file === null) continue;
    const { file, repeat, place } = event;
    paths.set(inclusionOf(file, repeat), [...(paths.get(inclusionOf(place.file, place.repeat)) ?? []), place.from]);
  }
  return paths;
}

/** The fences of a reading in the order they are read, each with the block it is part of. */
export class MatchedFences {
  private readonly fences: readonly MatchedFence[];
  private readonly byKey: ReadonlyMap<string, MatchedFence>;
  private readonly paths: ReadonlyMap<string, readonly number[]>;
  /** The paths to the files, as text. */
  private readonly inclusions: ReadonlySet<string>;

  /**
   * Puts them in order.
   *
   * @param reading - Where the blocks are.
   */
  constructor(private readonly reading: Reading) {
    this.paths = pathsToFiles(reading);
    this.inclusions = new Set(['', ...[...this.paths.values()].map((path) => path.join('/'))]);
    this.fences = reading.blocks
      .flatMap((block) => [this.fenceAt(block.opening, block, true), ...(block.closing === null ? [] : [this.fenceAt(block.closing, block, false)])])
      .toSorted((one, other) => (isBefore(one.path, other.path) ? -1 : 1));
    this.byKey = new Map(this.fences.map((fence) => [fence.key, fence]));
  }

  /**
   * The fences that can be to blame for a block that is left open here, the most likely one first. A fence too many makes
   * each one below it open what it should close, so the first one that opens a block here and closes one in the render, or
   * the other way round, tells. Where none does, or it proves wrong, it can be any other one that its region leaves over.
   *
   * @param open - The block.
   * @param render - The fences the render reads.
   * @param isOpenAlone - Whether a fence opens a block that is not closed when only its region is read.
   * @returns Fences that the render does not read.
   */
  culpritsOf(open: FencedBlock, render: MatchedFences, isOpenAlone: (fence: Place) => boolean): readonly Culprit[] {
    const last = this.byKey.get(this.keyOf(open.opening));
    if (last === undefined) return [];
    const above = this.fences.filter((fence) => !isBefore(last.path, fence.path));
    const changed = above.find((fence) => render.reads(fence) && render.byKey.get(fence.key)?.isOpening !== fence.isOpening);
    const cause = changed === undefined ? null : this.causeOf(changed, render);
    // Where the render leaves a block open as well, a region is no better explanation than what is wrong there.
    const isSound = render.reading.blocks.every(({ closing }) => closing !== null);
    // A block that ends where one of the render does starts with another fence there, and neither is too many.
    const openings = above.flatMap(({ block, isOpening }) => (isOpening && isSound && isOpenAlone(block.opening) && !render.closesAt(block.closing) ? [block] : []));
    const others = [open, ...openings].map(({ opening, terminator }) => ({ place: opening, terminator }));
    const culprits = [...(cause === null ? [] : [cause]), ...others].filter(({ place }) => !render.reads({ place, path: this.pathOf(place) }));
    return [...culprits.filter(({ place }) => isOpenAlone(place)), ...culprits.filter(({ place }) => !isOpenAlone(place))];
  }

  /**
   * The fence to blame for a block that is left open in an included file although nothing is wrong with that file: one
   * above the include, which the first fence of the file closes.
   *
   * @param open - The block.
   * @param aloneIn - Gives the fences of an included file that is read by itself, or null where it leaves a block open then.
   * @returns The fence, or null when the file itself is to blame.
   */
  causeAbove(open: FencedBlock, aloneIn: (file: string) => MatchedFences | null): Culprit | null {
    if (aloneIn(open.opening.file) === null) return null;
    const changed = this.fences.find(({ place, isOpening }) => !isOpening && aloneIn(place.file)?.fences.every((fence) => fence.isOpening || fence.place.from !== place.from) === true);
    return changed === undefined ? null : { place: changed.block.opening, terminator: changed.block.terminator };
  }

  private causeOf({ block, isOpening, key, path }: MatchedFence, render: MatchedFences): Culprit | null {
    if (!isOpening) return { place: block.opening, terminator: block.terminator };
    // The render has it in or at the end of a block that something closes earlier here.
    const inRender = render.byKey.get(key)?.block ?? render.blockAround(path);
    const start = inRender === undefined ? undefined : this.byKey.get(render.keyOf(inRender.opening));
    if (start !== undefined) return start.isOpening && start.block.closing !== null ? { place: start.block.closing, terminator: start.block.terminator } : null;
    // It opens the block with another fence, for which the one right above stands here: that should not close anything.
    const above = this.fences.findLast((fence) => isBefore(fence.path, path));
    return above === undefined || above.isOpening ? null : { place: above.block.opening, terminator: above.block.terminator };
  }

  private blockAround(path: readonly number[]): FencedBlock | undefined {
    const above = this.fences.filter((fence) => isBefore(fence.path, path));
    const closed = new Set(above.flatMap(({ block, isOpening }) => (isOpening ? [] : [block])));
    return above.findLast(({ block, isOpening }) => isOpening && !closed.has(block))?.block;
  }

  private closesAt(place: Place | null): boolean {
    return place !== null && this.byKey.get(this.keyOf(place))?.isOpening === false;
  }

  /** Whether this reading includes the same file at the same place, and has the line of the fence. */
  private reads({ place, path }: Pick<MatchedFence, 'place' | 'path'>): boolean {
    return this.inclusions.has(path.slice(0, -1).join('/')) && this.reading.lines.has(place.file) && readsLine(this.reading, place.file, place.line);
  }

  private fenceAt(place: Place, block: FencedBlock, isOpening: boolean): MatchedFence {
    return { place, block, isOpening, path: this.pathOf(place), key: this.keyOf(place) };
  }

  private pathOf({ file, repeat, from }: Place): readonly number[] {
    return [...(this.paths.get(inclusionOf(file, repeat)) ?? []), from];
  }

  private keyOf(place: Place): string {
    return `${place.file}\t${this.pathOf(place).join('/')}`;
  }
}
