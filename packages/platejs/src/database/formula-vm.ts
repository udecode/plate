import { type ErrorCode, isReserved, type ScalarValue } from './data';
import {
  add,
  isZero,
  modulo,
  multiply,
  negate,
  quotient,
  subtract,
} from './decimal';
import { callFunction, FUNCTIONS, functionNamed, power } from './functions';
import {
  BUDGET,
  type Budget,
  BudgetError,
  compareValues,
  failure,
  isError,
  isList,
  joinText,
  toDecimal,
  truthy,
  VALUE,
} from './values';

/** A name in a formula. The caller says what it holds, so one engine serves rows, notes and sheets. */
export interface FormulaRef {
  readonly kind: 'field' | 'file' | 'formula' | 'sheet' | 'this';
  readonly name: string;
}
const LIMITS = {
  maxLength: 2048,
  maxDepth: 32,
  maxStack: 64,
  maxSteps: 10_000,
  maxText: 16_384,
};
export type FormulaLimits = Partial<Readonly<typeof LIMITS>>;
interface Code {
  readonly code: Int32Array;
  readonly constants: readonly ScalarValue[];
}
interface Program extends Code {
  readonly refs: readonly FormulaRef[];
  /** Where the code names a ref. */
  readonly loads: readonly number[];
  /** Why the text is no formula. Such a program answers with its error. */
  readonly problem?: string;
}

const NAME = failure('#NAME?');
const DIV = failure('#DIV/0!');
const CYCLE = failure('#CYCLE!');

const Op = {
  Return: 0,
  Const: 1,
  Load: 2,
  Call: 3,
  Fail: 4,
  // Two values in, one out.
  Add: 5,
  Subtract: 6,
  Multiply: 7,
  Divide: 8,
  Modulo: 9,
  Power: 10,
  Equal: 11,
  Unequal: 12,
  Less: 13,
  LessEqual: 14,
  Greater: 15,
  GreaterEqual: 16,
  // One in, one out.
  Negate: 17,
  Plus: 18,
  Not: 19,
  Truth: 20,
  Length: 21,
  Drop: 22,
  // Jumps. All of them go forward, so a program ends.
  Jump: 23,
  /** Takes the condition. Goes to `else` when it is false, and to the end with an error. */
  Branch: 24,
  /** These keep the value and jump when it settles the answer. Otherwise they drop it. */
  And: 25,
  Or: 26,
  IfError: 27,
  IfNa: 28,
  Coalesce: 29,
} as const;
type Op = (typeof Op)[keyof typeof Op];

type Kind = 'end' | 'name' | 'number' | 'op' | 'text';
/** Binding power and code of the operators between two values. */
const INFIX: Readonly<Record<string, readonly [number, Op]>> = {
  '||': [1, Op.Or],
  or: [1, Op.Or],
  '&&': [2, Op.And],
  and: [2, Op.And],
  '=': [3, Op.Equal],
  '==': [3, Op.Equal],
  '!=': [3, Op.Unequal],
  '<>': [3, Op.Unequal],
  '<': [4, Op.Less],
  '<=': [4, Op.LessEqual],
  '>': [4, Op.Greater],
  '>=': [4, Op.GreaterEqual],
  '+': [5, Op.Add],
  '-': [5, Op.Subtract],
  '*': [6, Op.Multiply],
  '/': [6, Op.Divide],
  '%': [6, Op.Modulo],
  '^': [8, Op.Power],
};
const PREFIX: Readonly<Record<string, Op>> = {
  '-': Op.Negate,
  '+': Op.Plus,
  '!': Op.Not,
  not: Op.Not,
};
const UNARY_POWER = 7;
const LAZY: Readonly<Record<string, Op>> = {
  AND: Op.And,
  OR: Op.Or,
  IFERROR: Op.IfError,
  IFNA: Op.IfNa,
  COALESCE: Op.Coalesce,
};
/** The functions that also work as `value.name()`. */
const METHOD =
  /^(?:abs|avg|ceil|contains|count|endsWith|floor|join|lower|max|mean|min|round|startsWith|sum|toFixed|toString|trim|upper)$/;
const FILE_METHODS: Readonly<Record<string, readonly [string, string]>> = {
  hasLink: ['links', 'HASLINK'],
  hasTag: ['tags', 'HASTAG'],
  inFolder: ['folder', 'INFOLDER'],
};
const CELL = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;
const cellName = (raw: string): string | null => {
  const match = CELL.exec(raw);
  return match && `${match[1].toUpperCase()}${match[2]}`;
};
const TOKEN =
  /[ \t\r\n]*(?:(\d+\.?\d*|\.\d+)|([A-Za-z_$][\w$]*)|(==|!=|<>|<=|>=|&&|\|\||[-+*/%^=<>!(),.:])|("(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^]|'')*')|($))/y;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t' };

class FormulaError extends Error {
  readonly code: ErrorCode;
  constructor(message: string, code: ErrorCode = '#VALUE!') {
    super(message);
    this.name = 'FormulaError';
    this.code = code;
  }
}
const own = <T>(map: Readonly<Record<string, T>>, key: string) =>
  Object.hasOwn(map, key) ? map[key] : undefined;

/** Reads a formula once, from left to right, and writes its code as it goes. There is no tree. */
class Compiler {
  readonly code: number[] = [];
  readonly constants: ScalarValue[] = [];
  readonly refs: FormulaRef[] = [];
  readonly loads: number[] = [];
  readonly #source: string;
  readonly #limits: typeof LIMITS;
  #at = 0;
  #kind: Kind = 'end';
  #text = '';
  #quote = '';
  #height = 0;

  constructor(source: string, limits: typeof LIMITS) {
    this.#source = source;
    this.#limits = limits;
    this.#next();
    this.#expression(0, 0);
    if (this.#kind !== 'end') this.#fail();
    this.#emit(0, Op.Return);
  }

  #fail(): never {
    throw new FormulaError(
      this.#kind === 'end'
        ? 'The formula ends too early'
        : `Unexpected "${this.#text}" before character ${this.#at + 1}`
    );
  }
  #next(): void {
    TOKEN.lastIndex = this.#at;
    const match = TOKEN.exec(this.#source);
    if (!match) {
      throw new FormulaError(`Cannot read character ${this.#at + 1}`);
    }
    const [, number, name, op, text] = match;
    this.#at = TOKEN.lastIndex;
    this.#quote = text?.[0] ?? '';
    this.#text = number ?? name ?? op ?? '';
    this.#kind = number ? 'number' : name ? 'name' : op ? 'op' : 'end';
    if (text === undefined) return;
    this.#kind = 'text';
    this.#text = text
      .slice(1, -1)
      .replaceAll(/\\([^])|''/g, (all, escaped?: string) =>
        escaped === undefined
          ? this.#quote === "'"
            ? "'"
            : all
          : (own(ESCAPES, escaped) ?? escaped)
      );
  }
  #is(op: string): boolean {
    return this.#kind === 'op' && this.#text === op;
  }
  #take(op: string): boolean {
    const isThere = this.#is(op);
    if (isThere) this.#next();
    return isThere;
  }
  #expect(op: string): void {
    if (!this.#take(op)) this.#fail();
  }
  #name(): string {
    if (this.#kind !== 'name') this.#fail();
    const name = this.#text;
    if (isReserved(name) || name.startsWith('__')) {
      throw new FormulaError(`"${name}" is a reserved name`);
    }
    this.#next();
    return name;
  }

  /** Writes an instruction. `grow` is how it changes the height of the stack. */
  #emit(grow: number, op: Op, ...operands: number[]): number {
    this.code.push(op, ...operands);
    this.#height += grow;
    if (this.#height > this.#limits.maxStack) {
      throw new FormulaError('The formula holds too many values', '#BUDGET!');
    }
    return this.code.length - 1;
  }
  #constant(value: ScalarValue): void {
    this.#emit(1, Op.Const, this.constants.push(value) - 1);
  }
  #load(kind: FormulaRef['kind'], name: string): void {
    let at = this.refs.findIndex((r) => r.kind === kind && r.name === name);
    if (at < 0) at = this.refs.push({ kind, name }) - 1;
    this.loads.push(this.#emit(1, Op.Load, at));
  }
  #land(...jumps: number[]): void {
    for (const at of jumps) this.code[at] = this.code.length;
  }

  #expression(floor: number, depth: number): void {
    if (depth > this.#limits.maxDepth) {
      throw new FormulaError('It nests too deep', '#BUDGET!');
    }
    const word = this.#text.toLowerCase();
    const prefix =
      this.#kind === 'op' || (word === 'not' && this.#startsOperand())
        ? own(PREFIX, word)
        : undefined;
    if (prefix === undefined) this.#operand(depth);
    else {
      this.#next();
      this.#expression(UNARY_POWER, depth + 1);
      this.#emit(0, prefix);
    }
    for (;;) {
      if (this.#kind !== 'op' && this.#kind !== 'name') return;
      const infix = own(INFIX, this.#text.toLowerCase());
      if (!infix || infix[0] <= floor) return;
      const [bind, op] = infix;
      this.#next();
      if (op === Op.And || op === Op.Or) {
        const jump = this.#emit(-1, op, 0);
        this.#expression(bind, depth + 1);
        this.#emit(0, Op.Truth);
        this.#land(jump);
      } else {
        // A power takes the one on its right first.
        this.#expression(op === Op.Power ? bind - 1 : bind, depth + 1);
        this.#emit(-1, op);
      }
    }
  }
  /** Whether `not` is the operator here, and no field with that name. */
  #startsOperand(): boolean {
    if (this.#kind !== 'name') return false;
    TOKEN.lastIndex = this.#at;
    const [, number, name, op, text] = TOKEN.exec(this.#source) ?? [];
    if (name) return !own(INFIX, name.toLowerCase());
    return !!(number || text || op === '!' || op === '(');
  }

  #operand(depth: number): void {
    if (this.#kind === 'number') {
      const value = toDecimal(this.#text);
      if (!value) throw new FormulaError('The number is too long', '#BUDGET!');
      this.#constant(value);
      this.#next();
    } else if (this.#kind === 'text') {
      const [text, quote] = [this.#text, this.#quote];
      this.#next();
      if (quote === "'" && this.#take('!')) this.#sheet(text);
      else this.#constant(text);
    } else if (this.#take('(')) {
      this.#expression(0, depth + 1);
      this.#expect(')');
    } else this.#named(depth);
    while (this.#take('.')) {
      const name = this.#name();
      if (this.#take('(')) {
        this.#call(METHOD.test(name) ? name.toUpperCase() : '', depth, 1);
      } else if (name === 'length') this.#emit(0, Op.Length);
      else this.#emit(0, Op.Drop);
    }
  }
  #named(depth: number): void {
    const name = this.#name();
    const lower = name.toLowerCase();
    if (this.#take('(')) {
      if (lower === 'prop' && this.#kind === 'text') {
        const field = this.#text;
        this.#next();
        this.#expect(')');
        if (isReserved(field)) this.#fail();
        this.#load('field', field);
      } else this.#call(name.toUpperCase(), depth, 0);
    } else if (lower === 'true' || lower === 'false') {
      this.#constant(lower === 'true');
    } else if (lower === 'null') this.#constant(null);
    else if (this.#take('!')) this.#sheet(name);
    else if (this.#is('.') && own(ROOTS, name)) this.#rooted(name, depth);
    else {
      const cell = cellName(name);
      if (cell && this.#take(':')) this.#load('sheet', this.#rangeFrom(cell));
      else if (cell && name.includes('$')) this.#load('sheet', cell);
      else this.#load('field', name);
    }
  }
  #rangeFrom(cell: string): string {
    const end = cellName(this.#name());
    return end ? `${cell}:${end}` : this.#fail();
  }
  #sheet(sheet: string): void {
    const name = this.#name();
    const cell = cellName(name);
    const target =
      cell && this.#take(':') ? this.#rangeFrom(cell) : (cell ?? name);
    this.#load('sheet', `${sheet}!${target}`);
  }
  /** `formula.x`, `note.x`, `row.x`, `file.x`, `this.x` and `this.file.x`. */
  #rooted(root: string, depth: number): void {
    const path: string[] = [];
    let kind = own(ROOTS, root) as FormulaRef['kind'];
    while (this.#take('.')) {
      const name = this.#name();
      const isFile = root === 'file' || (root === 'this' && path[0] === 'file');
      const file = isFile && this.#is('(') && own(FILE_METHODS, name);
      if (file) {
        this.#next();
        this.#load(kind, [...path, file[0]].join('.'));
        this.#call(file[1], depth, 1);
        return;
      }
      if (this.#is('(')) {
        if (!path.length) [kind, path[0]] = ['field', root];
        this.#load(kind, path.join('.'));
        this.#next();
        this.#call(METHOD.test(name) ? name.toUpperCase() : '', depth, 1);
        return;
      }
      if (name === 'length' && path.length) {
        this.#load(kind, path.join('.'));
        this.#emit(0, Op.Length);
        return;
      }
      path.push(name);
      if (root !== 'this') break;
    }
    this.#load(kind, path.join('.'));
  }

  /** The arguments after `(`, and the call. `given` values are on the stack already. */
  #call(name: string, depth: number, given: number): void {
    const lazy = given ? undefined : own(LAZY, name);
    const isIf = !given && name === 'IF';
    const jumps: number[] = [];
    let count = given;
    let other = 0;
    if (!this.#take(')')) {
      do {
        if (isIf && count === 1) {
          jumps.push(this.#emit(-1, Op.Branch, 0, 0));
          other = this.code.length - 2;
        } else if (isIf && count === 2) {
          jumps.push(this.#emit(-1, Op.Jump, 0));
          this.#land(other);
        } else if (lazy !== undefined && count) {
          jumps.push(this.#emit(-1, lazy, 0));
        }
        if (this.#is(',') || this.#is(')')) this.#constant(null);
        else this.#expression(0, depth + 1);
        count += 1;
      } while (this.#take(','));
      this.#expect(')');
    }
    if (isIf) {
      if (count < 2 || count > 3) throw new FormulaError('IF takes 2 or 3');
      if (count === 2) {
        jumps.push(this.#emit(-1, Op.Jump, 0));
        this.#land(other);
        this.#constant(null);
      }
    } else if (lazy === Op.And || lazy === Op.Or) {
      if (count) this.#emit(0, Op.Truth);
      else this.#constant(lazy === Op.And);
    } else if (lazy === Op.Coalesce) {
      if (count) jumps.push(this.#emit(-1, lazy, 0));
      this.#constant(null);
    } else if (lazy !== undefined) {
      if (count !== 2) throw new FormulaError(`${name} takes 2 values`);
    } else {
      const at = functionNamed(name);
      const spec = FUNCTIONS[at];
      if (spec && count >= spec[0] && count <= spec[1]) {
        this.#emit(1 - count, Op.Call, at, count);
      } else {
        const answer = this.constants.push(spec ? VALUE : NAME) - 1;
        this.#emit(1 - count, Op.Fail, answer, count);
      }
    }
    this.#land(...jumps);
  }
}
const ROOTS: Readonly<Record<string, FormulaRef['kind']>> = {
  file: 'file',
  formula: 'formula',
  note: 'field',
  row: 'field',
  this: 'this',
};

const CACHE_SIZE = 256;
const programs = new Map<string, Program>();
const failed = (code: ErrorCode, problem: string): Program => ({
  code: Int32Array.of(Op.Const, 0, Op.Return),
  constants: [failure(code)],
  refs: [],
  loads: [],
  problem,
});
/** Reads a formula. The last 256 stay in memory, so rows and views share one program. */
export function compileFormula(
  source: string,
  limits?: FormulaLimits
): Program {
  const all = { ...LIMITS, ...limits };
  if (source.length > all.maxLength) {
    return failed('#BUDGET!', 'The formula is too long');
  }
  const key = `${all.maxDepth} ${all.maxStack} ${source}`;
  let program = programs.get(key);
  if (program) programs.delete(key);
  else {
    try {
      const text = source.trim().replace(/^=(?!=)/, '');
      const { code, constants, refs, loads } = new Compiler(text, all);
      program = { code: Int32Array.from(code), constants, refs, loads };
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      program = failed(error.code, error.message);
    }
    if (programs.size >= CACHE_SIZE) {
      programs.delete(programs.keys().next().value as string);
    }
  }
  programs.set(key, program);
  return program;
}

/** Whether a strict run finds no order between two values. Two blanks are equal, and neither comes first. */
const isApart = (op: Op, a: ScalarValue, b: ScalarValue): boolean =>
  typeof a !== typeof b ||
  ((a === null || b === null) && (a !== b || op > Op.Unequal));
function binary(
  op: Op,
  a: ScalarValue,
  b: ScalarValue,
  budget: Budget
): ScalarValue {
  if (op >= Op.Equal) {
    if (budget.isStrict && isApart(op, a, b)) return op === Op.Unequal;
    const side = compareValues(a, b);
    if (op === Op.Equal) return side === 0;
    if (op === Op.Unequal) return side !== 0;
    if (op === Op.Less) return side < 0;
    if (op === Op.LessEqual) return side <= 0;
    return op === Op.Greater ? side > 0 : side >= 0;
  }
  const x = toDecimal(a);
  const y = x && toDecimal(b);
  if (!x || !y) {
    const isText = typeof a === 'string' || typeof b === 'string';
    return op === Op.Add && isText ? joinText(budget, [a, b]) : VALUE;
  }
  if (op === Op.Add) return add(x, y) ?? BUDGET;
  if (op === Op.Subtract) return subtract(x, y) ?? BUDGET;
  if (op === Op.Multiply) return multiply(x, y) ?? BUDGET;
  if (op === Op.Power) return power(x, y);
  if (isZero(y)) return DIV;
  return (op === Op.Divide ? quotient(x, y) : modulo(x, y)) ?? BUDGET;
}
function unary(op: Op, a: ScalarValue): ScalarValue {
  if (op === Op.Truth) return truthy(a);
  if (op === Op.Not) return !truthy(a);
  if (op === Op.Drop) return null;
  if (op === Op.Length) {
    return { m: typeof a === 'string' || isList(a) ? a.length : 0, s: 0 };
  }
  const number = toDecimal(a);
  if (!number) return VALUE;
  return op === Op.Negate ? negate(number) : number;
}
/** Whether a value settles `AND`, `OR`, `IFERROR`, `IFNA` or `COALESCE`, so that the rest does not run. */
function settles(op: Op, value: ScalarValue): boolean {
  if (op === Op.IfError) return !isError(value);
  if (op === Op.IfNa) return !isError(value) || value.error !== '#N/A';
  if (isError(value)) return true;
  if (op === Op.Coalesce) return value !== null && value !== '';
  return truthy(value) === (op === Op.Or);
}
/** A value, or what reads it once the program gets there. A branch that does not run reads nothing. */
type Input = ScalarValue | (() => ScalarValue);
/** One stack for every run. A run that an input starts writes above the values that wait for it, from `floor` on. */
const STACK: ScalarValue[] = [];
let floor = 0;
function execute(
  { code, constants }: Code,
  frame: readonly Input[],
  budget: Budget
): ScalarValue {
  let at = 0;
  let top = floor - 1;
  while (budget.steps > 0) {
    budget.steps -= 1;
    const op = code[at] as Op;
    const value = STACK[top];
    const next = code[at + 1];
    switch (op) {
      case Op.Return: {
        return value;
      }
      case Op.Const: {
        top += 1;
        STACK[top] = constants[next];
        at += 2;
        break;
      }
      case Op.Load: {
        const input = frame[next] ?? null;
        top += 1;
        if (typeof input === 'function') {
          floor = top;
          STACK[top] = input();
        } else STACK[top] = input;
        at += 2;
        break;
      }
      case Op.Call:
      case Op.Fail: {
        const count = code[at + 2];
        top -= count - 1;
        STACK[top] =
          op === Op.Fail
            ? constants[next]
            : callFunction(next, STACK.slice(top, top + count), budget);
        at += 3;
        break;
      }
      case Op.Jump: {
        at = next;
        break;
      }
      case Op.Branch: {
        if (isError(value)) at = code[at + 2];
        else {
          top -= 1;
          at = truthy(value) ? at + 3 : next;
        }
        break;
      }
      case Op.And:
      case Op.Or:
      case Op.IfError:
      case Op.IfNa:
      case Op.Coalesce: {
        if (settles(op, value)) {
          if (op <= Op.Or && !isError(value)) STACK[top] = op === Op.Or;
          at = next;
        } else {
          top -= 1;
          at += 2;
        }
        break;
      }
      default: {
        if (op >= Op.Negate) {
          if (!isError(value)) STACK[top] = unary(op, value);
        } else {
          top -= 1;
          const left = STACK[top];
          if (!isError(left)) {
            STACK[top] = isError(value)
              ? value
              : binary(op, left, value, budget);
          }
        }
        at += 1;
      }
    }
  }
  return BUDGET;
}
/** Runs a program over the values of its `refs`, in their order. Runs that share a budget spend it together. */
export function runFormula(
  program: Code,
  frame: readonly Input[],
  budget: Budget
): ScalarValue {
  const before = floor;
  try {
    return execute(program, frame, budget);
  } catch (error) {
    if (error instanceof BudgetError) return BUDGET;
    throw error;
  } finally {
    floor = before;
  }
}

/** Tarjan's strong components, without recursion. What a formula needs comes before it in `order`. */
export function arrange(edges: ReadonlyArray<readonly number[]>) {
  const [order, open, path]: number[][] = [[], [], []] as const;
  const [seen, low, next]: number[][] = [[], [], []] as const;
  const [closed, cyclic] = [new Set<number>(), new Set<number>()];
  let time = 0;
  for (const root of edges.keys()) {
    if (!seen[root]) path.push(root);
    while (path.length) {
      const node = path.at(-1) as number;
      if (!seen[node]) {
        time += 1;
        [seen[node], low[node], next[node]] = [time, time, 0];
        open.push(node);
      }
      const to = edges[node]?.[next[node]];
      next[node] += 1;
      if (to !== undefined) {
        if (!seen[to]) path.push(to);
        else if (!closed.has(to)) low[node] = Math.min(low[node], seen[to]);
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent !== undefined) low[parent] = Math.min(low[parent], low[node]);
      if (low[node] !== seen[node]) continue;
      const group = open.splice(open.lastIndexOf(node));
      const isCycle = group.length > 1 || edges[node]?.includes(node);
      for (const member of group) {
        closed.add(member);
        order.push(member);
        if (isCycle) cyclic.add(member);
      }
    }
  }
  return { order, cyclic };
}
/** Formulas that name each other, in the order in which they have to run. */
export interface FormulaSet {
  readonly names: readonly string[];
  /** What the caller writes at the start of the frame, in this order. */
  readonly inputs: readonly FormulaRef[];
  /** Writes the answers behind the inputs, in the order of `names`. */
  run(frame: ScalarValue[]): void;
}
/** `formulaOf` says which formula a name stands for. Null when it stands for a value. */
export function compileFormulas(
  formulas: ReadonlyMap<string, string>,
  limits?: FormulaLimits,
  formulaOf: (ref: FormulaRef) => string | null = (ref) =>
    ref.kind === 'formula' ? ref.name : null
): FormulaSet {
  const { maxSteps, maxText } = { ...LIMITS, ...limits };
  const names = [...formulas.keys()];
  const places = new Map(names.map((name, at) => [name, at]));
  const read = [...formulas.values()].map((text) =>
    compileFormula(text, limits)
  );
  const inputs: FormulaRef[] = [];
  const slots = new Map<string, number>();
  const targets = read.map(({ refs }) =>
    refs.map((ref) => {
      const name = formulaOf(ref);
      if (name !== null) return { formula: places.get(name) };
      const key = `${ref.kind} ${ref.name}`;
      if (!slots.has(key)) slots.set(key, inputs.push(ref) - 1);
      return { slot: slots.get(key) as number };
    })
  );
  const { order, cyclic } = arrange(
    targets.map((list) => list.flatMap(({ formula }) => formula ?? []))
  );
  const linked = read.map(({ code, constants, loads }, at) => {
    const patched = code.slice();
    for (const load of loads) {
      const { slot, formula } = targets[at]?.[code[load]] ?? {};
      if (slot === undefined && formula === undefined) {
        [patched[load - 1], patched[load]] = [Op.Const, constants.length];
      } else patched[load] = slot ?? inputs.length + (formula as number);
    }
    return { code: patched, constants: [...constants, NAME] };
  });
  return {
    names,
    inputs,
    run(frame) {
      for (const at of order) {
        frame[inputs.length + at] = cyclic.has(at)
          ? CYCLE
          : runFormula(linked[at], frame, { steps: maxSteps, maxText });
      }
    },
  };
}
