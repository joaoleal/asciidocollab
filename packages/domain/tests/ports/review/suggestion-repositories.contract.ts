/**
 * @file Behaviour the stores of suggestions must show (`ReviewCommentRepository`'s suggestion operations
 * and `ProposalRepository`), run against the in-memory fakes here and against the Prisma adapters in
 * `packages/infrastructure`. It speaks only strings and dates, through a driver each side implements
 * over its own build of the domain, so the two module instances never meet.
 */

/** One of the two projects a driver prepares, each with one document. */
export type ContractProject = 'first' | 'second';
/** One of the two grants a driver prepares, or a person's own suggestion. */
export type ContractAuthor = 'agent' | 'other-agent' | 'person';

/** One of the changes members make to a task: its text to `reworded`, its status to `in_progress`, or an assignee. */
export type TaskChange = 'body' | 'status' | 'assignee';

/** The suggestion the contract asks a driver to store. */
export interface SuggestionInput {
  /** Its project. */
  readonly project: ContractProject;
  /** Who made it. */
  readonly author: ContractAuthor;
  /** When it was made; also its first version. */
  readonly at: Date;
  /** The comment or task it answers; absent for none. */
  readonly answers?: string;
}

/** A suggestion as the contract names it: its id and the version somebody saw. */
export interface SeenSuggestion {
  /** Its id. */
  readonly id: string;
  /** Its version. */
  readonly updatedAt: Date;
}

/** Drives one pair of adapter instances on behalf of the contract. */
export interface SuggestionContractDriver {
  // Stores an open replacement in the project's document.
  suggest(input: SuggestionInput): Promise<SeenSuggestion>;
  // Stores an agent's suggestion of a new file at a path, with no staged file behind it.
  suggestFile(project: ContractProject, operation: 'CREATE_FILE' | 'ADD_BINARY', at: Date): Promise<SeenSuggestion>;
  // Stores a comment on the project's document with one reply; returns the root's id.
  comment(project: ContractProject): Promise<string>;
  // Stores a reply to a suggestion or comment.
  reply(project: ContractProject, rootId: string): Promise<string>;
  // Reads outcome, version and line hint of a suggestion, or null when it is gone.
  read(project: ContractProject, id: string): Promise<{ outcome: string; updatedAt: Date; lineHint: number | null } | null>;
  // Stores an open task with a line hint, assigned to nobody; returns its id.
  task(project: ContractProject): Promise<string>;
  // Reads what a member can change of a task, or null when it is gone.
  readTask(project: ContractProject, id: string): Promise<{ body: string; status: string | null; assigned: boolean; lineHint: number | null } | null>;
  // Loads a task, makes the change, runs `between` and calls `update`; returns its answer.
  changeTask(project: ContractProject, id: string, change: TaskChange, between?: () => Promise<unknown>): Promise<boolean>;
  // Calls `delete`.
  remove(project: ContractProject, id: string): Promise<void>;
  // Calls `claimForAccept`; returns the claimed ids.
  claim(project: ContractProject, seen: readonly SeenSuggestion[], now: Date): Promise<string[]>;
  // Calls `deleteAccepted`.
  deleteAccepted(project: ContractProject, ids: readonly string[]): Promise<void>;
  // Calls `markAcceptOutdated`.
  markAcceptOutdated(project: ContractProject, ids: readonly string[], now: Date): Promise<void>;
  // Calls `reopenClaimed`.
  reopenClaimed(project: ContractProject, ids: readonly string[], now: Date): Promise<void>;
  // Calls `closeSuggestions`, limited to an agent's grant or not; returns the closed ids.
  close(project: ContractProject, seen: readonly SeenSuggestion[], author: ContractAuthor | null): Promise<string[]>;
  // Calls `listSuggestionKeys`; returns ids in the order returned, each marked `open` or not.
  keys(project: ContractProject, author: ContractAuthor | null): Promise<{ id: string; open: boolean }[]>;
  // Calls `countOpenSuggestions`.
  countOpen(project: ContractProject, author: ContractAuthor | null): Promise<number>;
  // Calls `listReplies`; returns the ids in the order returned.
  replies(project: ContractProject, rootIds: readonly string[]): Promise<string[]>;
  // Calls `countOpenAnswers`.
  countOpenAnswers(project: ContractProject, threadId: string): Promise<number>;
  // Calls `expireBefore`; returns the changed ids.
  expire(acceptingSince: Date, untouchedSince: Date, now: Date): Promise<string[]>;
  // Loads a suggestion, gives it a line hint and calls `saveLineHint` with it after running `between`.
  saveLineHint(project: ContractProject, id: string, line: number, between?: () => Promise<unknown>): Promise<boolean>;
  // Deletes the project's document as deleting its file does.
  deleteDocument(project: ContractProject): Promise<void>;
  // Calls `countByProject`.
  countDiscussion(project: ContractProject): Promise<number>;
  // Calls `deleteByProject`.
  clearDiscussion(project: ContractProject): Promise<number>;
  // Calls `listByProject`; returns the ids.
  listDiscussion(project: ContractProject): Promise<string[]>;
  // Calls `listByDocument` for the project's document; returns the ids.
  listDocument(project: ContractProject): Promise<string[]>;
  // Calls `deleteWithoutDocument`.
  deleteWithoutDocument(): Promise<number>;
  // Stores a proposal of the agent with this many suggestions; returns the answer and the proposal's id.
  propose(project: ContractProject, count: number, openLimit: number): Promise<{ answer: string; proposalId: string }>;
  // Reads a proposal's title, or null when it is not stored in that project.
  proposalTitle(project: ContractProject, id: string): Promise<string | null>;
  // Calls `replaceSuggestion` for the agent with this many corrected suggestions, running `between` after the store
  // has read the suggestion and before it writes; returns the answer.
  replace(project: ContractProject, seen: SeenSuggestion, count: number, openLimit: number, between?: () => Promise<unknown>): Promise<string>;
  // Loads a suggestion, detaches its anchor as losing its passage does, and calls `update`; returns its answer.
  detachAnchor(project: ContractProject, id: string): Promise<boolean>;
}

const T0 = new Date('2026-12-01T10:00:00.123Z');
const CHANGES: readonly TaskChange[] = ['body', 'status', 'assignee'];
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over empty stores; called before every test.
 */
export function describeSuggestionRepositoriesContract(makeDriver: () => Promise<SuggestionContractDriver>): void {
  describe('suggestion repositories contract', () => {
    let driver: SuggestionContractDriver;

    beforeEach(async () => {
      driver = await makeDriver();
    });

    const suggest = (overrides: Partial<SuggestionInput> = {}): Promise<SeenSuggestion> =>
      driver.suggest({ project: 'first', author: 'agent', at: T0, ...overrides });

    /** Claims a suggestion and marks it outdated, and returns it as it then is. */
    const outdated = async (seen: SeenSuggestion): Promise<SeenSuggestion> => {
      const later = (ms: number): Date => new Date(seen.updatedAt.getTime() + ms);
      await driver.claim('first', [seen], later(1));
      await driver.markAcceptOutdated('first', [seen.id], later(2));
      return { id: seen.id, updatedAt: later(2) };
    };

    describe('two changes of one item', () => {
      const untouched = { body: 'Fix it', status: 'open', assigned: false, lineHint: 3 };
      const changed = { body: { body: 'reworded' }, status: { status: 'in_progress' }, assignee: { assigned: true } };

      it('stores a change of the version that was read', async () => {
        const id = await driver.task('first');
        for (const change of CHANGES) expect(await driver.changeTask('first', id, change)).toBe(true);
        expect(await driver.readTask('first', id)).toEqual({ body: 'reworded', status: 'in_progress', assigned: true, lineHint: 3 });
      });

      it.each(CHANGES)('refuses a change (%s) of a version that is no longer stored, and keeps the other one', async (late) => {
        for (const first of CHANGES) {
          const id = await driver.task('first');
          expect(await driver.changeTask('first', id, late, () => driver.changeTask('first', id, first))).toBe(false);
          expect(await driver.readTask('first', id)).toEqual({ ...untouched, ...changed[first] });
        }
      });

      it('stores exactly one of several changes of the same version', async () => {
        const id = await driver.task('first');
        const allRead = Promise.withResolvers<void>();
        let waiting = CHANGES.length;
        const between = (): Promise<void> => {
          waiting -= 1;
          if (waiting === 0) allRead.resolve();
          return allRead.promise;
        };
        const stored = await Promise.all(CHANGES.map((change) => driver.changeTask('first', id, change, between)));
        const winners = CHANGES.filter((_change, index) => stored[index]);
        expect(winners).toHaveLength(1);
        expect(await driver.readTask('first', id)).toEqual({ ...untouched, ...changed[winners[0]] });
      });

      it('refuses a change that would put back an older line hint', async () => {
        const id = await driver.task('first');
        expect(await driver.changeTask('first', id, 'status', () => driver.saveLineHint('first', id, 41))).toBe(false);
        expect(await driver.readTask('first', id)).toEqual({ ...untouched, lineHint: 41 });
      });

      it('does not bring back an item deleted meanwhile', async () => {
        const id = await driver.task('first');
        expect(await driver.changeTask('first', id, 'status', () => driver.remove('first', id))).toBe(false);
        expect(await driver.readTask('first', id)).toBeNull();
      });
    });

    it('counts the suggestions answering a thread that may still change the document, those being accepted included', async () => {
      const thread = await driver.comment('first');
      const other = await driver.comment('first');
      await suggest({ answers: thread });
      const accepting = await suggest({ answers: thread });
      const old = await suggest({ answers: thread });
      await suggest({ answers: other });
      await suggest();
      await outdated(old);
      await driver.claim('first', [accepting], at(1));
      expect(await driver.countOpenAnswers('first', thread)).toBe(2);
      expect(await driver.countOpenAnswers('second', thread)).toBe(0);
      await driver.deleteAccepted('first', [accepting.id]);
      expect(await driver.countOpenAnswers('first', thread)).toBe(1);
    });

    it('lists the replies in the threads asked for, of comments and suggestions alike, in the project asked for', async () => {
      const comment = await driver.comment('first');
      const [first] = await driver.replies('first', [comment]);
      const second = await driver.reply('first', comment);
      const suggestion = await suggest();
      const third = await driver.reply('first', suggestion.id);
      await driver.comment('first');
      const found = await driver.replies('first', [comment, suggestion.id]);
      expect(found.toSorted()).toEqual([first, second, third].toSorted());
      expect(await driver.replies('second', [comment])).toEqual([]);
      expect(await driver.replies('first', [])).toEqual([]);
    });

    it('claims exactly the listed open suggestions in the versions seen', async () => {
      const one = await suggest();
      const two = await suggest();
      const unlisted = await suggest();
      const changed = { ...(await suggest()), updatedAt: at(5) };
      expect(await driver.claim('first', [two, one, changed], at(1000))).toEqual([two.id, one.id]);
      expect(await driver.read('first', one.id)).toMatchObject({ outcome: 'ACCEPTING', updatedAt: at(1000) });
      expect(await driver.read('first', unlisted.id)).toMatchObject({ outcome: 'OPEN' });
      expect(await driver.read('first', changed.id)).toMatchObject({ outcome: 'OPEN' });
    });

    it('claims nothing in another project, nothing twice and nothing outdated', async () => {
      const seen = await suggest();
      expect(await driver.claim('second', [seen], at(1))).toEqual([]);
      const old = await outdated(seen);
      expect(await driver.claim('first', [old], at(3))).toEqual([]);
      const other = await suggest();
      await driver.claim('first', [other], at(1));
      expect(await driver.claim('first', [{ id: other.id, updatedAt: at(1) }], at(2))).toEqual([]);
    });

    it('lets exactly one of many concurrent accepts and rejects have each suggestion', async () => {
      const all = await Promise.all(Array.from({ length: 5 }, () => suggest()));
      const results = await Promise.all([
        driver.claim('first', all, at(1)),
        driver.close('first', all, null),
        driver.claim('first', all.toReversed(), at(2)),
        driver.close('first', all.toReversed(), null),
      ]);
      const taken = results.flat();
      expect(taken.toSorted()).toEqual(all.map((seen) => seen.id).toSorted());
    });

    it('deletes or outdates only what was claimed', async () => {
      const applied = await suggest();
      const missed = await suggest();
      const open = await suggest();
      await driver.claim('first', [applied, missed], at(1));
      await driver.deleteAccepted('second', [applied.id]);
      await driver.deleteAccepted('first', [applied.id, open.id]);
      await driver.markAcceptOutdated('first', [missed.id, open.id], at(2));
      expect(await driver.read('first', applied.id)).toBeNull();
      expect(await driver.read('first', missed.id)).toMatchObject({ outcome: 'OUTDATED', updatedAt: at(2) });
      expect(await driver.read('first', open.id)).toMatchObject({ outcome: 'OPEN', updatedAt: T0 });
    });

    it('opens again only what was claimed, and it can then be claimed once more', async () => {
      const claimed = await suggest();
      const open = await suggest();
      await driver.claim('first', [claimed], at(1));
      await driver.reopenClaimed('second', [claimed.id], at(2));
      expect(await driver.read('first', claimed.id)).toMatchObject({ outcome: 'ACCEPTING' });
      await driver.reopenClaimed('first', [claimed.id, open.id], at(2));
      expect(await driver.read('first', claimed.id)).toMatchObject({ outcome: 'OPEN', updatedAt: at(2) });
      expect(await driver.read('first', open.id)).toMatchObject({ outcome: 'OPEN', updatedAt: T0 });
      expect(await driver.claim('first', [{ id: claimed.id, updatedAt: at(2) }], at(3))).toEqual([claimed.id]);
    });

    it('closes open and outdated suggestions, never one being accepted or in another version', async () => {
      const open = await suggest();
      const old = await outdated(await suggest());
      const accepting = await suggest();
      await driver.claim('first', [accepting], at(1));
      const changed = { ...(await suggest()), updatedAt: at(9) };
      const listed = [open, old, { id: accepting.id, updatedAt: at(1) }, changed];
      expect(await driver.close('second', listed, null)).toEqual([]);
      expect(await driver.close('first', listed, null)).toEqual([open.id, old.id]);
      expect(await driver.read('first', open.id)).toBeNull();
      expect(await driver.read('first', accepting.id)).toMatchObject({ outcome: 'ACCEPTING' });
    });

    it('closes only suggestions of the grant asked for', async () => {
      const own = await suggest();
      const others = await suggest({ author: 'other-agent' });
      const person = await suggest({ author: 'person' });
      expect(await driver.close('first', [own, others, person], 'agent')).toEqual([own.id]);
    });

    it('lists the undecided suggestions of a project oldest first, by author, and counts the open ones', async () => {
      const newer = await suggest({ at: at(1000) });
      const older = await suggest({ author: 'person' });
      const old = await outdated(await suggest({ at: at(500), author: 'other-agent' }));
      const accepting = await suggest({ at: at(2000) });
      await driver.claim('first', [accepting], at(3000));
      await suggest({ project: 'second' });
      expect(await driver.keys('first', null)).toEqual([
        { id: older.id, open: true },
        { id: old.id, open: false },
        { id: newer.id, open: true },
      ]);
      expect(await driver.keys('first', 'agent')).toEqual([{ id: newer.id, open: true }]);
      expect(await driver.countOpen('first', null)).toBe(2);
      expect(await driver.countOpen('first', 'agent')).toBe(1);
      expect(await driver.countOpen('second', 'other-agent')).toBe(0);
    });

    it('counts a new binary file whose staged file is gone as outdated, never claimed, and a new text file as open', async () => {
      const text = await driver.suggestFile('first', 'CREATE_FILE', at(0));
      const binary = await driver.suggestFile('first', 'ADD_BINARY', at(1000));
      expect(await driver.keys('first', null)).toEqual([
        { id: text.id, open: true },
        { id: binary.id, open: false },
      ]);
      expect(await driver.countOpen('first', 'agent')).toBe(1);
      expect(await driver.claim('first', [text, binary], at(2000))).toEqual([text.id]);
    });

    it('outdates abandoned accepts and old open suggestions, each by its own limit', async () => {
      const abandoned = await suggest({ at: at(-DAY) });
      await driver.claim('first', [abandoned], at(0));
      const running = await suggest({ at: at(-DAY) });
      await driver.claim('first', [running], at(1));
      const untouched = await suggest({ at: at(-DAY) });
      const recent = await suggest({ at: at(-DAY + 1) });
      const changed = await driver.expire(at(0), at(-DAY), at(10));
      expect(changed.toSorted()).toEqual([abandoned.id, untouched.id].toSorted());
      expect(await driver.read('first', abandoned.id)).toMatchObject({ outcome: 'OUTDATED', updatedAt: at(10) });
      expect(await driver.read('first', running.id)).toMatchObject({ outcome: 'ACCEPTING' });
      expect(await driver.read('first', recent.id)).toMatchObject({ outcome: 'OPEN' });
      expect(await driver.expire(at(0), at(-DAY), at(20))).toEqual([]);
    });

    it('stores a line hint without a new version, and not over a change made meanwhile', async () => {
      const seen = await suggest();
      expect(await driver.saveLineHint('first', seen.id, 40)).toBe(true);
      expect(await driver.read('first', seen.id)).toEqual({ outcome: 'OPEN', updatedAt: T0, lineHint: 40 });
      expect(await driver.saveLineHint('first', seen.id, 41, () => driver.claim('first', [seen], at(1)))).toBe(false);
      expect(await driver.read('first', seen.id)).toEqual({ outcome: 'ACCEPTING', updatedAt: at(1), lineHint: 40 });
      expect(await driver.saveLineHint('first', seen.id, 42, () => driver.deleteAccepted('first', [seen.id]))).toBe(false);
    });

    it('keeps suggestions out of the comments and tasks that are listed, counted and cleared together', async () => {
      const suggestion = await suggest();
      const said = await driver.reply('first', suggestion.id);
      const root = await driver.comment('first');
      expect(await driver.listDocument('first')).toContain(suggestion.id);
      expect(await driver.listDiscussion('first')).toHaveLength(2);
      expect(await driver.listDiscussion('first')).not.toContain(said);
      expect(await driver.listDiscussion('first')).toContain(root);
      expect(await driver.countDiscussion('first')).toBe(2);
      expect(await driver.clearDiscussion('first')).toBe(2);
      const left = await driver.listDocument('first');
      expect(left.toSorted()).toEqual([suggestion.id, said].toSorted());
      await driver.close('first', [suggestion], null);
      expect(await driver.listDocument('first')).toEqual([]);
    });

    it('outlives the file as outdated, while the file’s comments are gone', async () => {
      const suggestion = await suggest();
      await driver.comment('first');
      await driver.comment('second');
      await driver.deleteDocument('first');
      expect(await driver.read('first', suggestion.id)).toMatchObject({ outcome: 'OUTDATED' });
      expect(await driver.keys('first', null)).toEqual([{ id: suggestion.id, open: false }]);
      expect(await driver.countOpen('first', null)).toBe(0);
      expect(await driver.claim('first', [suggestion], at(1))).toEqual([]);
      expect(await driver.listDiscussion('first')).toEqual([]);
      expect(await driver.countDiscussion('first')).toBe(0);
      expect(await driver.deleteWithoutDocument()).toBe(1);
      expect(await driver.deleteWithoutDocument()).toBe(0);
      expect(await driver.countDiscussion('second')).toBe(2);
      expect(await driver.read('first', suggestion.id)).not.toBeNull();
    });

    it('keeps what was said about a suggestion while it outlives its file, and drops it with the suggestion', async () => {
      const suggestion = await suggest();
      const said = await driver.reply('first', suggestion.id);
      const comment = await driver.comment('first');
      expect(await driver.replies('first', [comment])).toHaveLength(1);
      await driver.deleteDocument('first');
      expect(await driver.replies('first', [suggestion.id, comment])).toEqual([said]);
      expect(await driver.deleteWithoutDocument()).toBe(1);
      expect(await driver.replies('first', [suggestion.id])).toEqual([said]);
      const outdated = await driver.read('first', suggestion.id);
      const seen = outdated === null ? [] : [{ id: suggestion.id, updatedAt: outdated.updatedAt }];
      expect(await driver.close('first', seen, null)).toEqual([suggestion.id]);
      expect(await driver.replies('first', [suggestion.id])).toEqual([]);
    });

    it('stores a proposal with its suggestions, or nothing when that passes the limit', async () => {
      const stored = await driver.propose('first', 3, 5);
      expect(stored.answer).toBe('stored');
      expect(await driver.proposalTitle('first', stored.proposalId)).toBe('Spelling');
      expect(await driver.proposalTitle('second', stored.proposalId)).toBeNull();
      const refused = await driver.propose('first', 3, 5);
      expect(refused.answer).toBe('limit:3');
      expect(await driver.proposalTitle('first', refused.proposalId)).toBeNull();
      expect(await driver.countOpen('first', 'agent')).toBe(3);
      expect(await driver.propose('first', 2, 5)).toMatchObject({ answer: 'stored' });
      expect(await driver.propose('second', 5, 5)).toMatchObject({ answer: 'stored' });
    });

    it('never passes the limit when proposals race', async () => {
      const answers = await Promise.all(Array.from({ length: 64 }, () => driver.propose('first', 2, 65)));
      expect(answers.filter(({ answer }) => answer === 'stored')).toHaveLength(32);
      expect(await driver.countOpen('first', 'agent')).toBe(64);
    });

    it('replaces an outdated suggestion once', async () => {
      const old = await outdated(await suggest());
      expect(await driver.replace('first', { ...old, updatedAt: at(7) }, 1, 5)).toBe('gone');
      expect(await driver.replace('second', old, 1, 5)).toBe('gone');
      const answers = await Promise.all(Array.from({ length: 16 }, () => driver.replace('first', old, 1, 5)));
      expect(answers.filter((answer) => answer === 'stored')).toHaveLength(1);
      expect(answers.filter((answer) => answer === 'gone')).toHaveLength(15);
      expect(await driver.read('first', old.id)).toBeNull();
      expect(await driver.countOpen('first', 'agent')).toBe(1);
    });

    it('leaves a suggestion that changed while it was being replaced, and answers gone', async () => {
      const old = await outdated(await suggest());
      const detached: boolean[] = [];
      const answer = await driver.replace('first', old, 1, 5, async () => detached.push(await driver.detachAnchor('first', old.id)));
      expect(detached).toEqual([true]);
      expect(answer).toBe('gone');
      const kept = await driver.read('first', old.id);
      expect(kept).toMatchObject({ outcome: 'OUTDATED' });
      expect(kept?.updatedAt).not.toEqual(old.updatedAt);
      const left = await driver.keys('first', 'agent');
      expect(left.map(({ id }) => id)).toEqual([old.id]);
    });

    it('replaces only the grant’s own outdated suggestion, within the limit', async () => {
      const open = await suggest();
      expect(await driver.replace('first', open, 1, 5)).toBe('gone');
      const others = await outdated(await suggest({ author: 'other-agent' }));
      expect(await driver.replace('first', others, 1, 5)).toBe('gone');
      const old = await outdated(await suggest());
      expect(await driver.replace('first', old, 2, 2)).toBe('limit:1');
      expect(await driver.read('first', old.id)).toMatchObject({ outcome: 'OUTDATED' });
    });
  });
}
