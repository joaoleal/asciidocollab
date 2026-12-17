/**
 * One request, however many components need the answer. The editor page has several independent readers
 * of the same project data (the preview, the theme editor, the grammar checker of every opened file);
 * each asking for itself spent the hourly request budget on identical answers.
 */

/** Where reading a project's data stands. */
export interface SharedReadState<T> {
  /** The data, or null until it was read. */
  readonly value: T | null;
  /** True while the first answer is awaited. */
  readonly loading: boolean;
  /** Why it could not be read, or null. */
  readonly failure: unknown;
}

interface Entry<T> {
  state: SharedReadState<T>;
  readonly listeners: Set<() => void>;
  /** The request whose answer still counts, or null when none is under way. */
  request: Promise<T> | null;
}

const LOADING: SharedReadState<never> = { value: null, loading: true, failure: null };
const NOTHING: SharedReadState<never> = { value: null, loading: false, failure: null };

/**
 * Reads something per project and shares it between everybody subscribed at the same time. Nothing
 * outlives its last subscriber, so opening a page always shows what the server holds then.
 */
export class SharedProjectRead<T> {
  private readonly entries = new Map<string, Entry<T>>();

  /**
   * @param read - Requests a project's data from the server.
   */
  constructor(private readonly read: (projectId: string) => Promise<T>) {}

  /**
   * Where reading the project's data stands. The same object until that changes, as
   * `useSyncExternalStore` needs.
   *
   * @param projectId - The project, or the empty string for none.
   * @returns The shared state; loading before anybody has subscribed.
   */
  state(projectId: string): SharedReadState<T> {
    if (projectId === '') return NOTHING;
    return this.entries.get(projectId)?.state ?? LOADING;
  }

  /**
   * Joins the project's readers, requesting the data when nobody has it or the last attempt failed.
   *
   * @param projectId - The project, or the empty string for none.
   * @param listener - Called whenever {@link SharedProjectRead.state} changes.
   * @returns Leaves again.
   */
  subscribe(projectId: string, listener: () => void): () => void {
    if (projectId === '') return () => undefined;
    const known = this.entries.get(projectId);
    const entry = known ?? { state: LOADING, listeners: new Set<() => void>(), request: null };
    // Wrapped, so that one listener may subscribe twice and leave once.
    const own = () => listener();
    entry.listeners.add(own);
    this.entries.set(projectId, entry);
    if (!known || known.state.failure !== null) this.request(projectId, entry);
    return () => {
      entry.listeners.delete(own);
      if (entry.listeners.size > 0) return;
      // An answer under way is kept for a moment: React takes components down and puts them up again
      // in one go, in development for every one of them.
      if (entry.state.loading) queueMicrotask(() => this.forgetUnused(projectId, entry));
      else this.forgetUnused(projectId, entry);
    };
  }

  /**
   * Gives everybody data that is newer than anything requested, such as the answer to a save.
   *
   * @param projectId - The project it belongs to.
   * @param value - The data.
   */
  adopt(projectId: string, value: T): void {
    const entry = this.entries.get(projectId);
    if (entry) this.update(entry, { value, loading: false, failure: null });
  }

  private request(projectId: string, entry: Entry<T>): void {
    const request = this.read(projectId);
    const answer = (state: SharedReadState<T>) => {
      if (entry.request === request) this.update(entry, state);
    };
    if (entry.state !== LOADING) this.update(entry, LOADING);
    entry.request = request;
    request.then(
      (value) => answer({ value, loading: false, failure: null }),
      (error: unknown) => answer({ value: null, loading: false, failure: error }),
    );
  }

  private update(entry: Entry<T>, state: SharedReadState<T>): void {
    entry.state = state;
    entry.request = null;
    for (const listener of entry.listeners) listener();
  }

  private forgetUnused(projectId: string, entry: Entry<T>): void {
    if (entry.listeners.size === 0 && this.entries.get(projectId) === entry) this.entries.delete(projectId);
  }
}
