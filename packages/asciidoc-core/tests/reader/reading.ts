import { readStructure, type DocumentStructure, type LineKind, type ReadOptions, type StructureEvent } from '../../src/reader';

/** What a test reads a document with. */
export interface Surroundings {
  /** The attributes the render sets. */
  readonly attributes?: Readonly<Record<string, string>>;
  /** Those no entry changes. */
  readonly locked?: readonly string[];
  /** Those a file around this one has unset. */
  readonly unset?: readonly string[];
  /** The files it can include; without them no include is resolved. */
  readonly files?: Readonly<Record<string, string>>;
  readonly start?: ReadOptions['start'];
  readonly answers?: Readonly<Record<string, boolean>>;
}

/** The name every test reads its document under. */
export const MAIN = 'main.adoc';

/** The options of the reader for the surroundings a test gives. */
export function optionsFor({ attributes = {}, locked = [], unset = [], files, start = 'document', answers = {} }: Surroundings = {}): ReadOptions {
  return {
    file: MAIN,
    attributes: new Map(Object.entries(attributes)),
    locked: new Set(locked),
    unset: new Set(unset),
    start,
    answers: new Map(Object.entries(answers)),
    ...(files && { resolveInclude: (target: string) => (files[target] === undefined ? 'missing' : { file: target, content: files[target] }) }),
  };
}

export const read = (text: string, surroundings?: Surroundings): DocumentStructure => readStructure(text, optionsFor(surroundings));

/** What each line of the document is. */
export const kindsOf = (text: string, surroundings?: Surroundings): readonly LineKind[] => read(text, surroundings).lines.get(MAIN) ?? [];

/** The events of one type. */
export function eventsOf<Type extends StructureEvent['type']>(type: Type, text: string, surroundings?: Surroundings): Array<Extract<StructureEvent, { type: Type }>> {
  return read(text, surroundings).events.filter((event): event is Extract<StructureEvent, { type: Type }> => event.type === type);
}

/** The titles, each as `role level title`. */
export const titlesOf = (text: string, surroundings?: Surroundings): string[] => eventsOf('heading', text, surroundings).map(({ role, level, title }) => `${role} ${level} ${title}`);

/** The ids a cross reference can lead to. */
export const idsOf = (text: string, surroundings?: Surroundings): string[] => eventsOf('anchor', text, surroundings).filter((anchor) => anchor.isTarget).map((anchor) => anchor.id);

/** The texts whose inline markup the render shows. */
export const shownTextsOf = (text: string, surroundings?: Surroundings): string[] => read(text, surroundings).markup.filter((text) => text.isShown).flatMap((text) => text.lines.map((line) => line.text));
