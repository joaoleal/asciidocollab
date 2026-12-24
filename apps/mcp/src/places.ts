/** @file What requests hold while they are served, and how it is given back: every bounded count of the server goes through here. */

/** Gives back what was taken. Calling it again does nothing. */
export type Release = () => void;

/**
 * Makes a release that acts on its first call only.
 *
 * @param giveBack - What gives back.
 * @returns The release.
 */
export function once(giveBack: () => void): Release {
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    giveBack();
  };
}

/** Counts by key what is taken and not yet given back; a key with nothing taken is not kept. */
export class Tally<Key> {
  private readonly counts = new Map<Key, number>();
  private sum = 0;

  /**
   * Everything taken now, over all keys.
   *
   * @returns The sum.
   */
  get total(): number {
    return this.sum;
  }

  /**
   * Reads one count.
   *
   * @param key - What is counted.
   * @returns How many of it are taken now.
   */
  of(key: Key): number {
    return this.counts.get(key) ?? 0;
  }

  /**
   * Takes one more, or several at once.
   *
   * @param key - What is counted.
   * @param by - How many.
   * @returns What gives them back.
   */
  take(key: Key, by = 1): Release {
    this.change(key, by);
    return once(() => this.change(key, -by));
  }

  /** Adds to a count. */
  private change(key: Key, by: number): void {
    this.sum += by;
    const count = this.of(key) + by;
    if (count > 0) this.counts.set(key, count);
    else this.counts.delete(key);
  }
}

/**
 * Everything one HTTP request holds. All of it is given back in one place, `settle`, once the request's
 * answer is over and no work is under way for it, whichever way either came about. What is taken for a
 * request that is over already, such as one whose client left meanwhile, is given back at once.
 */
export class RequestHold {
  private readonly releases: Release[] = [];
  private work = 0;
  private answerOver = false;

  /**
   * Whether its answer has ended, sent or not: nobody waits for one any more.
   *
   * @returns True from then on.
   */
  get isOver(): boolean {
    return this.answerOver;
  }

  /**
   * Whether work is under way for it.
   *
   * @returns True while any `during` runs.
   */
  get isWorking(): boolean {
    return this.work > 0;
  }

  /**
   * Has something given back when the request is over.
   *
   * @param release - Gives it back; it may be called earlier by whoever took it.
   * @returns The same release.
   */
  hold(release: Release): Release {
    this.releases.push(release);
    this.settle();
    return release;
  }

  /**
   * Does work for the request, during which nothing is given back, its client gone or not.
   *
   * @param work - Starts it; what it holds in memory counts until it settles.
   * @returns What the work gave.
   */
  async during<T>(work: () => Promise<T>): Promise<T> {
    this.work += 1;
    try {
      return await work();
    } finally {
      this.work -= 1;
      this.settle();
    }
  }

  /** Marks the answer as over. */
  end(): void {
    this.answerOver = true;
    this.settle();
  }

  private settle(): void {
    if (!this.answerOver || this.work > 0) return;
    for (const release of this.releases.splice(0)) release();
  }
}
