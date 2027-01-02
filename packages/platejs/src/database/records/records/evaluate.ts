import type { ScalarValue } from '../../data';
import {
  add,
  isZero,
  multiply,
  negate,
  parseDecimal,
  quotient,
  subtract,
  ZERO,
} from '../../decimal';
import {
  callFunction,
  functionNamed,
  FUNCTIONS,
  MISSING,
} from '../../functions';
import {
  BUDGET,
  BudgetError,
  charge,
  compareValues,
  display,
  failure,
  isDecimal,
  isError,
  isList,
  toDecimal,
  truthy,
  VALUE,
} from '../../values';
import { FILE_METHODS, parseFormula, unwrapMemberChain } from './parser';
import {
  DEFAULT_MAX_CONCAT_LENGTH,
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  fileProperty,
  formatFormulaScalar,
  isFormulaMatrix,
  toScalar,
  toValue,
  type FormulaAstNode,
  type FormulaEvalContext,
  type FormulaEvalResult,
  type FormulaLimits,
  type FormulaMatrixValue,
  type FormulaScalar,
} from './scalars';

type Mode = 'aggregate' | 'matrix' | 'scalar' | 'vector';
type NodeOf<Kind> = Extract<FormulaAstNode, { kind: Kind }>;
/** Rows and columns. Only a function that asks for them can read one. */
class Grid {
  readonly rows: ReadonlyArray<readonly ScalarValue[]>;
  constructor(rows: ReadonlyArray<readonly ScalarValue[]>) {
    this.rows = rows;
  }
}

const NAME = failure('#NAME?');
const REF = failure('#REF!');
const BINDINGS: Readonly<Record<string, Mode>> = {
  a: 'aggregate',
  g: 'matrix',
  m: 'matrix',
  n: 'scalar',
  s: 'scalar',
  v: 'vector',
};
/**
 * How many arguments a function takes, and how it binds each one. The last letter repeats. `a` reads every cell of a
 * column, `v` one line of cells, `m` rows and columns, `g` the same but no single value, `s` one value, and `n` a number
 * that may be left out. `XLOOKUP` runs its fourth argument only when it finds nothing.
 */
const SIGNATURES: Readonly<Record<string, readonly [number, number, string]>> =
  {
    ABS: [0, 255, 's'],
    AVG: [0, 255, 'a'],
    CONCAT: [0, 255, 's'],
    CONTAINS: [0, 255, 's'],
    COUNT: [0, 255, 'a'],
    COUNTIF: [2, 2, 'ms'],
    INDEX: [2, 3, 'gnn'],
    LEN: [0, 255, 's'],
    LOWER: [0, 255, 's'],
    MATCH: [2, 3, 'svn'],
    MAX: [0, 255, 'a'],
    MEAN: [0, 255, 'a'],
    MIN: [0, 255, 'a'],
    NUMBER: [0, 255, 's'],
    PMT: [3, 5, 'n'],
    ROUND: [0, 255, 's'],
    STRING: [0, 255, 's'],
    SUM: [0, 255, 'a'],
    SUMIF: [2, 3, 'msm'],
    UNIQUE: [1, 1, 'm'],
    UPPER: [0, 255, 's'],
    XLOOKUP: [3, 6, 'svm-nn'],
  };
const METHODS = new Set([
  'abs',
  'avg',
  'contains',
  'count',
  'endsWith',
  'join',
  'lower',
  'max',
  'mean',
  'min',
  'round',
  'startsWith',
  'sum',
  'toFixed',
  'trim',
  'upper',
]);

/** Whether a function reads a whole column when its argument names one. */
export const isAggregateName = (name: string): boolean => {
  const key = name.toUpperCase();
  return Object.hasOwn(SIGNATURES, key) && SIGNATURES[key][2] === 'a';
};

class Evaluator {
  readonly budget;
  private readonly context: FormulaEvalContext;
  private readonly maxDepth: number;

  constructor(context: FormulaEvalContext, limits: FormulaLimits | undefined) {
    this.budget = {
      maxText: limits?.maxConcatLength ?? DEFAULT_MAX_CONCAT_LENGTH,
      steps: limits?.maxSteps ?? DEFAULT_MAX_STEPS,
    };
    this.context = context;
    this.maxDepth = context.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH;
  }

  /** One value. Rows and columns are none. */
  scalar(node: FormulaAstNode, depth: number): ScalarValue {
    const value = this.run(node, 'scalar', depth);
    return value instanceof Grid ? VALUE : value;
  }

  private run(
    node: FormulaAstNode,
    mode: Mode,
    depth: number
  ): Grid | ScalarValue {
    charge(this.budget);
    if (depth > this.maxDepth) throw new BudgetError();
    const { context } = this;
    const options = { inAggregate: mode !== 'scalar', mode };
    switch (node.kind) {
      case 'null':
      case 'omitted': {
        return null;
      }
      case 'boolean':
      case 'string': {
        return node.value;
      }
      case 'decimal': {
        const isLong = /^0*[1-9]\d{26}/.test(node.value);
        return (
          parseDecimal(node.value) ?? (isLong ? failure('#BUDGET!') : VALUE)
        );
      }
      case 'cell': {
        if (context.resolveCell) return toValue(context.resolveCell(node.ref));
        return read(context.resolveField?.(node.ref, options), REF);
      }
      case 'identifier': {
        return read(context.resolveField?.(node.name, options), NAME);
      }
      case 'range': {
        const isGrid = mode === 'matrix' || mode === 'vector';
        return isGrid && context.resolveRangeMatrix
          ? read(context.resolveRangeMatrix(node.from, node.to), REF)
          : read(context.resolveRange?.(node.from, node.to), REF);
      }
      case 'sheetRef': {
        const { ref, sheet, to } = node;
        const target = { ...options, ...(to ? { to } : {}) };
        return read(context.resolveSheetRef?.(sheet, ref, target), REF);
      }
      case 'unary': {
        const value = this.scalar(node.operand, depth + 1);
        if (isError(value)) return value;
        if (node.op === '!') return !truthy(value);
        const number = toDecimal(value);
        return (number && node.op === '-' ? negate(number) : number) ?? VALUE;
      }
      case 'binary': {
        return this.binary(node, depth + 1);
      }
      case 'member': {
        return this.member(node, depth + 1);
      }
      case 'method': {
        return this.method(node, depth + 1);
      }
      case 'call': {
        return this.call(node, mode, depth + 1);
      }
      default: {
        return VALUE;
      }
    }
  }

  private binary({ left, op, right }: NodeOf<'binary'>, depth: number) {
    const a = this.scalar(left, depth);
    if (isError(a)) return a;
    const isLogic = op === '&&' || op === '||';
    if (isLogic && truthy(a) === (op === '||')) return op === '||';
    const b = this.scalar(right, depth);
    if (isError(b)) return b;
    if (isLogic) return truthy(b);
    const isEquality = op === '=' || op === '==' || op === '!=';
    if (isEquality || op.startsWith('<') || op.startsWith('>')) {
      const asksForNull =
        isEquality && (left.kind === 'null' || right.kind === 'null');
      if (
        this.context.strictNullComparison &&
        (a === null || b === null) &&
        !asksForNull
      ) {
        return VALUE;
      }
      const side = compareValues(a, b);
      if (op === '!=') return side !== 0;
      if (side === 0) return op.endsWith('=');
      return op.startsWith(side < 0 ? '<' : '>');
    }
    const [x, y] = [toDecimal(a), toDecimal(b)];
    if (!x || !y) {
      if (op !== '+' || (typeof a !== 'string' && typeof b !== 'string')) {
        return VALUE;
      }
      const text = display(a) + display(b);
      if (text.length > this.budget.maxText) throw new BudgetError();
      return text;
    }
    if (op === '/' && isZero(y)) return failure('#DIV/0!');
    const answer =
      op === '+'
        ? add(x, y)
        : op === '-'
          ? subtract(x, y)
          : op === '*'
            ? multiply(x, y)
            : quotient(x, y);
    if (!answer) throw new BudgetError();
    return answer;
  }

  private size(value: ScalarValue, other: ScalarValue): ScalarValue {
    if (isError(value)) return value;
    return typeof value === 'string' || isList(value)
      ? { m: value.length, s: 0 }
      : other;
  }

  /** A path such as `file.name`, `note.tags.length` or `this.file.path`. */
  private member(node: NodeOf<'member'>, depth: number): ScalarValue {
    const { context } = this;
    const isLength = node.property === 'length';
    const names = unwrapMemberChain(node) ?? [];
    const path = isLength ? names.slice(0, -1) : names;
    const [root, name, part] = path;
    const isKnown = ['file', 'formula', 'note', 'this'].includes(names[0]);
    if (names.length > 0 && !isKnown && context.resolveMember) {
      const direct = context.resolveMember(names);
      if (direct !== undefined) return toValue(direct);
      const owner = path.length > 1 && isLength && context.resolveMember(path);
      if (owner === false || owner === undefined) return NAME;
      const other = context.strictNullComparison ? VALUE : ZERO;
      return this.size(toValue(owner), other);
    }
    let found: Grid | ScalarValue;
    if (path.length === 1) found = read(context.resolveField?.(root), NAME);
    else if (root === 'formula') {
      found = read(context.resolveFormula?.(name), NAME);
    } else if (root === 'note') {
      found = read(context.resolveField?.(name), null);
    } else if (root === 'file') {
      found = toValue(fileProperty(context.file, name));
    } else if (root === 'this' && context.resolveThis) {
      found = toValue(context.resolveThis(path.slice(1)));
    } else if (root === 'this') {
      const file = name === 'file' ? context.currentFile : null;
      found = part ? toValue(fileProperty(file, part)) : null;
    } else {
      found = this.scalar(node.object, depth);
      if (!isLength) return isError(found) ? found : null;
    }
    if (found instanceof Grid) return VALUE;
    return isLength ? this.size(found, ZERO) : found;
  }

  private method(node: NodeOf<'method'>, depth: number): ScalarValue {
    const owner = unwrapMemberChain(node.object)?.join('.');
    const part = FILE_METHODS.get(node.method);
    const isFile = owner === 'file' || owner === 'this.file';
    let target: ScalarValue = null;
    if (isFile) {
      const { currentFile, file } = this.context;
      const meta = owner === 'file' ? file : currentFile;
      target = (part && meta?.[part]) ?? (part === 'folder' ? '' : []);
    } else target = this.scalar(node.object, depth);
    if (isError(target)) return target;
    const args = node.args.map((arg) => this.scalar(arg, depth));
    const failed = args.find(isError);
    if (failed) return failed;
    if (isFile ? !part : !METHODS.has(node.method)) return NAME;
    const name = node.method.toUpperCase();
    if (isAggregateName(name)) return this.apply(name, [target]);
    // Digits that are no number count as none.
    const isRounding = name === 'ROUND' || name === 'TOFIXED';
    const rest = isRounding ? [toDecimal(args[0] ?? null) ?? ZERO] : args;
    return this.apply(name, [target, ...rest]);
  }

  private call(
    node: NodeOf<'call'>,
    mode: Mode,
    depth: number
  ): Grid | ScalarValue {
    const name = node.name.toUpperCase();
    const { args } = node;
    switch (name) {
      case 'IF': {
        if (args.length < 2 || args.length > 3) return VALUE;
        const test = this.scalar(args[0], depth);
        if (isError(test)) return test;
        const branch = args[truthy(test) ? 1 : 2];
        return branch ? this.run(branch, mode, depth) : null;
      }
      case 'IFERROR':
      case 'IFNA': {
        if (args.length !== 2) return VALUE;
        const value = this.scalar(args[0], depth);
        const isCaught =
          isError(value) && (name === 'IFERROR' || value.error === '#N/A');
        return isCaught ? this.run(args[1], mode, depth) : value;
      }
      case 'AND':
      case 'OR': {
        for (const arg of args) {
          const value = this.scalar(arg, depth);
          if (isError(value)) return value;
          if (truthy(value) === (name === 'OR')) return name === 'OR';
        }
        return name === 'AND';
      }
      case 'NOT': {
        const value = args[0] ? this.scalar(args[0], depth) : null;
        return isError(value) ? value : !truthy(value);
      }
      case 'COALESCE': {
        for (const arg of args) {
          const value = this.scalar(arg, depth);
          if (value !== null && value !== '') return value;
        }
        return null;
      }
      default: {
        return this.eager(node, name, mode, depth);
      }
    }
  }

  private eager(
    { args }: NodeOf<'call'>,
    name: string,
    mode: Mode,
    depth: number
  ): Grid | ScalarValue {
    const signature = Object.hasOwn(SIGNATURES, name) ? SIGNATURES[name] : null;
    const [min, max, letters] = signature ?? [0, 255, 's'];
    if (args.length < min || args.length > max) return VALUE;
    const values: ScalarValue[] = [];
    for (const [at, arg] of args.entries()) {
      const letter = letters[at] ?? letters.at(-1) ?? 's';
      const isRange = letter === 'g' || letter === 'm' || letter === 'v';
      if (letter === '-' || (arg.kind === 'omitted' && letter !== 's')) {
        values.push(null);
        continue;
      }
      const bound = this.run(arg, BINDINGS[letter], depth);
      if (bound instanceof Grid) {
        if (letter === 's' || letter === 'n') return VALUE;
        values.push(bound.rows);
      } else if (isError(bound)) return bound;
      else if (isRange && isList(bound)) {
        values.push(bound.map((cell) => [cell]));
      } else if (letter === 'g' || (letter === 'n' && !toDecimal(bound))) {
        return VALUE;
      } else values.push(isRange ? [[bound]] : bound);
    }
    if (!signature) return NAME;
    const answer = this.apply(name, values);
    const other = args[3];
    return answer === MISSING && other && other.kind !== 'omitted'
      ? this.run(other, mode, depth)
      : answer;
  }

  private apply(name: string, args: readonly ScalarValue[]): ScalarValue {
    const at = functionNamed(name);
    const [min, max] = FUNCTIONS[at];
    const given = Array.from(
      { length: Math.max(min, Math.min(max, args.length)) },
      (_, i) => args[i] ?? null
    );
    // No digits before the point: a spreadsheet rounds there, this dialect never did.
    const digits = given[1] ?? null;
    if (name === 'ROUND' && isDecimal(digits) && digits.m < 0) given[1] = ZERO;
    const answer = callFunction(at, given, this.budget);
    // A spent budget ends the formula, so that `IFERROR` can't hide it. `PMT` answers with its own limit.
    if (answer === BUDGET && name !== 'PMT') throw new BudgetError();
    return answer;
  }
}

/** What a resolver gave. `other` stands in when the context has no such resolver. */
function read(
  raw: FormulaMatrixValue | FormulaScalar | undefined,
  other: ScalarValue
): Grid | ScalarValue {
  if (raw === undefined) return other;
  return isFormulaMatrix(raw)
    ? new Grid(raw.rows.map((row) => row.map(toValue)))
    : toValue(raw);
}

/** Evaluates formula ast from `ast`, `context`, `limits` deterministically in the records formula and workbook engine. */
export function evaluateFormulaAst(
  ast: FormulaAstNode,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const evaluator = new Evaluator(context, limits);
  const { steps } = evaluator.budget;
  let value: FormulaScalar;
  try {
    value = toScalar(evaluator.scalar(ast, 0));
  } catch (error) {
    if (!(error instanceof BudgetError)) throw error;
    value = { error: '#BUDGET!' };
  }
  return {
    display: formatFormulaScalar(value),
    steps: steps - evaluator.budget.steps,
    value,
  };
}

/** Evaluates formula from `source`, `context`, `limits` deterministically in the records formula and workbook engine. */
export function evaluateFormula(
  source: string,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const parsed = parseFormula(source, limits);
  if (parsed.ok) return evaluateFormulaAst(parsed.ast, context, limits);
  const value = { error: parsed.error };
  return { display: parsed.error, steps: 0, value };
}
