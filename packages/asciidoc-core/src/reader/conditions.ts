import type { DocumentAttributes } from './document-attributes';
import type { Directive } from './line-grammar';

/**
 * What conditions are to find, whatever the document says: by the name of an attribute whether it is set, and by the text
 * of a comparison, as in `"{x}" == "1"`, whether it holds.
 */
export type ConditionAnswers = ReadonlyMap<string, boolean>;

/** What a condition of a conditional directive says about the lines below it. */
export interface ConditionOutcome {
  /** Whether the lines below it are read. */
  readonly isMet: boolean;
  /** What conditions would have to find for the opposite outcome. */
  readonly opposite: ConditionAnswers;
}

const OPERATORS = new Set(['==', '!=', '<=', '>=', '<', '>']);

/** A text without the spaces around it, which alone Asciidoctor leaves out next to an operator. */
const withoutSpaces = (text: string): string => text.replace(/^ +/, '').replace(/(?<! ) +$/, '');

/** The two sides and the operator of a comparison (`EvalExpressionRx`). */
function comparisonOf(text: string): readonly [string, string, string] | null {
  const expression = text.trim();
  for (let at = 1; at < expression.length - 1; at++) {
    for (const length of [2, 1]) {
      const operator = expression.slice(at, at + length);
      if (!OPERATORS.has(operator) || at + length >= expression.length) continue;
      return [withoutSpaces(expression.slice(0, at)), operator, withoutSpaces(expression.slice(at + length))];
    }
  }
  return null;
}

/** Decides a condition with the attributes at its line, and with what it finds in place of what is there. */
export type Condition = (attributes: DocumentAttributes, answers: ConditionAnswers) => ConditionOutcome;

type Operand = string | number | boolean | null;

/** What one side of a comparison stands for: text in quotes, a number, true, false or nothing. */
function operandOf(side: string, attributes: DocumentAttributes): Operand {
  const isQuoted = (side[0] === '"' || side[0] === "'") && side.endsWith(side[0]);
  const text = attributes.substitute(isQuoted ? side.slice(1, -1) : side, 'drop');
  if (isQuoted) return text;
  if (text === '') return null;
  if (text === 'true' || text === 'false') return text === 'true';
  if (text.trimEnd() === '') return ' ';
  return text.includes('.') ? Number.parseFloat(text) : Number.parseInt(text, 10);
}

function compare(left: Operand, operator: string, right: Operand): boolean {
  if ((typeof left === 'boolean') !== (typeof right === 'boolean')) return false;
  if (operator === '==') return left === right;
  if (operator === '!=') return left !== right;
  const isText = typeof left === 'string' && typeof right === 'string';
  const [low, high] = isText ? [left, right] : [Number(left), Number(right)];
  if (operator === '<') return low < high;
  if (operator === '>') return low > high;
  return operator === '<=' ? low <= high : low >= high;
}

/** The condition of an `ifeval`. */
const byComparison = (comparison: string, [left, operator, right]: readonly [string, string, string]): Condition => (attributes, answers) => {
  const isMet = answers.get(comparison) ?? compare(operandOf(left, attributes), operator, operandOf(right, attributes));
  return { isMet, opposite: new Map([[comparison, !isMet]]) };
};

/** The condition of an `ifdef` or `ifndef`. */
const byNames = (target: string, isMetWhenSet: boolean): Condition => (attributes, answers) => {
  const delimiter = /[,+]/.exec(target)?.[0];
  const names = delimiter === undefined ? [target] : target.split(delimiter);
  const isSet = (name: string): boolean => answers.get(name) ?? attributes.has(name);
  const isMet = delimiter === '+' ? names.every(isSet) : names.some(isSet);
  // Whether any name or all of them decide, it is those that agree with the outcome that made it.
  return { isMet: isMet === isMetWhenSet, opposite: new Map(names.filter((name) => isSet(name) === isMet).map((name) => [name, !isMet])) };
};

/**
 * Reads the condition of a directive (`PreprocessorReader.preprocessConditionalDirective`).
 *
 * @param directive - An `ifdef`, `ifndef` or `ifeval`.
 * @returns Null for one Asciidoctor opens no region with and only skips the line of: an `ifdef` without a name, and an
 *   `ifeval` with one or without a comparison.
 */
export function conditionOf({ name, target, text }: Directive): Condition | null {
  if (name !== 'ifeval') return target === '' ? null : byNames(target.toLowerCase(), name === 'ifdef');
  const comparison = target === '' ? comparisonOf(text) : null;
  return comparison && byComparison(text.trim(), comparison);
}
