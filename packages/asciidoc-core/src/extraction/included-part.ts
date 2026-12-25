/**
 * The document-order events of a part of a file that includes take, parsed as few times as the decisions of
 * the walks that replay it allow.
 */
import { documentOrderEvents, type RegionDecisions, type WalkEvent } from './document-order';
import { blocksDependOnRegions } from './line-scope';
import type { LinePlace } from './paragraph-scope';

/** The events of the part for one set of decisions: whether the render read on after each region event. */
interface PartReading {
  readonly events: WalkEvent[];
  readonly decisions: boolean[];
}

/** How many readings of one part are kept. A project renders few ways. */
const MAX_READINGS = 16;

/** The part of a file an include takes, as a walk replays it. */
export class IncludedPart {
  /** How many characters it has, which the render's limit on included characters counts. */
  readonly characters: number;
  /** How many lines it has, the work of parsing it once. */
  readonly lines: number;
  /** Its events when every region counts, which are those of every reading unless a region holds a fence. */
  private readonly plain: readonly WalkEvent[];
  private readonly isFixed: boolean;
  private readonly readings: PartReading[] = [];

  /**
   * @param text - The lines the include takes.
   * @param firstPlace - Where the first of them stands.
   */
  constructor(
    private readonly text: string,
    private readonly firstPlace: LinePlace,
  ) {
    this.characters = text.length;
    this.lines = text.split('\n').length;
    this.plain = [...documentOrderEvents(text, { firstPlace })];
    this.isFixed = !blocksDependOnRegions(text);
  }

  /**
   * How much work a replay is, as far as is known before it.
   *
   * @returns The most events a reading so far has.
   */
  cost(): number {
    return Math.max(this.plain.length, ...this.readings.map(({ events }) => events.length));
  }

  /**
   * The events of the part for a walk, which must take each in before it asks for the next.
   *
   * @param regions - The decisions of the walk.
   * @param mayParse - Asks whether the part may be parsed once more, for decisions no walk has taken yet. Where
   *   it may not, the events end early.
   * @returns The events, in document order.
   */
  replay(regions: RegionDecisions, mayParse: () => boolean): Iterable<WalkEvent> {
    return this.isFixed ? this.plain : this.replayDecided(regions, mayParse);
  }

  private *replayDecided(regions: RegionDecisions, mayParse: () => boolean): Generator<WalkEvent, undefined> {
    const decisions: boolean[] = [];
    let given = 0;
    let reading = this.readings.at(0);
    while (reading !== undefined && given < reading.events.length) {
      const event = reading.events[given];
      given += 1;
      yield event;
      if (!isRegionEvent(event)) continue;
      decisions.push(regions.isActive());
      if (decisions.at(-1) === reading.decisions[decisions.length - 1]) continue;
      // Readings are the same up to the first decision they differ in, so another may go on from here.
      reading = this.readings.find((other) => decisions.every((decision, index) => decision === other.decisions[index]));
    }
    if (reading !== undefined || (given > 0 && !mayParse())) return;
    const parsed: PartReading = { events: [], decisions: [] };
    let isActive = true;
    for (const event of documentOrderEvents(this.text, { regions: { isActive: () => isActive }, firstPlace: this.firstPlace })) {
      parsed.events.push(event);
      const isNew = parsed.events.length > given;
      if (isNew) yield event;
      if (!isRegionEvent(event)) continue;
      isActive = isNew ? regions.isActive() : decisions[parsed.decisions.length];
      parsed.decisions.push(isActive);
    }
    if (this.readings.length < MAX_READINGS) this.readings.push(parsed);
  }
}

/** Whether a walk may read on or not after an event. */
function isRegionEvent(event: WalkEvent): boolean {
  return event.kind === 'region-open' || event.kind === 'region-close';
}
