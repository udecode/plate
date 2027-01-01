import type { ErrorValue, ScalarValue } from '../../database/data';
import { toNumber } from '../../database/decimal';
import { compileFormula, runFormula } from '../../database/formula-vm';
import { summaryNamed } from '../../database/functions';
import {
  type Budget,
  BudgetError,
  charge,
  display,
  isDecimal,
  isError,
  isList,
  scalarOf,
  truthy,
} from '../../database/values';
import { isPrototypeKey } from '../../internal/engine-kit';
import { utf8ByteLength } from '../values';
import type { SupertagDocumentRecord } from './document';
import { expandSupertagDescendants, propertyReader } from './schema';
import {
  type SupertagSchemaRegistry,
  isScalarList,
  normalizeSupertagId,
} from './schema-types';

/** Limits of one formula. Each has a default and a maximum that a caller cannot raise. */
export interface InlineFormulaLimits {
  readonly maxAstDepth?: number;
  readonly maxAstNodes?: number;
  readonly maxExpressionLength?: number;
  readonly maxOutputBytes?: number;
  /** Instructions and scanned documents together. */
  readonly maxSteps?: number;
}

/** What a formula answers with. */
export type InlineFormulaValue = boolean | number | string | null;

/** Why a formula has no answer. A server uses `denied-field` for a field that its viewer may not read. */
export type InlineFormulaErrorCode =
  | 'cycle'
  | 'denied-field'
  | 'div-zero'
  | 'forbidden-ident'
  | 'invalid-syntax'
  | 'limit-exceeded'
  | 'type-error';

/** The answer of a formula and its text. */
export interface InlineFormulaEvalResult {
  readonly errorCode?: InlineFormulaErrorCode;
  readonly errorMessage?: string;
  readonly formatted: string;
  readonly ok: boolean;
  readonly stepsUsed: number;
  readonly value: InlineFormulaValue;
}

/** What a formula can read. It sees every property of these documents, so a server redacts them first. */
export interface InlineFormulaContext {
  readonly currentDoc?: SupertagDocumentRecord;
  readonly docs?: readonly SupertagDocumentRecord[];
  readonly registry?: SupertagSchemaRegistry;
  readonly visited?: ReadonlySet<string>;
}

/** The default and the maximum of each limit. */
const LIMITS = {
  maxAstDepth: [16, 24],
  maxAstNodes: [128, 256],
  maxExpressionLength: [512, 1024],
  maxOutputBytes: [4096, 8192],
  maxSteps: [2000, 5000],
} as const;
const FUNCTIONS = new Set([
  'avg',
  'coalesce',
  'concat',
  'count',
  'if',
  'len',
  'lower',
  'max',
  'min',
  'round',
  'sum',
  'upper',
]);
/** Words that mean the same in every place, in the spelling of the engine. */
const WORDS = new Map([
  ['and', '&&'],
  ['false', 'false'],
  ['not', '!'],
  ['null', 'null'],
  ['or', '||'],
  ['true', 'true'],
]);
/** Nothing in a formula could reach these. Whoever writes one is trying to, so they are refused even in a branch that never runs. */
const RUNTIME_NAMES = new Set([
  'Function',
  'document',
  'eval',
  'fetch',
  'global',
  'globalThis',
  'import',
  'process',
  'require',
  'self',
  'window',
]);
const TOKEN =
  /\s*(?:(?<number>\d+(?:\.\d+)?)|(?<text>"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*')|#(?<tag>[\w-]+)|(?<name>[A-Za-z_][\w-]*)|(?<op>&&|\|\||[!<=>]=|[-!()*+,./<=>])|(?<other>[^]))/g;

class FormulaFaultError extends Error {
  override readonly name = 'FormulaFaultError';
  readonly code: InlineFormulaErrorCode;
  constructor(code: InlineFormulaErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
/** What the engine refused, in the codes of this module. */
const toFault = ({ error }: ErrorValue): Error => {
  if (error === '#BUDGET!') return new BudgetError();
  return error === '#DIV/0!'
    ? new FormulaFaultError('div-zero', 'Division by zero.')
    : new FormulaFaultError('type-error', 'A value has the wrong type.');
};

type Row = SupertagDocumentRecord | undefined;
type Evaluate = (row: Row) => ScalarValue;

/**
 * Puts a formula in the language of the shared engine. Each text, property and aggregate becomes `prop("n")`, so the
 * engine sees no name that a user wrote, and `#tag.field where …` needs no syntax of its own in there.
 */
const readFormula = (
  source: string,
  context: InlineFormulaContext,
  limitOf: (name: keyof typeof LIMITS) => number,
  budget: Budget
): Evaluate => {
  const { currentDoc, docs = [], registry } = context;
  const tokens = Array.from(source.matchAll(TOKEN), ({ groups = {} }) => {
    const [kind, text] = Object.entries(groups).find(
      (entry) => entry[1] !== undefined
    ) as [string, string];
    return { kind, text };
  });
  let at = 0;
  let nodes = 0;
  const syntaxError = (): never => {
    throw new FormulaFaultError(
      'invalid-syntax',
      at < tokens.length
        ? `Unexpected "${tokens[at].text}" in the formula.`
        : 'The formula ends too early.'
    );
  };
  const isAt = (kind: string, text?: string, place = at): boolean =>
    tokens[place]?.kind === kind &&
    (text === undefined || tokens[place].text.toLowerCase() === text);
  const takeName = (): string => {
    if (!isAt('name')) syntaxError();
    const { text } = tokens[at];
    if (RUNTIME_NAMES.has(text) || isPrototypeKey(text)) {
      throw new FormulaFaultError(
        'forbidden-ident',
        `Forbidden identifier "${text}".`
      );
    }
    at += 1;
    return text;
  };

  const readProperty = propertyReader(registry);
  const read = (doc: Row, field: string): ScalarValue => {
    if (!doc) return null;
    if (field === 'title' || field === 'docId') return doc[field];
    const { value } = readProperty(doc, field);
    return isScalarList(value) ? value.join(', ') : scalarOf(value);
  };

  /** `#tag.field where …)`, after the name of the aggregate and its parenthesis. */
  const aggregate = (name: string): Evaluate => {
    const tag = normalizeSupertagId(tokens[at].text);
    if (!tag) syntaxError();
    at += 1;
    let field = '';
    if (isAt('op', '.')) {
      at += 1;
      field = takeName();
    }
    let where: Evaluate | null = null;
    if (isAt('name', 'where')) {
      at += 1;
      where = expression();
    }
    if (!isAt('op', ')') || (!field && name !== 'count')) syntaxError();
    at += 1;
    const tags = registry ? expandSupertagDescendants(registry, tag) : [tag];
    const summarize = summaryNamed(name);
    return () => {
      const values: ScalarValue[] = [];
      for (const doc of docs) {
        const hasTag = doc.supertags.some((id) =>
          tags.includes(normalizeSupertagId(id))
        );
        // A run of `where` pays for its document itself.
        if (!hasTag || !where) charge(budget);
        if (!hasTag) continue;
        const fits = where ? where(doc) : true;
        if (isError(fits)) return fits;
        if (!truthy(fits)) continue;
        const value = name === 'count' || read(doc, field);
        const isCounted = name === 'count' || isDecimal(value);
        if (isCounted || isError(value)) values.push(value);
      }
      return summarize?.(values) ?? null;
    };
  };

  /** Reads to the end, or to the parenthesis that closes the aggregate around it. */
  const expression = (): Evaluate => {
    const inputs: Evaluate[] = [];
    let text = '';
    let depth = 0;
    const load = (input: Evaluate): void => {
      text += ` prop("${inputs.push(input) - 1}")`;
    };
    while (at < tokens.length) {
      const { kind, text: word } = tokens[at];
      const isBracket = kind === 'op' && '(),'.includes(word);
      if (!isBracket) nodes += 1;
      if (nodes > limitOf('maxAstNodes')) throw new BudgetError();
      if (kind === 'name') {
        const name = takeName();
        const lower = name.toLowerCase();
        const known = WORDS.get(lower);
        if (known) text += ` ${known}`;
        else if (isAt('op', '.')) {
          at += 1;
          const field = takeName();
          if (name !== 'this' && name !== 'row') {
            throw new FormulaFaultError(
              'forbidden-ident',
              `Unknown formula object "${name}".`
            );
          }
          load((row) => read(name === 'this' ? currentDoc : row, field));
        } else if (!isAt('op', '(')) load((row) => read(row, name));
        else if (summaryNamed(lower) && isAt('tag', undefined, at + 1)) {
          at += 1;
          load(aggregate(lower));
        } else if (FUNCTIONS.has(lower) && lower !== 'count') {
          text += ` ${lower}`;
        } else {
          throw new FormulaFaultError(
            'forbidden-ident',
            `Unsupported formula function "${name}".`
          );
        }
        continue;
      }
      if (kind === 'text') {
        const value = word
          .slice(1, -1)
          .replaceAll(/\\([^])/g, (_, char) => (char === 'n' ? '\n' : char));
        load(() => value);
      } else if (kind === 'number' || (kind === 'op' && word !== '.')) {
        if (word === '(') depth += 1;
        if (word === ')') depth -= 1;
        if (depth < 0) break;
        text += ` ${word}`;
      } else syntaxError();
      at += 1;
    }
    const program = compileFormula(text, {
      maxDepth: limitOf('maxAstDepth'),
      maxLength: Infinity,
      maxStack: limitOf('maxAstNodes'),
    });
    if (program.problem) {
      const [answer] = program.constants;
      throw isError(answer) && answer.error === '#BUDGET!'
        ? toFault(answer)
        : new FormulaFaultError(
            'invalid-syntax',
            'The formula is not complete.'
          );
    }
    return (row) => {
      // An aggregate pays for each document, so nothing reads one before its branch runs.
      const frame = program.refs.map(
        ({ name }) =>
          () =>
            inputs[Number(name)](row)
      );
      return runFormula(program, frame, budget);
    };
  };

  const evaluate = expression();
  if (at < tokens.length) syntaxError();
  return evaluate;
};

/**
 * Evaluates an inline formula such as `=sum(#deal.amount where stage == "won")`. It runs on the formula engine of
 * `platejs/database`, so numbers are exact decimals with 12 digits after the point. Values of two types are never equal.
 */
export const evaluateInlineFormula = (
  expression: string,
  context: InlineFormulaContext,
  limits?: InlineFormulaLimits
): InlineFormulaEvalResult => {
  const limitOf = (name: keyof typeof LIMITS): number => {
    const [preset, most] = LIMITS[name];
    return Math.max(1, Math.min(limits?.[name] ?? preset, most));
  };
  const budget: Budget = {
    isStrict: true,
    maxText: limitOf('maxOutputBytes'),
    steps: limitOf('maxSteps'),
  };
  const source =
    typeof expression === 'string'
      ? expression.trim().replace(/^=/, '').trim()
      : '';
  const { currentDoc, visited } = context;
  const identity = currentDoc ? `${currentDoc.docId}:${source}` : source;
  try {
    if (!source) {
      throw new FormulaFaultError(
        'invalid-syntax',
        'Formula expression is empty.'
      );
    }
    if (source.length > limitOf('maxExpressionLength')) throw new BudgetError();
    if (visited?.has(identity)) {
      throw new FormulaFaultError(
        'cycle',
        'Formula evaluation cycle detected.'
      );
    }
    const value = readFormula(source, context, limitOf, budget)(currentDoc);
    if (isError(value)) throw toFault(value);
    const formatted = display(value);
    if (utf8ByteLength(formatted) > budget.maxText) throw new BudgetError();
    return {
      formatted,
      ok: true,
      stepsUsed: limitOf('maxSteps') - budget.steps,
      value: isDecimal(value)
        ? toNumber(value)
        : isList(value)
          ? formatted
          : value,
    };
  } catch (error) {
    const fault =
      error instanceof BudgetError
        ? new FormulaFaultError(
            'limit-exceeded',
            'The formula needs more than its limits allow.'
          )
        : error;
    if (!(fault instanceof FormulaFaultError)) throw error;
    return {
      errorCode: fault.code,
      errorMessage: fault.message,
      formatted: '',
      ok: false,
      stepsUsed: limitOf('maxSteps') - budget.steps,
      value: null,
    };
  }
};
