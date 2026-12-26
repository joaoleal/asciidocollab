/** One of the steps that turn the text of a block into what is shown. */
export type Substitution = 'specialcharacters' | 'quotes' | 'attributes' | 'replacements' | 'macros' | 'post_replacements' | 'callouts';

const BASIC: readonly Substitution[] = ['specialcharacters'];

/** What Asciidoctor does to text that is no code: everything but callouts. */
export const NORMAL_SUBSTITUTIONS: readonly Substitution[] = ['specialcharacters', 'quotes', 'attributes', 'replacements', 'macros', 'post_replacements'];

/** What it does to titles, where attribute references are replaced later. */
export const TITLE_SUBSTITUTIONS: readonly Substitution[] = ['specialcharacters', 'quotes', 'replacements', 'macros', 'attributes', 'post_replacements'];

/** What it does to code. */
export const VERBATIM_SUBSTITUTIONS: readonly Substitution[] = ['specialcharacters', 'callouts'];

/** What it does to a formula and to the literal cell of a table. */
export const BASIC_SUBSTITUTIONS = BASIC;

const EVERY: readonly Substitution[] = [...NORMAL_SUBSTITUTIONS, 'callouts'];

const GROUPS: ReadonlyMap<string, readonly Substitution[]> = new Map([['none', []], ['normal', NORMAL_SUBSTITUTIONS], ['verbatim', VERBATIM_SUBSTITUTIONS], ['specialchars', BASIC]]);

/** The letters that stand for a step inside a line, but not in the `subs` of a block. */
const LETTERS: ReadonlyMap<string, string> = new Map([
  ['a', 'attributes'], ['m', 'macros'], ['n', 'normal'], ['p', 'post_replacements'], ['q', 'quotes'], ['r', 'replacements'], ['c', 'specialcharacters'], ['v', 'verbatim'],
]);

/** The steps a name stands for; none for a name Asciidoctor does not know. */
function stepsOf(name: string, place: 'block' | 'inline'): readonly Substitution[] {
  const full = place === 'inline' ? (LETTERS.get(name) ?? name) : name;
  if (place === 'inline' && full === 'verbatim') return BASIC;
  return GROUPS.get(full) ?? EVERY.filter((step) => step === full);
}

/**
 * The steps a `subs` attribute asks for (`Substitutors.resolveSubs`): those it names, or with `+` and `-` the usual ones
 * with some added in front or behind, or taken away.
 *
 * @param written - The value of the attribute; without one the usual steps stay.
 * @param usual - What is done to such a block when it says nothing.
 * @param place - Whether the names are those of a block or of a passthrough inside a line.
 * @returns The steps, in order.
 */
export function resolveSubstitutions(written: string | undefined, usual: readonly Substitution[], place: 'block' | 'inline' = 'block'): readonly Substitution[] {
  if (written === undefined || written === '') return usual;
  let steps: Substitution[] | null = null;
  for (const name of written.replaceAll(' ', '').split(',')) {
    if (name.startsWith('+')) steps = [...(steps ?? usual), ...stepsOf(name.slice(1), place)];
    else if (name.startsWith('-')) steps = (steps ?? [...usual]).filter((step) => !stepsOf(name.slice(1), place).includes(step));
    else if (name.endsWith('+')) steps = [...stepsOf(name.slice(0, -1), place), ...(steps ?? usual)];
    else steps = [...(steps ?? []), ...stepsOf(name, place)];
  }
  return [...new Set(steps)];
}

/**
 * Whether a cross reference between angle brackets counts in a text: only once the brackets are escaped does the step
 * for macros know them.
 *
 * @param steps - The steps of the text, in order.
 * @returns False where `<<id>>` stays as it is.
 */
export function readsCrossReferences(steps: readonly Substitution[]): boolean {
  const escaped = steps.indexOf('specialcharacters');
  return escaped !== -1 && escaped < steps.indexOf('macros');
}

const PLAIN_STEPS: ReadonlySet<Substitution> = new Set(['specialcharacters', 'callouts']);

/**
 * Whether a text can hold any inline markup.
 *
 * @param steps - The steps of the text.
 * @returns False for code, whose steps only escape it and number its callouts.
 */
export function readsMarkup(steps: readonly Substitution[]): boolean {
  return steps.some((step) => !PLAIN_STEPS.has(step));
}
