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

type Operand = string | number | boolean | null;

/** What one side of a comparison stands for: text in quotes, a number, true, false or nothing. */
function operandOf(side: string, attributes: DocumentAttributes): Operand {
  const isQuoted = (side[0] === '"' || side[0] === "'") && side.endsWith(side[0]);
  const text = attributes.substitute(isQuoted ? side.slice(1, -1) : side, 'drop') ?? '';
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

/**
 * Whether a directive is written so that Asciidoctor opens a region with it. It does no more than skip the line of
 * another.
 *
 * @param directive - A conditional directive other than `endif`.
 * @returns False for an `ifdef` without a name, and for an `ifeval` with one or without a comparison.
 */
export function isWellFormed(directive: Directive): boolean {
  return directive.name === 'ifeval' ? directive.target === '' && comparisonOf(directive.text) !== null : directive.target !== '';
}

/**
 * Decides a condition (`PreprocessorReader.preprocessConditionalDirective`).
 *
 * @param directive - A well-formed `ifdef`, `ifndef` or `ifeval`.
 * @param attributes - The attributes at its line.
 * @param answers - What it finds in place of what is there, to read what the render skips.
 * @returns Whether the lines below it are read, and what that depends on.
 */
export function decideCondition(directive: Directive, attributes: DocumentAttributes, answers: ConditionAnswers): ConditionOutcome {
  if (directive.name === 'ifeval') {
    const [left, operator, right] = comparisonOf(directive.text) ?? ['', '==', ''];
    const comparison = directive.text.trim();
    const isMet = answers.get(comparison) ?? compare(operandOf(left, attributes), operator, operandOf(right, attributes));
    return { isMet, opposite: new Map([[comparison, !isMet]]) };
  }
  const target = directive.target.toLowerCase();
  const delimiter = /[,+]/.exec(target)?.[0];
  const names = delimiter === undefined ? [target] : target.split(delimiter);
  const isSet = (name: string): boolean => answers.get(name) ?? attributes.has(name);
  const isMet = delimiter === '+' ? names.every(isSet) : names.some(isSet);
  // Whether any name or all of them decide, it is those that agree with the outcome that made it.
  return { isMet: isMet === (directive.name === 'ifdef'), opposite: new Map(names.filter((name) => isSet(name) === isMet).map((name) => [name, !isMet])) };
}
