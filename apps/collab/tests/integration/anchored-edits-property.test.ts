import { Server, type Extension } from '@hocuspocus/server';
import * as Y from 'yjs';
import {
  AgentGrantId,
  ApplyAnchoredEditsUseCase,
  ProjectId,
  ReadVersionedDocumentUseCase,
  RecordRevisionUseCase,
  UserId,
  YjsStateId,
  changedMiddle,
} from '@asciidocollab/domain';
import type { AnchoredEdit, ApplyAnchoredEditsRequest, ApplyAnchoredEditsResult, LiveDocumentGateway } from '@asciidocollab/domain';
import { InMemoryRegionClaimStore, InMemoryRevisionJournalStore, SystemClock } from '@asciidocollab/infrastructure';
import pino from 'pino';
import { randomSequence } from '../../../../packages/domain/tests/text/random-sequence';
import { AwarenessAgentPresencePublisher } from '../../src/agent-presence';
import { RevisionRecorderExtension } from '../../src/extensions/revision-recorder';
import { YjsLiveDocumentGateway } from '../../src/yjs-live-document-gateway';

/** @file Random interleavings of people typing and agents editing one document: nothing a person typed is ever lost. */

const DOCUMENT = {
  projectId: ProjectId.create('770e8400-e29b-41d4-a716-446655440003'),
  yjsStateId: YjsStateId.create('11111111-e29b-41d4-a716-446655440111'),
};
const ROOM = `${DOCUMENT.projectId.value}/${DOCUMENT.yjsStateId.value}`;
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const PEOPLE = ['550e8400-e29b-41d4-a716-446655440011', '550e8400-e29b-41d4-a716-446655440012', '550e8400-e29b-41d4-a716-446655440013'];
const GRANTS = ['550e8400-e29b-41d4-a716-446655440021', '550e8400-e29b-41d4-a716-446655440022'].map((id) => AgentGrantId.create(id));

/** Agent edits per run. */
const AGENT_EDITS = 1000;
/** The seed every run repeats; the other run's seed changes and is printed. */
const FIXED_SEED = 20_261_221;
/** People type characters from here on, each one once, so that every keystroke can be told apart. */
const FIRST_KEYSTROKE = 0x4E_00;
const KEYSTROKES = /[\u4E00-\u9FFF]/g;

const START = Array.from({ length: 12 }, (_, line) => (line % 4 === 3 ? '' : `line with some words ${line % 3 === 0 ? 'again' : line}`)).join('\n');

type Random = () => number;
const below = (random: Random, limit: number): number => Math.floor(random() * limit);

/** One person's editor: a copy of the document that hears of others late, and is heard late. */
class Person {
  readonly document = new Y.Doc();
  readonly text = this.document.getText('codemirror');
  private readonly outbox: Uint8Array[] = [];
  private readonly inbox: Uint8Array[] = [];

  /**
   * @param server - The shared document.
   * @param userId - Who types.
   */
  constructor(
    private readonly server: Y.Doc,
    private readonly userId: string,
  ) {
    Y.applyUpdate(this.document, Y.encodeStateAsUpdate(server), 'server');
    this.document.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'server') this.outbox.push(update);
    });
    server.on('update', (update: Uint8Array) => {
      this.inbox.push(update);
    });
  }

  /** Lets the server hear of what was typed. */
  send(): void {
    for (const update of this.outbox.splice(0)) {
      Y.applyUpdate(this.server, update, { source: 'connection', connection: { context: { userId: this.userId } } });
    }
  }

  /** Hears of what others did. */
  receive(): void {
    for (const update of this.inbox.splice(0)) Y.applyUpdate(this.document, update, 'server');
  }
}

/** What an agent sent, and where each change was when it read the document. */
interface Batch {
  readonly edits: readonly AnchoredEdit[];
  readonly starts: readonly Y.RelativePosition[];
}

/** What an agent's transaction did to the text. */
interface Landing {
  readonly grant: string;
  readonly before: string;
  readonly starts: readonly (number | null)[];
  after: string;
}

/** Changes the agent's own words in a line and leaves every keystroke of a person in it. */
function rewritten(random: Random, line: string, mark: string): string {
  const kept = random() < 0.2 ? (line.match(KEYSTROKES) ?? []).join('') : line.replace(/some|words|again|x\d+/, '');
  return random() < 0.15 ? kept : `${kept.slice(0, 3)}${mark}${kept.slice(3)}`;
}

/** Picks some lines of the text as the agent reads it and changes each. */
function batchOf(random: Random, shared: Y.Text, mark: number): Batch {
  const text = shared.toString();
  const lines = text.split('\n');
  const edits: AnchoredEdit[] = [];
  const starts: Y.RelativePosition[] = [];
  let at = 0;
  for (const [index, line] of lines.entries()) {
    if (random() < 0.15 && edits.length < 5) {
      const replacement = rewritten(random, line, `x${mark}${index}`);
      const earlier = line === '' ? 0 : text.slice(0, at).split(line).length;
      const anchor: AnchoredEdit['anchor'] =
        line !== '' && random() < 0.4 ? { kind: 'occurrence', text: line, n: earlier } : { kind: 'lines', from: index + 1, to: index + 1 };
      const found = line === '' || anchor.kind === 'lines' ? at : nthIndexOf(text, line, earlier);
      edits.push({ anchor, expected: line, replacement });
      starts.push(Y.createRelativePositionFromTypeIndex(shared, found));
    }
    at += line.length + 1;
  }
  return { edits, starts };
}

/** Where the n-th occurrence of a passage starts; they do not overlap. */
function nthIndexOf(text: string, passage: string, n: number): number {
  let at = text.indexOf(passage);
  for (let found = 1; found < n; found += 1) at = text.indexOf(passage, at + passage.length);
  return at;
}

/** Runs one random interleaving and returns what became of it. */
async function run(seed: number) {
  const random = randomSequence(seed);
  const clock = new SystemClock();
  const journal = new InMemoryRevisionJournalStore();
  const logger = pino({ level: 'silent' });
  const load: Extension = {
    async onLoadDocument({ document }) {
      document.getText('codemirror').insert(0, START);
    },
  };
  const collab = new Server({
    port: 0,
    extensions: [load, new RevisionRecorderExtension({ recordRevision: new RecordRevisionUseCase(journal, clock), logger })],
  });
  const states = { load: async () => null, save: async () => undefined, delete: async () => undefined, deleteAllForProject: async () => undefined };
  const gateway = new YjsLiveDocumentGateway(collab.hocuspocus, states);
  // Between any two steps of an edit people may go on typing, as while a dormant document loads.
  const busy: LiveDocumentGateway = {
    exclusive: (document, work) => gateway.exclusive(document, work),
    isLoaded: (document) => gateway.isLoaded(document),
    people: (document) => gateway.people(document),
    transact: async (document, attribution, work) => {
      if (attribution !== null || random() < 0.3) everyoneTypes();
      return gateway.transact(document, attribution, work);
    },
  };
  const live = { journal, gateway: busy, clock, claims: new InMemoryRegionClaimStore(), publisher: new AwarenessAgentPresencePublisher(() => collab.hocuspocus) };
  const applies = new ApplyAnchoredEditsUseCase(live);
  const open = await collab.hocuspocus.openDirectConnection(ROOM);
  const shared = collab.hocuspocus.documents.get(ROOM);
  if (shared === undefined) throw new Error('the room did not load');
  const text = shared.getText('codemirror');
  const people = PEOPLE.map((userId) => new Person(shared, userId));

  const typed: string[] = [];
  const cut = new Set<string>();
  const problems: string[] = [];
  const count = { applied: 0, changed: 0, batches: 0, edits: 0 };

  // What an agent's transaction found and left, seen from the document itself.
  const batches = new Map<string, Batch>();
  let landing: Landing | null = null;
  const landings: Landing[] = [];
  const grantOf = (origin: unknown): string | null => {
    const match = /"liveAttribution":\{.*?"grantId":\{"_value":"([^"]+)"/.exec(JSON.stringify(origin, (key, value: unknown) => (key === 'connection' ? undefined : value)) ?? '');
    return match === null ? null : match[1];
  };
  shared.on('beforeTransaction', (transaction: Y.Transaction) => {
    const grant = grantOf(transaction.origin) ?? '';
    const batch = batches.get(grant);
    if (batch === undefined) return;
    const starts = batch.starts.map((start) => Y.createAbsolutePositionFromRelativePosition(start, shared)?.index ?? null);
    landing = { grant, before: text.toString(), starts, after: '' };
  });
  shared.on('afterTransaction', () => {
    if (landing === null) return;
    landing.after = text.toString();
    landings.push(landing);
    landing = null;
  });

  const act = (person: Person): void => {
    const dice = random();
    if (dice < 0.25) person.send();
    else if (dice < 0.5) person.receive();
    else if (dice < 0.9 || person.text.length === 0) {
      const key = String.fromCodePoint(FIRST_KEYSTROKE + typed.length);
      typed.push(key);
      person.text.insert(below(random, person.text.length + 1), random() < 0.05 ? `${key}\n` : key);
    } else {
      const from = below(random, person.text.length);
      const gone = person.text.toString().slice(from, from + 1 + below(random, 6));
      for (const key of gone.match(KEYSTROKES) ?? []) cut.add(key);
      person.text.delete(from, gone.length);
    }
  };

  /** Everyone does something, and the server hears of it now. */
  const everyoneTypes = (): void => {
    for (const person of [...people, ...people]) act(person);
    for (const person of people) person.send();
  };

  const check = (batch: Batch, landed: Landing, result: ApplyAnchoredEditsResult): void => {
    if (result.kind !== 'evaluated') {
      problems.push(`answered ${result.kind}`);
      return;
    }
    const applied = result.outcomes.filter(({ status }) => status === 'applied').map(({ index }) => index);
    const made = applied.map((index) => {
      const { expected, replacement } = batch.edits[index];
      const from = landed.starts[index] ?? -1;
      if (landed.before.slice(from, from + expected.length) !== expected) problems.push(`change ${index} landed on other text`);
      const middle = changedMiddle(expected, replacement);
      return { from: from + middle.from, to: from + middle.to, insert: middle.insert };
    });
    let wanted = landed.before;
    for (const { from, to, insert } of made.toSorted((a, b) => b.from - a.from || b.to - a.to)) wanted = wanted.slice(0, from) + insert + wanted.slice(to);
    if (wanted !== landed.after) problems.push(`the batch left ${JSON.stringify(landed.after)} instead of ${JSON.stringify(wanted)}`);
    count.applied += applied.length;
    count.changed += result.outcomes.length - applied.length;
  };

  let working = true;

  /** An agent: reads, thinks while people type, and sends its batch. */
  const agent = async (grantId: AgentGrantId): Promise<void> => {
    // People type again before the read's answer arrives, so its batch is thought up as the text is read.
    let seenAtRead: { readonly content: string; readonly batch: Batch } | null = null;
    const watched: LiveDocumentGateway = {
      exclusive: (document, work) => gateway.exclusive(document, work),
      isLoaded: (document) => gateway.isLoaded(document),
    people: (document) => gateway.people(document),
      transact: (document, attribution, work) =>
        gateway.transact(document, attribution, (now) => {
          seenAtRead = { content: text.toString(), batch: batchOf(random, text, count.batches) };
          return work(now);
        }),
    };
    const reads = new ReadVersionedDocumentUseCase({ ...live, gateway: watched });
    const readNow = async () => {
      const read = await reads.execute(DOCUMENT);
      if (!read.success) throw read.error;
      if (seenAtRead?.content !== read.value.content) throw new Error('the read was of another moment');
      return { version: read.value.version, batch: seenAtRead.batch };
    };
    while (working && count.edits < AGENT_EDITS) {
      const { version, batch } = await readNow();
      count.batches += 1;
      count.edits += batch.edits.length;
      for (let pause = below(random, 4); pause > 0; pause -= 1) await new Promise((resolve) => setImmediate(resolve));
      batches.set(grantId.value, batch);
      const seen = landings.length;
      const request: ApplyAnchoredEditsRequest = {
        document: DOCUMENT,
        baseVersion: version,
        mode: random() < 0.5 ? 'atomic' : 'partial',
        deletionThreshold: null,
        hold: false,
        approved: false,
        attribution: { userId: USER, grantId, agentName: 'Claude' },
        edits: batch.edits,
        deadline: new Date(clock.now().getTime() + 60_000),
      };
      const result = await applies.execute(request);
      batches.delete(grantId.value);
      const own = landings.slice(seen).find((landed) => landed.grant === grantId.value);
      if (!result.success) count.changed += batch.edits.length;
      else if (own === undefined) problems.push('a batch was answered without a transaction');
      else check(batch, own, result.value);
    }
  };

  const typing = (async () => {
    while (working) {
      for (const person of [...people, ...people, ...people]) act(person);
      // Now between two steps of an edit, now after many of them.
      await (random() < 0.5 ? Promise.resolve() : new Promise((resolve) => setImmediate(resolve)));
    }
  })();
  try {
    await Promise.all(GRANTS.map((grantId) => agent(grantId)));
  } finally {
    working = false;
    await typing;
  }
  for (const person of people) person.send();
  for (const person of people) person.receive();

  const final = text.toString();
  const left: string[] = final.match(KEYSTROKES) ?? [];
  const lost = typed.filter((key) => !cut.has(key) && !left.includes(key));
  const same = people.every((person) => person.text.toString() === final);
  await open.disconnect();
  await collab.destroy();
  return { count, problems, lost, doubled: left.length - new Set(left).size, typed: typed.length, same };
}

describe('agents editing a document people are typing in', () => {
  it.each([
    ['a fixed seed', FIXED_SEED],
    ['a seed of its own', Date.now() % 2_147_483_647],
  ])('never loses a keystroke and never lands on text it does not expect, with %s: %i', async (_case, seed) => {
    const { count, problems, lost, doubled, typed, same } = await run(seed);
    expect({ seed, problems: problems.slice(0, 3), lost, doubled, same }).toEqual({ seed, problems: [], lost: [], doubled: 0, same: true });
    // A run where nothing met would prove nothing.
    expect(count.edits).toBeGreaterThanOrEqual(AGENT_EDITS);
    expect(count.applied).toBeGreaterThan(AGENT_EDITS / 10);
    expect(count.changed).toBeGreaterThan(AGENT_EDITS / 20);
    expect(typed).toBeGreaterThan(AGENT_EDITS / 2);
  }, 120_000);
});
