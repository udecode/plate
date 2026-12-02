// Zero-dependency exact-decimal formula engine, ledger evaluator, OWASP CSV sanitizer,
// and Obsidian-Bases-compatible YAML/TOML frontmatter query engine.
// Must remain standalone ES2023+DOM compatible with zero external imports so MIT,
// Pro (@plate-pro/database-block), and Business (@plate-business/security-kernel)
// keep byte-identical formula and dependency semantics.

export type FormulaErrorCode =
  | '#BUDGET!'
  | '#CYCLE!'
  | '#DIV/0!'
  | '#NAME?'
  | '#REF!'
  | '#VALUE!';

export type DecimalValue = Readonly<{
  kind: 'decimal';
  value: string;
}>;

export type FormulaErrorValue = Readonly<{
  error: FormulaErrorCode;
}>;

export type FormulaScalar =
  | DecimalValue
  | FormulaErrorValue
  | boolean
  | null
  | readonly FormulaScalar[]
  | string;

export type FormulaDependency = Readonly<{
  kind: 'cell' | 'field' | 'formula' | 'implied' | 'range' | 'this';
  name: string;
}>;

export type LedgerSummaryKind = 'avg' | 'count' | 'max' | 'min' | 'sum';

export type FormulaLimits = Readonly<{
  maxAstDepth?: number;
  maxConcatLength?: number;
  maxExpressionLength?: number;
  maxSteps?: number;
}>;

export type FormulaAstNode =
  | Readonly<{ kind: 'boolean'; value: boolean }>
  | Readonly<{ kind: 'cell'; ref: string }>
  | Readonly<{ kind: 'decimal'; value: string }>
  | Readonly<{ kind: 'identifier'; name: string }>
  | Readonly<{ kind: 'null' }>
  | Readonly<{ kind: 'range'; from: string; to: string }>
  | Readonly<{ kind: 'string'; value: string }>
  | Readonly<{
      kind: 'unary';
      op: '!' | '+' | '-';
      operand: FormulaAstNode;
    }>
  | Readonly<{
      kind: 'binary';
      left: FormulaAstNode;
      op:
        | '!='
        | '&&'
        | '*'
        | '+'
        | '-'
        | '/'
        | '<'
        | '<='
        | '='
        | '=='
        | '>'
        | '>='
        | '||';
      right: FormulaAstNode;
    }>
  | Readonly<{
      kind: 'call';
      args: readonly FormulaAstNode[];
      name: string;
    }>
  | Readonly<{
      kind: 'member';
      object: FormulaAstNode;
      property: string;
    }>
  | Readonly<{
      kind: 'method';
      args: readonly FormulaAstNode[];
      method: string;
      object: FormulaAstNode;
    }>;

export type FormulaParseResult =
  | Readonly<{ ast: FormulaAstNode; ok: true }>
  | Readonly<{ error: FormulaErrorCode; message: string; ok: false }>;

export type FormulaEvalContext = Readonly<{
  currentFile?: WorkspaceFileMeta | null;
  file?: WorkspaceFileMeta | null;
  resolveCell?: (ref: string) => FormulaScalar;
  resolveField?: (
    name: string,
    options?: Readonly<{ inAggregate?: boolean }>
  ) => FormulaScalar;
  resolveFormula?: (name: string) => FormulaScalar;
  resolveRange?: (from: string, to: string) => readonly FormulaScalar[];
  resolveThis?: (path: readonly string[]) => FormulaScalar;
}>;

export type FormulaEvalResult = Readonly<{
  display: string;
  steps: number;
  value: FormulaScalar;
}>;

export type LedgerTableNodeLike = Readonly<{
  authored?: ReadonlyArray<Readonly<{ kind?: string }>>;
  children?: readonly unknown[];
  colSpan?: number;
  header?: boolean;
  rowSpan?: number;
  text?: string;
  type?: string;
}>;

export type LedgerCellResult = Readonly<{
  col: number;
  colSpan: number;
  display: string;
  error?: FormulaErrorCode;
  formula?: string;
  isFormula: boolean;
  isHeader: boolean;
  rawText: string;
  ref: string;
  row: number;
  rowSpan: number;
  value: FormulaScalar;
}>;

export type LedgerColumnSummary = Readonly<{
  avg: DecimalValue | null;
  col: number;
  count: number;
  header: string;
  max: DecimalValue | null;
  min: DecimalValue | null;
  slug: string;
  sum: DecimalValue | null;
}>;

export type LedgerEvaluateOptions = Readonly<{
  authoredMode?: 'accepted' | 'all' | 'original';
  headerRow?: boolean;
  limits?: FormulaLimits;
}>;

export type LedgerEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cellByCoord: ReadonlyMap<string, LedgerCellResult>;
  cellByRef: ReadonlyMap<string, LedgerCellResult>;
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  errorCount: number;
  formulaCount: number;
  hasHeaderRow: boolean;
  rowCount: number;
  rows: ReadonlyArray<readonly LedgerCellResult[]>;
  summaries: readonly LedgerColumnSummary[];
  workCount: number;
}>;

export type WorkspaceFileMeta = Readonly<{
  backlinks?: readonly string[];
  ext?: string;
  folder: string;
  links?: readonly string[];
  mtime?: string;
  name: string;
  path: string;
  tags?: readonly string[];
}>;

export type RecordFieldValue =
  | DecimalValue
  | boolean
  | null
  | readonly string[]
  | string;

export type WorkspaceRecord = Readonly<{
  file: WorkspaceFileMeta;
  id: string;
  properties: Readonly<Record<string, RecordFieldValue>>;
}>;

export type FrontmatterBlockInput = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

export type FrontmatterRecordInput = Readonly<{
  file?: Partial<WorkspaceFileMeta>;
  frontmatter?: FrontmatterBlockInput | null;
  id?: string;
  markdown?: string;
}>;

export type WorkspaceRecordResult = Readonly<{
  diagnostics: readonly string[];
  record: WorkspaceRecord;
}>;

export type BasesFilterNode =
  | string
  | Readonly<{ and: readonly BasesFilterNode[] }>
  | Readonly<{ not: readonly BasesFilterNode[] }>
  | Readonly<{ or: readonly BasesFilterNode[] }>;

export type BasesSortRule = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

export type BasesGroupBy = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

export type BasesViewType = 'board' | 'cards' | 'list' | 'table';

export type BasesPropertyMeta = Readonly<{
  displayName?: string;
  format?: string;
}>;

export type BasesViewSpec = Readonly<{
  filters?: BasesFilterNode;
  groupBy?: BasesGroupBy;
  limit?: number;
  name: string;
  order?: readonly string[];
  sort?: readonly BasesSortRule[];
  summaries?: Readonly<Record<string, string>>;
  type: BasesViewType;
}>;

export type BasesQuerySpec = Readonly<{
  filters?: BasesFilterNode;
  formulas?: Readonly<Record<string, string>>;
  properties?: Readonly<Record<string, BasesPropertyMeta>>;
  summaries?: Readonly<Record<string, string>>;
  views: readonly BasesViewSpec[];
}>;

export type BasesParseResult = Readonly<{
  diagnostics: readonly string[];
  ok: boolean;
  spec: BasesQuerySpec;
}>;

export type BasesEvalOptions = Readonly<{
  currentRecord?: WorkspaceRecord | null;
  explicitEmptyOrder?: boolean;
  limits?: FormulaLimits;
  precomputedFormulas?: ReadonlyMap<
    WorkspaceRecord,
    Readonly<Record<string, FormulaScalar>>
  >;
  search?: string;
  searchFields?: readonly string[];
  viewName?: string;
}>;

export type BasesEvaluatedRow = Readonly<{
  file: WorkspaceFileMeta;
  formulas: Readonly<Record<string, FormulaScalar>>;
  id: string;
  values: Readonly<Record<string, FormulaScalar>>;
}>;

export type BasesBoardGroup = Readonly<{
  key: string;
  label: string;
  rows: readonly BasesEvaluatedRow[];
}>;

export type BasesQueryResult = Readonly<{
  columns: readonly string[];
  columnLabels: Readonly<Record<string, string>>;
  diagnostics: readonly string[];
  groups: readonly BasesBoardGroup[];
  rows: readonly BasesEvaluatedRow[];
  summaries: Readonly<Record<string, FormulaScalar>>;
  totalMatched: number;
  view: BasesViewSpec;
}>;

const DECIMAL_SCALE = 12;
const SCALE_FACTOR = 1_000_000_000_000n;
// 26 integer digits + 12 fractional digits = DECIMAL(38, 12), blocking BigInt bit-blowup DoS.
const MAX_ABS_SCALED = 10n ** 38n;

const DEFAULT_MAX_EXPRESSION_LENGTH = 2048;
const DEFAULT_MAX_AST_DEPTH = 32;
const DEFAULT_MAX_STEPS = 10_000;
const DEFAULT_MAX_CONCAT_LENGTH = 16_384;
const MAX_YAML_BYTES = 65_536;
const MAX_YAML_DEPTH = 16;

const BLOCKED_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

export function isBlockedPropertyKey(key: string): boolean {
  return BLOCKED_KEYS.has(key);
}

export function isDecimalValue(value: unknown): value is DecimalValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'decimal' &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

export function isFormulaError(value: unknown): value is FormulaErrorValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { error?: unknown }).error === 'string'
  );
}

export function decimal(value: string): DecimalValue {
  const scaled = parseDecimalToScaled(value);
  if (scaled === null) {
    throw new Error(`Invalid decimal literal: ${value}`);
  }
  return { kind: 'decimal', value: formatScaledDecimal(scaled) };
}

class BudgetError extends Error {
  readonly code: FormulaErrorCode = '#BUDGET!';

  constructor(message: string) {
    super(message);
    this.name = 'BudgetError';
  }
}

function assertScaledMagnitude(scaled: bigint): bigint {
  if (scaled > MAX_ABS_SCALED || scaled < -MAX_ABS_SCALED) {
    throw new BudgetError('Decimal magnitude exceeds DECIMAL(38, 12) limit');
  }
  return scaled;
}

function pow10(exp: number): bigint {
  let result = 1n;
  for (let i = 0; i < exp; i += 1) {
    result *= 10n;
  }
  return result;
}

function divRoundHalfAwayFromZero(numerator: bigint, divisor: bigint): bigint {
  if (divisor === 0n) {
    throw new Error('Division by zero');
  }
  const negative = numerator < 0n !== divisor < 0n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDiv = divisor < 0n ? -divisor : divisor;
  const quotient = absNum / absDiv;
  const remainder = absNum % absDiv;
  const rounded = remainder * 2n >= absDiv ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const SCIENTIFIC_DECIMAL_RE =
  /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))[eE]([+-]?\d+)$/;
const THOUSANDS_DECIMAL_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/;

function expandScientificDecimal(raw: string): string | null {
  const m = SCIENTIFIC_DECIMAL_RE.exec(raw);
  if (!m) return null;
  const sign = m[1] ?? '';
  const intPart = m[2] ?? '';
  const fracPart = m[3] ?? m[4] ?? '';
  const exp = Number.parseInt(m[5] ?? '0', 10);
  if (!Number.isFinite(exp) || exp > 30 || exp < -30) return null;
  const digits = `${intPart}${fracPart}`;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPos)}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

function cleanDisplayDecimalString(raw: string): string | null {
  let t = raw.trim();
  if (!t) return null;
  let sign = '';
  if (t.startsWith('-') || t.startsWith('+')) {
    sign = t[0];
    t = t.slice(1).trimStart();
  }
  if (t.startsWith('$')) {
    t = t.slice(1).trimStart();
    if (!sign && (t.startsWith('-') || t.startsWith('+'))) {
      sign = t[0];
      t = t.slice(1).trimStart();
    }
  }
  if (t.includes(',')) {
    if (!THOUSANDS_DECIMAL_RE.test(t)) return null;
    t = t.replaceAll(',', '');
  }
  return `${sign}${t}`;
}

export function parseDecimalToScaled(raw: string): bigint | null {
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) {
    return null;
  }
  if (!STRICT_DECIMAL_RE.test(trimmed)) {
    const expanded = expandScientificDecimal(trimmed);
    if (!expanded || !STRICT_DECIMAL_RE.test(expanded)) return null;
    trimmed = expanded;
  }
  let negative = false;
  let body = trimmed;
  if (body.startsWith('-')) {
    negative = true;
    body = body.slice(1);
  } else if (body.startsWith('+')) {
    body = body.slice(1);
  }
  const dotIndex = body.indexOf('.');
  const intPart = dotIndex === -1 ? body : body.slice(0, dotIndex) || '0';
  const fracPart = dotIndex === -1 ? '' : body.slice(dotIndex + 1);

  if (intPart.replace(/^0+/, '').length > 26) {
    return null;
  }

  let scaled: bigint;
  if (fracPart.length <= DECIMAL_SCALE) {
    const padded = fracPart.padEnd(DECIMAL_SCALE, '0');
    scaled = BigInt(intPart) * SCALE_FACTOR + BigInt(padded || '0');
  } else {
    const kept = fracPart.slice(0, DECIMAL_SCALE);
    const nextDigit = fracPart.charCodeAt(DECIMAL_SCALE) - 48;
    scaled = BigInt(intPart) * SCALE_FACTOR + BigInt(kept);
    if (nextDigit >= 5) {
      scaled += 1n;
    }
  }
  const signed = negative && scaled !== 0n ? -scaled : scaled;
  return assertScaledMagnitude(signed);
}

export function formatScaledDecimal(
  scaled: bigint,
  fixedDigits?: number
): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  let target = abs;

  if (fixedDigits !== undefined) {
    const clamped = Math.max(
      0,
      Math.min(DECIMAL_SCALE, Math.trunc(fixedDigits))
    );
    if (clamped < DECIMAL_SCALE) {
      const factor = pow10(DECIMAL_SCALE - clamped);
      target = divRoundHalfAwayFromZero(abs, factor) * factor;
    }
    const intPart = target / SCALE_FACTOR;
    if (clamped === 0) {
      return `${negative && target !== 0n ? '-' : ''}${intPart.toString()}`;
    }
    const fracStr = (target % SCALE_FACTOR)
      .toString()
      .padStart(DECIMAL_SCALE, '0')
      .slice(0, clamped);
    return `${negative && target !== 0n ? '-' : ''}${intPart.toString()}.${fracStr}`;
  }

  const intPart = target / SCALE_FACTOR;
  const fracPart = target % SCALE_FACTOR;
  if (fracPart === 0n) {
    return `${negative && target !== 0n ? '-' : ''}${intPart.toString()}`;
  }
  const fracStr = fracPart
    .toString()
    .padStart(DECIMAL_SCALE, '0')
    .replace(/0+$/, '');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracStr}`;
}

function addScaled(a: bigint, b: bigint): bigint {
  return assertScaledMagnitude(a + b);
}

function subScaled(a: bigint, b: bigint): bigint {
  return assertScaledMagnitude(a - b);
}

function mulScaled(a: bigint, b: bigint): bigint {
  const product = a * b;
  return assertScaledMagnitude(divRoundHalfAwayFromZero(product, SCALE_FACTOR));
}

function divScaled(a: bigint, b: bigint): bigint | null {
  if (b === 0n) return null;
  const scaledNum = a * SCALE_FACTOR;
  return assertScaledMagnitude(divRoundHalfAwayFromZero(scaledNum, b));
}

function roundScaled(a: bigint, digits: number): bigint {
  const clamped = Math.max(0, Math.min(DECIMAL_SCALE, Math.trunc(digits)));
  if (clamped >= DECIMAL_SCALE) return a;
  const factor = pow10(DECIMAL_SCALE - clamped);
  return assertScaledMagnitude(divRoundHalfAwayFromZero(a, factor) * factor);
}

export function scalarToScaled(value: FormulaScalar): bigint | null {
  if (isDecimalValue(value)) {
    return parseDecimalToScaled(value.value);
  }
  if (typeof value === 'string') {
    const cleaned = cleanDisplayDecimalString(value);
    if (!cleaned) return null;
    return parseDecimalToScaled(cleaned);
  }
  if (typeof value === 'boolean') {
    return value ? SCALE_FACTOR : 0n;
  }
  return null;
}

export function formatFormulaScalar(value: FormulaScalar): string {
  if (value === null) return '';
  if (isFormulaError(value)) return value.error;
  if (isDecimalValue(value)) return value.value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((item) => formatFormulaScalar(item)).join(', ');
  }
  return '';
}

export function formatRoundedDecimal(value: string, digits = 2): string {
  const dotIdx = value.indexOf('.');
  if (dotIdx === -1 || value.length - dotIdx - 1 <= digits) return value;
  const scaled = parseDecimalToScaled(value);
  if (scaled === null) return value;
  try {
    return formatScaledDecimal(roundScaled(scaled, digits));
  } catch {
    return value;
  }
}

export function normalizeCanonicalScalar(value: unknown): FormulaScalar {
  if (value === null || value === undefined) return null;
  if (isFormulaError(value)) return value;
  if (isDecimalValue(value)) {
    const parsed = parseDecimalToScaled(value.value);
    return parsed === null
      ? { error: '#VALUE!' }
      : { kind: 'decimal', value: formatScaledDecimal(parsed) };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { error: '#VALUE!' };
    const parsed = parseDecimalToScaled(String(value));
    return parsed === null
      ? { error: '#VALUE!' }
      : { kind: 'decimal', value: formatScaledDecimal(parsed) };
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCanonicalScalar(item));
  }
  return { error: '#VALUE!' };
}

// --- Lexer & Recursive-Descent Parser ---

type TokenKind =
  | '&&'
  | '('
  | ')'
  | '*'
  | '+'
  | ','
  | '-'
  | '.'
  | '/'
  | ':'
  | '!='
  | '!'
  | '<'
  | '<='
  | '='
  | '=='
  | '>'
  | '>='
  | '||'
  | 'eof'
  | 'ident'
  | 'number'
  | 'string';

type Token = Readonly<{
  kind: TokenKind;
  value: string;
}>;

const CELL_REF_RE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;

function tokenizeFormula(source: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||'
    ) {
      tokens.push({ kind: two, value: two });
      i += 2;
      continue;
    }

    if (
      (ch >= '0' && ch <= '9') ||
      (ch === '.' &&
        i + 1 < len &&
        source[i + 1] >= '0' &&
        source[i + 1] <= '9')
    ) {
      let end = i;
      let seenDot = false;
      while (end < len) {
        const c = source[end];
        if (c >= '0' && c <= '9') {
          end += 1;
        } else if (c === '.' && !seenDot) {
          seenDot = true;
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'number', value: source.slice(i, end) });
      i = end;
      continue;
    }

    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === ',' ||
      ch === ':' ||
      ch === '.' ||
      ch === '=' ||
      ch === '<' ||
      ch === '>' ||
      ch === '!'
    ) {
      tokens.push({ kind: ch, value: ch });
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let str = '';
      let closed = false;
      while (i < len) {
        const cur = source[i];
        if (cur === '\\' && i + 1 < len) {
          const next = source[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else if (next === 'r') str += '\r';
          else str += next;
          i += 2;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += cur;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'string', value: str });
      continue;
    }

    if (
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= 'a' && ch <= 'z') ||
      ch === '_' ||
      ch === '$'
    ) {
      let end = i + 1;
      while (end < len) {
        const c = source[end];
        if (
          (c >= 'A' && c <= 'Z') ||
          (c >= 'a' && c <= 'z') ||
          (c >= '0' && c <= '9') ||
          c === '_' ||
          c === '$' ||
          c === '-'
        ) {
          // Stop before '-' unless it is inside a hyphenated identifier followed by alpha/digit
          // and not preceded by a space; treat '-' as subtraction operator in formulas!
          if (c === '-') break;
          end += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'ident', value: source.slice(i, end) });
      i = end;
      continue;
    }

    return null;
  }

  tokens.push({ kind: 'eof', value: '' });
  return tokens;
}

export function normalizeCellRef(raw: string): string | null {
  const match = CELL_REF_RE.exec(raw.trim());
  if (!match) return null;
  return `${match[1].toUpperCase()}${Number.parseInt(match[2], 10)}`;
}

export function parseCellRefCoords(
  raw: string
): Readonly<{ col: number; row: number }> | null {
  const match = CELL_REF_RE.exec(raw.trim());
  if (!match) return null;
  const colLetters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < colLetters.length; i += 1) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  const row = Number.parseInt(match[2], 10) - 1;
  return { col: col - 1, row };
}

export function formatCellRef(row: number, col: number): string {
  let n = col + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${row + 1}`;
}

export function parseFormula(
  rawSource: string,
  limits?: FormulaLimits
): FormulaParseResult {
  const maxLen = limits?.maxExpressionLength ?? DEFAULT_MAX_EXPRESSION_LENGTH;
  const maxDepth = limits?.maxAstDepth ?? DEFAULT_MAX_AST_DEPTH;
  const trimmed = rawSource.trim();
  const body = trimmed.startsWith('=') ? trimmed.slice(1).trim() : trimmed;

  if (!body) {
    return { error: '#VALUE!', message: 'Empty formula expression', ok: false };
  }
  if (body.length > maxLen) {
    return {
      error: '#BUDGET!',
      message: `Formula length exceeds ${maxLen} characters`,
      ok: false,
    };
  }

  const tokens = tokenizeFormula(body);
  if (!tokens) {
    return {
      error: '#VALUE!',
      message: 'Invalid token in formula',
      ok: false,
    };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const advance = () => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const guardDepth = (depth: number) => {
    if (depth > maxDepth) {
      throw new BudgetError(`AST depth exceeds ${maxDepth}`);
    }
  };

  const parseOr = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseAnd(depth);
    let chain = 0;
    while (peek().kind === '||') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const right = parseAnd(depth + chain);
      left = { kind: 'binary', left, op: '||', right };
    }
    return left;
  };

  const parseAnd = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseEquality(depth);
    let chain = 0;
    while (peek().kind === '&&') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const right = parseEquality(depth + chain);
      left = { kind: 'binary', left, op: '&&', right };
    }
    return left;
  };

  const parseEquality = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseRelational(depth);
    let chain = 0;
    while (
      peek().kind === '==' ||
      peek().kind === '!=' ||
      peek().kind === '='
    ) {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '!=' | '=' | '==';
      const right = parseRelational(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseRelational = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseAdditive(depth);
    let chain = 0;
    while (
      peek().kind === '<' ||
      peek().kind === '<=' ||
      peek().kind === '>' ||
      peek().kind === '>='
    ) {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '<' | '<=' | '>' | '>=';
      const right = parseAdditive(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseAdditive = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseMultiplicative(depth);
    let chain = 0;
    while (peek().kind === '+' || peek().kind === '-') {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '+' | '-';
      const right = parseMultiplicative(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let left = parseUnary(depth);
    let chain = 0;
    while (peek().kind === '*' || peek().kind === '/') {
      chain += 1;
      guardDepth(depth + chain);
      const op = advance().kind as '*' | '/';
      const right = parseUnary(depth + chain);
      left = { kind: 'binary', left, op, right };
    }
    return left;
  };

  const parseUnary = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    if (peek().kind === '+' || peek().kind === '-' || peek().kind === '!') {
      const op = advance().kind as '!' | '+' | '-';
      const operand = parseUnary(depth + 1);
      return { kind: 'unary', op, operand };
    }
    return parsePostfix(depth);
  };

  const parseArgs = (depth: number): FormulaAstNode[] => {
    guardDepth(depth);
    const args: FormulaAstNode[] = [];
    if (peek().kind === ')') {
      advance();
      return args;
    }
    while (true) {
      args.push(parseOr(depth + 1));
      if (peek().kind === ',') {
        advance();
        continue;
      }
      if (peek().kind === ')') {
        advance();
        return args;
      }
      throw new Error('Expected "," or ")" in argument list');
    }
  };

  const parsePostfix = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    let node = parsePrimary(depth);
    let chain = 0;
    while (peek().kind === '.') {
      chain += 1;
      guardDepth(depth + chain);
      advance();
      const propToken = peek();
      if (propToken.kind !== 'ident') {
        throw new Error('Expected property name after "."');
      }
      advance();
      if (isBlockedPropertyKey(propToken.value)) {
        throw new Error(`Blocked property access: ${propToken.value}`);
      }
      if (peek().kind === '(') {
        advance();
        const args = parseArgs(depth + chain);
        node = {
          args,
          kind: 'method',
          method: propToken.value,
          object: node,
        };
      } else {
        node = {
          kind: 'member',
          object: node,
          property: propToken.value,
        };
      }
    }
    return node;
  };

  const parsePrimary = (depth: number): FormulaAstNode => {
    guardDepth(depth);
    const tok = peek();
    if (tok.kind === 'number') {
      advance();
      return { kind: 'decimal', value: tok.value };
    }
    if (tok.kind === 'string') {
      advance();
      return { kind: 'string', value: tok.value };
    }
    if (tok.kind === '(') {
      advance();
      const inner = parseOr(depth + 1);
      if (peek().kind !== ')') {
        throw new Error('Expected closing ")"');
      }
      advance();
      return inner;
    }
    if (tok.kind === 'ident') {
      advance();
      const lower = tok.value.toLowerCase();
      if (isBlockedPropertyKey(tok.value)) {
        throw new Error(`Blocked identifier: ${tok.value}`);
      }
      if (lower === 'true' && peek().kind !== '(') {
        return { kind: 'boolean', value: true };
      }
      if (lower === 'false' && peek().kind !== '(') {
        return { kind: 'boolean', value: false };
      }
      if (lower === 'null' && peek().kind !== '(') {
        return { kind: 'null' };
      }
      if (peek().kind === '(') {
        advance();
        const args = parseArgs(depth + 1);
        return { args, kind: 'call', name: tok.value };
      }
      const normalizedCell = normalizeCellRef(tok.value);
      if (normalizedCell && peek().kind === ':') {
        advance();
        const endTok = peek();
        if (endTok.kind !== 'ident') {
          throw new Error('Expected end cell reference after ":"');
        }
        advance();
        const normalizedEnd = normalizeCellRef(endTok.value);
        if (!normalizedEnd) {
          throw new Error(`Invalid range endpoint: ${endTok.value}`);
        }
        return { from: normalizedCell, kind: 'range', to: normalizedEnd };
      }
      // Keep `$`-anchored refs as explicit cell nodes; bare tokens like `q1`, `fy25`,
      // or `A2` stay identifiers so Bases/Business preserve field casing and ledgers
      // resolve column slugs before falling back to A1 coordinates.
      if (normalizedCell && tok.value.includes('$')) {
        return { kind: 'cell', ref: normalizedCell };
      }
      return { kind: 'identifier', name: tok.value };
    }

    throw new Error(`Unexpected token: ${tok.kind}`);
  };

  try {
    const ast = parseOr(0);
    if (peek().kind !== 'eof') {
      return {
        error: '#VALUE!',
        message: `Unexpected trailing token "${peek().value}"`,
        ok: false,
      };
    }
    return { ast, ok: true };
  } catch (error) {
    if (error instanceof BudgetError) {
      return { error: '#BUDGET!', message: error.message, ok: false };
    }
    return {
      error: '#VALUE!',
      message: error instanceof Error ? error.message : 'Invalid formula',
      ok: false,
    };
  }
}

function unwrapMemberChain(node: FormulaAstNode): string[] | null {
  if (node.kind === 'identifier') return [node.name];
  if (node.kind === 'member') {
    const head = unwrapMemberChain(node.object);
    return head ? [...head, node.property] : null;
  }
  return null;
}

export function extractFormulaDependencies(
  ast: FormulaAstNode
): readonly FormulaDependency[] {
  const deps: FormulaDependency[] = [];
  const seen = new Set<string>();
  const add = (kind: FormulaDependency['kind'], name: string) => {
    const key = `${kind}:${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      deps.push({ kind, name });
    }
  };

  const walk = (node: FormulaAstNode): void => {
    switch (node.kind) {
      case 'boolean':
      case 'decimal':
      case 'null':
      case 'string': {
        return;
      }
      case 'cell': {
        add('cell', node.ref);
        return;
      }
      case 'range': {
        add('range', `${node.from}:${node.to}`);
        return;
      }
      case 'identifier': {
        if (
          node.name !== 'file' &&
          node.name !== 'this' &&
          node.name !== 'note' &&
          node.name !== 'formula' &&
          node.name !== 'values'
        ) {
          add('field', node.name);
        }
        return;
      }
      case 'unary': {
        walk(node.operand);
        return;
      }
      case 'binary': {
        walk(node.left);
        walk(node.right);
        return;
      }
      case 'call': {
        for (const arg of node.args) walk(arg);
        return;
      }
      case 'member': {
        const rawChain = unwrapMemberChain(node);
        if (rawChain) {
          const chain =
            rawChain.length >= 2 && rawChain.at(-1) === 'length'
              ? rawChain.slice(0, -1)
              : rawChain;
          if (chain.length === 1) {
            add('field', chain[0]);
            return;
          }
          const [root, second] = chain;
          if (root === 'formula' && second) {
            add('formula', second);
            return;
          }
          if (root === 'note' && second) {
            add('field', second);
            return;
          }
          if (root === 'this' && second) {
            add('this', chain.join('.'));
            return;
          }
          if (root === 'file' && second) {
            add('field', `file.${second}`);
            if (chain.length > 2) {
              add('field', chain.join('.'));
            }
            return;
          }
          add('field', chain.join('.'));
          return;
        }
        walk(node.object);
        return;
      }
      case 'method': {
        const chain = unwrapMemberChain(node.object);
        if (chain && chain.length === 1 && chain[0] === 'file') {
          if (node.method === 'hasTag') add('implied', 'file.tags');
          else if (node.method === 'inFolder') add('implied', 'file.folder');
          else if (node.method === 'hasLink') add('implied', 'file.links');
        } else if (
          chain &&
          chain.length === 2 &&
          chain[0] === 'this' &&
          chain[1] === 'file'
        ) {
          if (node.method === 'hasTag') add('this', 'this.file.tags');
          else if (node.method === 'inFolder') add('this', 'this.file.folder');
          else if (node.method === 'hasLink') add('this', 'this.file.links');
          else walk(node.object);
        } else {
          walk(node.object);
        }
        for (const arg of node.args) walk(arg);
      }
    }
  };

  walk(ast);
  return deps;
}

// --- AST Evaluator ---

function toBoolean(value: FormulaScalar): boolean {
  if (value === null || value === false) return false;
  if (value === true) return true;
  if (isFormulaError(value)) return false;
  if (isDecimalValue(value)) {
    const s = parseDecimalToScaled(value.value);
    return s !== null && s !== 0n;
  }
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return false;
}

function flattenArgs(
  values: readonly FormulaScalar[],
  charge?: () => void
): FormulaScalar[] {
  const out: FormulaScalar[] = [];
  for (const val of values) {
    charge?.();
    if (Array.isArray(val)) {
      for (const item of val) {
        charge?.();
        out.push(item);
      }
    } else {
      out.push(val);
    }
  }
  return out;
}

function compareScalars(
  left: FormulaScalar,
  right: FormulaScalar
): number | null {
  if (left === null && right === null) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  if (isDecimalValue(left) || isDecimalValue(right)) {
    const leftScaled = scalarToScaled(left);
    const rightScaled = scalarToScaled(right);
    if (leftScaled !== null && rightScaled !== null) {
      if (leftScaled < rightScaled) return -1;
      if (leftScaled > rightScaled) return 1;
      return 0;
    }
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return left === right ? 0 : left ? 1 : -1;
  }
  const ls = formatFormulaScalar(left);
  const rs = formatFormulaScalar(right);
  if (ls < rs) return -1;
  if (ls > rs) return 1;
  return 0;
}

function readFileMetaProperty(
  file: WorkspaceFileMeta | null | undefined,
  prop: string
): FormulaScalar {
  if (!file) return null;
  switch (prop) {
    case 'name': {
      return file.name;
    }
    case 'path': {
      return file.path;
    }
    case 'folder': {
      return file.folder;
    }
    case 'ext': {
      return file.ext ?? 'md';
    }
    case 'mtime': {
      return file.mtime ?? null;
    }
    case 'tags': {
      return file.tags ? [...file.tags] : [];
    }
    case 'links': {
      return file.links ? [...file.links] : [];
    }
    case 'backlinks': {
      return file.backlinks ? [...file.backlinks] : [];
    }
    default: {
      return null;
    }
  }
}

export function evaluateFormulaAst(
  ast: FormulaAstNode,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const maxSteps = limits?.maxSteps ?? DEFAULT_MAX_STEPS;
  const maxConcat = limits?.maxConcatLength ?? DEFAULT_MAX_CONCAT_LENGTH;
  let steps = 0;

  const tick = () => {
    steps += 1;
    if (steps > maxSteps) {
      throw new BudgetError(`Formula step budget (${maxSteps}) exceeded`);
    }
  };

  const evaluateNode = (
    node: FormulaAstNode,
    inAggregate = false
  ): FormulaScalar => {
    tick();
    switch (node.kind) {
      case 'null': {
        return null;
      }
      case 'boolean': {
        return node.value;
      }
      case 'string': {
        return node.value;
      }
      case 'decimal': {
        const dotIdx = node.value.indexOf('.');
        const intPart = (
          dotIdx === -1 ? node.value : node.value.slice(0, dotIdx)
        ).replace(/^[+-]?0+/, '');
        if (intPart.length > 26) {
          return { error: '#BUDGET!' };
        }
        const scaled = parseDecimalToScaled(node.value);
        if (scaled === null) return { error: '#VALUE!' };
        return { kind: 'decimal', value: formatScaledDecimal(scaled) };
      }
      case 'cell': {
        if (context.resolveCell) return context.resolveCell(node.ref);
        if (context.resolveField) {
          return context.resolveField(node.ref, { inAggregate });
        }
        return { error: '#REF!' };
      }
      case 'range': {
        if (!context.resolveRange) return { error: '#REF!' };
        return context.resolveRange(node.from, node.to);
      }
      case 'identifier': {
        if (context.resolveField) {
          return context.resolveField(node.name, { inAggregate });
        }
        return { error: '#NAME?' };
      }
      case 'unary': {
        const val = evaluateNode(node.operand);
        if (isFormulaError(val)) return val;
        if (node.op === '!') return !toBoolean(val);
        const scaled = scalarToScaled(val);
        if (scaled === null) return { error: '#VALUE!' };
        const res = node.op === '-' ? -scaled : scaled;
        return { kind: 'decimal', value: formatScaledDecimal(res) };
      }
      case 'binary': {
        if (node.op === '&&') {
          const left = evaluateNode(node.left);
          if (isFormulaError(left)) return left;
          if (!toBoolean(left)) return false;
          const right = evaluateNode(node.right);
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        if (node.op === '||') {
          const left = evaluateNode(node.left);
          if (isFormulaError(left)) return left;
          if (toBoolean(left)) return true;
          const right = evaluateNode(node.right);
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        const left = evaluateNode(node.left);
        if (isFormulaError(left)) return left;
        const right = evaluateNode(node.right);
        if (isFormulaError(right)) return right;

        if (node.op === '==' || node.op === '=') {
          const cmp = compareScalars(left, right);
          return cmp === 0;
        }
        if (node.op === '!=') {
          const cmp = compareScalars(left, right);
          return cmp !== 0;
        }
        if (
          node.op === '<' ||
          node.op === '<=' ||
          node.op === '>' ||
          node.op === '>='
        ) {
          const cmp = compareScalars(left, right);
          if (cmp === null) return { error: '#VALUE!' };
          if (node.op === '<') return cmp < 0;
          if (node.op === '<=') return cmp <= 0;
          if (node.op === '>') return cmp > 0;
          return cmp >= 0;
        }
        if (
          node.op === '+' &&
          (typeof left === 'string' || typeof right === 'string') &&
          !(isDecimalValue(left) && isDecimalValue(right))
        ) {
          const ls = scalarToScaled(left);
          const rs = scalarToScaled(right);
          // Only concatenate strings when at least one side is non-numeric text
          if (ls === null || rs === null) {
            const combined =
              formatFormulaScalar(left) + formatFormulaScalar(right);
            if (combined.length > maxConcat) {
              throw new BudgetError(`String length exceeds ${maxConcat}`);
            }
            return combined;
          }
        }
        const ls = scalarToScaled(left);
        const rs = scalarToScaled(right);
        if (ls === null || rs === null) return { error: '#VALUE!' };
        if (node.op === '+') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(addScaled(ls, rs)),
          };
        }
        if (node.op === '-') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(subScaled(ls, rs)),
          };
        }
        if (node.op === '*') {
          return {
            kind: 'decimal',
            value: formatScaledDecimal(mulScaled(ls, rs)),
          };
        }
        const divided = divScaled(ls, rs);
        if (divided === null) return { error: '#DIV/0!' };
        return { kind: 'decimal', value: formatScaledDecimal(divided) };
      }
      case 'member': {
        const rawChain = unwrapMemberChain(node);
        if (rawChain) {
          const hasTrailingLength =
            rawChain.length >= 2 && rawChain.at(-1) === 'length';
          const chain = hasTrailingLength ? rawChain.slice(0, -1) : rawChain;
          let resolved: FormulaScalar | undefined;
          const [root, second, ...rest] = chain;
          if (chain.length === 1) {
            resolved = context.resolveField
              ? context.resolveField(root)
              : { error: '#NAME?' };
          } else if (root === 'formula' && second) {
            resolved = context.resolveFormula
              ? context.resolveFormula(second)
              : { error: '#NAME?' };
          } else if (root === 'note' && second) {
            resolved = context.resolveField
              ? context.resolveField(second)
              : null;
          } else if (root === 'file' && second) {
            resolved = readFileMetaProperty(context.file, second);
          } else if (root === 'this' && second) {
            if (context.resolveThis) {
              resolved = context.resolveThis(chain.slice(1));
            } else if (second === 'file' && rest[0]) {
              resolved = readFileMetaProperty(context.currentFile, rest[0]);
            } else {
              resolved = null;
            }
          }
          if (resolved !== undefined) {
            if (!hasTrailingLength) return resolved;
            if (isFormulaError(resolved)) return resolved;
            if (typeof resolved === 'string' || Array.isArray(resolved)) {
              return { kind: 'decimal', value: String(resolved.length) };
            }
            return { kind: 'decimal', value: '0' };
          }
        }
        const target = evaluateNode(node.object);
        if (isFormulaError(target)) return target;
        if (node.property === 'length') {
          if (typeof target === 'string' || Array.isArray(target)) {
            return { kind: 'decimal', value: String(target.length) };
          }
          return { kind: 'decimal', value: '0' };
        }
        return null;
      }
      case 'method': {
        const chain = unwrapMemberChain(node.object);
        const isRowFile = chain && chain.length === 1 && chain[0] === 'file';
        const isThisFile =
          chain &&
          chain.length === 2 &&
          chain[0] === 'this' &&
          chain[1] === 'file';
        if (isRowFile || isThisFile) {
          const meta = isThisFile ? context.currentFile : context.file;
          const argVals = node.args.map((a) => evaluateNode(a));
          for (const a of argVals) if (isFormulaError(a)) return a;
          const needle = formatFormulaScalar(argVals[0] ?? '');
          if (node.method === 'hasTag') {
            const tags = meta?.tags ?? [];
            const clean = needle.replace(/^#/, '').toLowerCase();
            return tags.some(
              (t) => t.replace(/^#/, '').toLowerCase() === clean
            );
          }
          if (node.method === 'inFolder') {
            const folder = (meta?.folder ?? '').replace(/^\/|\/$/g, '');
            const targetFolder = needle.replace(/^\/|\/$/g, '');
            if (!targetFolder) return true;
            return (
              folder === targetFolder || folder.startsWith(`${targetFolder}/`)
            );
          }
          if (node.method === 'hasLink') {
            const links = meta?.links ?? [];
            const targetLink = needle.toLowerCase();
            return links.some((l) => l.toLowerCase() === targetLink);
          }
          return { error: '#NAME?' };
        }

        const target = evaluateNode(node.object);
        if (isFormulaError(target)) return target;
        const argVals = node.args.map((a) => evaluateNode(a));
        for (const a of argVals) if (isFormulaError(a)) return a;

        switch (node.method) {
          case 'toFixed': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0] ? scalarToScaled(argVals[0]) : 0n;
            const digits =
              digitsScaled === null ? 0 : Number(digitsScaled / SCALE_FACTOR);
            return formatScaledDecimal(scaled, digits);
          }
          case 'round': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0] ? scalarToScaled(argVals[0]) : 0n;
            const digits =
              digitsScaled === null ? 0 : Number(digitsScaled / SCALE_FACTOR);
            return {
              kind: 'decimal',
              value: formatScaledDecimal(roundScaled(scaled, digits)),
            };
          }
          case 'abs': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            return {
              kind: 'decimal',
              value: formatScaledDecimal(scaled < 0n ? -scaled : scaled),
            };
          }
          case 'toString': {
            return formatFormulaScalar(target);
          }
          case 'lower': {
            return formatFormulaScalar(target).toLowerCase();
          }
          case 'upper': {
            return formatFormulaScalar(target).toUpperCase();
          }
          case 'trim': {
            return formatFormulaScalar(target).trim();
          }
          case 'contains': {
            const needle = formatFormulaScalar(argVals[0] ?? '');
            if (Array.isArray(target)) {
              return target.some(
                (item) =>
                  formatFormulaScalar(item).toLowerCase() ===
                  needle.toLowerCase()
              );
            }
            return formatFormulaScalar(target)
              .toLowerCase()
              .includes(needle.toLowerCase());
          }
          case 'startsWith': {
            return formatFormulaScalar(target).startsWith(
              formatFormulaScalar(argVals[0] ?? '')
            );
          }
          case 'endsWith': {
            return formatFormulaScalar(target).endsWith(
              formatFormulaScalar(argVals[0] ?? '')
            );
          }
          case 'join': {
            if (!Array.isArray(target)) return formatFormulaScalar(target);
            const sep = formatFormulaScalar(argVals[0] ?? ', ');
            const joined = target.map(formatFormulaScalar).join(sep);
            if (joined.length > maxConcat) {
              throw new BudgetError(`String length exceeds ${maxConcat}`);
            }
            return joined;
          }
          case 'sum':
          case 'mean':
          case 'avg':
          case 'min':
          case 'max':
          case 'count': {
            const items = Array.isArray(target) ? target : [target];
            return evaluateAggregate(node.method.toUpperCase(), items);
          }
          default: {
            return { error: '#NAME?' };
          }
        }
      }
      case 'call': {
        const fn = node.name.toUpperCase();
        if (fn === 'IF') {
          if (node.args.length < 2 || node.args.length > 3) {
            return { error: '#VALUE!' };
          }
          const cond = evaluateNode(node.args[0]);
          if (isFormulaError(cond)) return cond;
          if (toBoolean(cond)) {
            return evaluateNode(node.args[1]);
          }
          return node.args[2] ? evaluateNode(node.args[2]) : null;
        }
        if (fn === 'AND') {
          for (const arg of node.args) {
            const v = evaluateNode(arg);
            if (isFormulaError(v)) return v;
            if (!toBoolean(v)) return false;
          }
          return true;
        }
        if (fn === 'OR') {
          for (const arg of node.args) {
            const v = evaluateNode(arg);
            if (isFormulaError(v)) return v;
            if (toBoolean(v)) return true;
          }
          return false;
        }
        if (fn === 'NOT') {
          const v = node.args[0] ? evaluateNode(node.args[0]) : false;
          if (isFormulaError(v)) return v;
          return !toBoolean(v);
        }
        if (fn === 'COALESCE') {
          for (const arg of node.args) {
            const v = evaluateNode(arg);
            if (isFormulaError(v)) return v;
            if (v !== null && v !== '') return v;
          }
          return null;
        }

        const isAggCall = AGGREGATE_FN_NAMES.has(fn);
        const evalArgs = node.args.map((a) => evaluateNode(a, isAggCall));
        for (const v of evalArgs) {
          if (isFormulaError(v)) return v;
        }

        switch (fn) {
          case 'SUM':
          case 'AVG':
          case 'MEAN':
          case 'MIN':
          case 'MAX':
          case 'COUNT': {
            const flat = flattenArgs(evalArgs, tick);
            return evaluateAggregate(fn, flat);
          }
          case 'ROUND': {
            const target = evalArgs[0];
            if (target === undefined) return { error: '#VALUE!' };
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled =
              evalArgs[1] !== undefined ? scalarToScaled(evalArgs[1]) : 0n;
            if (digitsScaled === null) return { error: '#VALUE!' };
            const digits = Number(digitsScaled / SCALE_FACTOR);
            return {
              kind: 'decimal',
              value: formatScaledDecimal(roundScaled(scaled, digits)),
            };
          }
          case 'ABS': {
            const target = evalArgs[0];
            if (target === undefined) return { error: '#VALUE!' };
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            return {
              kind: 'decimal',
              value: formatScaledDecimal(scaled < 0n ? -scaled : scaled),
            };
          }
          case 'CONCAT': {
            let out = '';
            for (const item of flattenArgs(evalArgs)) {
              out += formatFormulaScalar(item);
              if (out.length > maxConcat) {
                throw new BudgetError(
                  `CONCAT output exceeds ${maxConcat} chars`
                );
              }
            }
            return out;
          }
          case 'LEN': {
            const target = evalArgs[0];
            if (Array.isArray(target)) {
              return { kind: 'decimal', value: String(target.length) };
            }
            return {
              kind: 'decimal',
              value: String(formatFormulaScalar(target ?? '').length),
            };
          }
          case 'LOWER': {
            return formatFormulaScalar(evalArgs[0] ?? '').toLowerCase();
          }
          case 'UPPER': {
            return formatFormulaScalar(evalArgs[0] ?? '').toUpperCase();
          }
          case 'CONTAINS': {
            const haystack = evalArgs[0] ?? '';
            const needle = formatFormulaScalar(evalArgs[1] ?? '');
            if (Array.isArray(haystack)) {
              return haystack.some(
                (item) =>
                  formatFormulaScalar(item).toLowerCase() ===
                  needle.toLowerCase()
              );
            }
            return formatFormulaScalar(haystack)
              .toLowerCase()
              .includes(needle.toLowerCase());
          }
          case 'NUMBER': {
            const s = scalarToScaled(evalArgs[0] ?? null);
            return s === null
              ? { error: '#VALUE!' }
              : { kind: 'decimal', value: formatScaledDecimal(s) };
          }
          case 'STRING': {
            return formatFormulaScalar(evalArgs[0] ?? '');
          }
          default: {
            return { error: '#NAME?' };
          }
        }
      }
      default: {
        return { error: '#VALUE!' };
      }
    }
  };

  const evaluateAggregate = (
    fn: string,
    items: readonly FormulaScalar[]
  ): FormulaScalar => {
    for (const item of items) {
      tick();
      if (isFormulaError(item)) return item;
    }
    if (fn === 'COUNT') {
      let count = 0;
      for (const item of items) {
        if (item !== null && item !== '') count += 1;
      }
      return { kind: 'decimal', value: String(count) };
    }
    const nums: bigint[] = [];
    for (const item of items) {
      if (item === null || item === '') continue;
      const s = scalarToScaled(item);
      if (s !== null) nums.push(s);
    }
    if (nums.length === 0) {
      return fn === 'SUM' ? { kind: 'decimal', value: '0' } : null;
    }
    if (fn === 'SUM') {
      let total = 0n;
      for (const n of nums) total = addScaled(total, n);
      return { kind: 'decimal', value: formatScaledDecimal(total) };
    }
    if (fn === 'AVG' || fn === 'MEAN') {
      let total = 0n;
      for (const n of nums) total = addScaled(total, n);
      const avg = divScaled(total, BigInt(nums.length) * SCALE_FACTOR);
      return avg === null
        ? { error: '#DIV/0!' }
        : { kind: 'decimal', value: formatScaledDecimal(avg) };
    }
    if (fn === 'MIN') {
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] < best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    }
    if (fn === 'MAX') {
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] > best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    }
    return { error: '#NAME?' };
  };

  try {
    const value = evaluateNode(ast);
    return {
      display: formatFormulaScalar(value),
      steps,
      value,
    };
  } catch (error) {
    if (error instanceof BudgetError) {
      const value: FormulaErrorValue = { error: '#BUDGET!' };
      return { display: '#BUDGET!', steps, value };
    }
    const value: FormulaErrorValue = { error: '#VALUE!' };
    return { display: '#VALUE!', steps, value };
  }
}

export function evaluateFormula(
  source: string,
  context: FormulaEvalContext,
  limits?: FormulaLimits
): FormulaEvalResult {
  const parsed = parseFormula(source, limits);
  if (!parsed.ok) {
    const value: FormulaErrorValue = { error: parsed.error };
    return { display: parsed.error, steps: 0, value };
  }
  return evaluateFormulaAst(parsed.ast, context, limits);
}

// --- Ledger Table Evaluator ---

const MAX_NODE_DEPTH = 64;

function isSkippedByAuthoredMode(
  node: LedgerTableNodeLike,
  authoredMode: 'accepted' | 'all' | 'original'
): boolean {
  if (authoredMode === 'all' || !Array.isArray(node.authored)) return false;
  if (authoredMode === 'original') {
    return node.authored.some((mark) => mark?.kind === 'insert');
  }
  return node.authored.some((mark) => mark?.kind === 'delete');
}

function extractNodeText(
  node: unknown,
  authoredMode: 'accepted' | 'all' | 'original' = 'accepted',
  depth = 0,
  budget?: { depthExceeded: boolean }
): string {
  if (depth > MAX_NODE_DEPTH) {
    if (budget) budget.depthExceeded = true;
    return '';
  }
  if (typeof node !== 'object' || node === null) return '';
  const n = node as LedgerTableNodeLike;
  if (isSkippedByAuthoredMode(n, authoredMode)) return '';
  if (typeof n.text === 'string') return n.text;
  if (!Array.isArray(n.children)) return '';
  let out = '';
  for (let i = 0; i < n.children.length; i += 1) {
    const childText = extractNodeText(
      n.children[i],
      authoredMode,
      depth + 1,
      budget
    );
    if (budget?.depthExceeded) return '';
    if (i > 0 && out && childText) {
      const child = n.children[i] as LedgerTableNodeLike;
      if (child && !('text' in child)) out += '\n';
    }
    out += childText;
  }
  return out;
}

export function slugifyColumnHeader(
  header: string,
  fallbackIndex: number
): string {
  const slug = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug || isBlockedPropertyKey(slug)) {
    return `col_${fallbackIndex + 1}`;
  }
  return /^[0-9]/.test(slug) ? `col_${slug}` : slug;
}

type RawGridCell = Readonly<{
  col: number;
  colSpan: number;
  isHeader: boolean;
  rawText: string;
  ref: string;
  row: number;
  rowSpan: number;
}>;

const LEDGER_EVAL_CACHE = new WeakMap<object, LedgerEvaluation>();

const AGGREGATE_FN_NAMES = new Set([
  'SUM',
  'AVG',
  'MEAN',
  'MIN',
  'MAX',
  'COUNT',
]);

const MAX_LEDGER_ROWS = 2000;
const MAX_LEDGER_COLS = 200;
const MAX_LEDGER_GRID_CELLS = 10_000;

function isColumnTotalFormulaForColumn(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  const walk = (node: FormulaAstNode): boolean => {
    switch (node.kind) {
      case 'call': {
        if (AGGREGATE_FN_NAMES.has(node.name.toUpperCase())) {
          for (const arg of node.args) {
            if (
              arg.kind === 'identifier' &&
              arg.name.toLowerCase() === colSlug
            ) {
              return true;
            }
            if (arg.kind === 'range') {
              const start = parseCellRefCoords(arg.from);
              const end = parseCellRefCoords(arg.to);
              if (
                start &&
                end &&
                start.col === colIndex &&
                end.col === colIndex &&
                Math.abs(end.row - start.row) > 0 &&
                !(start.row === cellRow && end.row === cellRow)
              ) {
                return true;
              }
            }
          }
        }
        return node.args.some(walk);
      }
      case 'binary': {
        return walk(node.left) || walk(node.right);
      }
      case 'unary': {
        return walk(node.operand);
      }
      case 'method': {
        return walk(node.object) || node.args.some(walk);
      }
      case 'member': {
        return walk(node.object);
      }
      default: {
        return false;
      }
    }
  };
  return walk(ast);
}

export function evaluateLedgerTable(
  tableNode: LedgerTableNodeLike,
  options?: LedgerEvaluateOptions
): LedgerEvaluation {
  const canUseCache = !options;
  if (canUseCache && typeof tableNode === 'object' && tableNode !== null) {
    const cached = LEDGER_EVAL_CACHE.get(tableNode);
    if (cached) return cached;
  }

  const rawRows = Array.isArray(tableNode.children) ? tableNode.children : [];
  if (rawRows.length > MAX_LEDGER_ROWS) {
    return {
      budgetExceeded: true,
      cellByCoord: new Map(),
      cellByRef: new Map(),
      colCount: 0,
      columnHeaders: [],
      columnSlugs: [],
      errorCount: 1,
      formulaCount: 0,
      hasHeaderRow: false,
      rowCount: rawRows.length,
      rows: [],
      summaries: [],
      workCount: 0,
    };
  }

  const authoredMode = options?.authoredMode ?? 'accepted';
  const textBudget = { depthExceeded: false };
  const occupied = new Set<string>();
  const rawGrid: RawGridCell[][] = [];
  const rawByCoord = new Map<string, RawGridCell>();
  const rawByRef = new Map<string, RawGridCell>();
  let maxCol = 0;
  let workCount = 0;
  let totalRawCells = 0;
  let occupiedCells = 0;

  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
    const rowNode = rawRows[rowIndex] as LedgerTableNodeLike | undefined;
    const rowCells = Array.isArray(rowNode?.children) ? rowNode.children : [];
    const placedRow: RawGridCell[] = [];
    let colCursor = 0;

    for (const cellUnknown of rowCells) {
      workCount += 1;
      totalRawCells += 1;
      while (occupied.has(`${rowIndex}:${colCursor}`)) {
        colCursor += 1;
      }
      const cell = (cellUnknown ?? {}) as LedgerTableNodeLike;
      const colSpan = Math.max(1, Math.min(64, Math.trunc(cell.colSpan ?? 1)));
      const rowSpan = Math.max(1, Math.min(64, Math.trunc(cell.rowSpan ?? 1)));
      occupiedCells += colSpan * rowSpan;
      if (
        colCursor + colSpan > MAX_LEDGER_COLS ||
        occupiedCells > MAX_LEDGER_GRID_CELLS
      ) {
        return {
          budgetExceeded: true,
          cellByCoord: new Map(),
          cellByRef: new Map(),
          colCount: maxCol,
          columnHeaders: [],
          columnSlugs: [],
          errorCount: 1,
          formulaCount: 0,
          hasHeaderRow: false,
          rowCount: rawRows.length,
          rows: [],
          summaries: [],
          workCount,
        };
      }
      const rawText = extractNodeText(cell, authoredMode, 0, textBudget).trim();
      if (textBudget.depthExceeded) {
        return {
          budgetExceeded: true,
          cellByCoord: new Map(),
          cellByRef: new Map(),
          colCount: maxCol,
          columnHeaders: [],
          columnSlugs: [],
          errorCount: 1,
          formulaCount: 0,
          hasHeaderRow: false,
          rowCount: rawRows.length,
          rows: [],
          summaries: [],
          workCount,
        };
      }
      const ref = formatCellRef(rowIndex, colCursor);
      const gridCell: RawGridCell = {
        col: colCursor,
        colSpan,
        isHeader: cell.header === true || cell.type === 'th',
        rawText,
        ref,
        row: rowIndex,
        rowSpan,
      };
      placedRow.push(gridCell);
      rawByRef.set(ref, gridCell);

      for (let r = 0; r < rowSpan; r += 1) {
        for (let c = 0; c < colSpan; c += 1) {
          const coord = `${rowIndex + r}:${colCursor + c}`;
          occupied.add(coord);
          rawByCoord.set(coord, gridCell);
        }
      }
      colCursor += colSpan;
      if (colCursor > maxCol) maxCol = colCursor;
    }
    rawGrid.push(placedRow);
  }

  const rowCount = rawRows.length;
  const colCount = maxCol;
  const firstRow = rawGrid[0] ?? [];
  const hasHeaderRow =
    options?.headerRow ?? firstRow.some((cell) => cell.isHeader);

  const columnHeaders: string[] = [];
  const columnSlugs: string[] = [];
  const slugToCol = new Map<string, number>();

  for (let c = 0; c < colCount; c += 1) {
    const headerCell = hasHeaderRow ? rawByCoord.get(`0:${c}`) : undefined;
    const label =
      headerCell?.rawText || formatCellRef(0, c).replace(/\d+$/, '');
    const baseSlug = slugifyColumnHeader(label, c);
    let slug = baseSlug;
    let suffix = 2;
    while (slugToCol.has(slug)) {
      slug = `${baseSlug}_${suffix}`;
      suffix += 1;
    }
    columnHeaders.push(label);
    columnSlugs.push(slug);
    slugToCol.set(slug, c);
  }

  const evaluatedByRef = new Map<string, LedgerCellResult>();
  const evaluatedByCoord = new Map<string, LedgerCellResult>();
  const visiting = new Set<string>();
  const parsedAstByRef = new Map<string, FormulaParseResult>();

  const maxSteps =
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(250_000, totalRawCells * 64));
  let budgetExceeded = false;

  const parseCellIfFormula = (cell: RawGridCell): FormulaParseResult | null => {
    if (!cell.rawText.startsWith('=')) return null;
    const existing = parsedAstByRef.get(cell.ref);
    if (existing) return existing;
    const parsed = parseFormula(cell.rawText, options?.limits);
    parsedAstByRef.set(cell.ref, parsed);
    return parsed;
  };

  const evalCell = (cell: RawGridCell): LedgerCellResult => {
    const cached = evaluatedByRef.get(cell.ref);
    if (cached) return cached;

    if (!cell.rawText.startsWith('=')) {
      const cleanedNum = cleanDisplayDecimalString(cell.rawText);
      let value: FormulaScalar = cell.rawText;
      if (!cell.rawText) {
        value = null;
      } else if (cleanedNum !== null) {
        const scaled = parseDecimalToScaled(cleanedNum);
        if (scaled !== null) {
          value = { kind: 'decimal', value: formatScaledDecimal(scaled) };
        }
      }
      const res: LedgerCellResult = {
        col: cell.col,
        colSpan: cell.colSpan,
        display: cell.rawText,
        isFormula: false,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value,
      };
      evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (visiting.has(cell.ref)) {
      return {
        col: cell.col,
        colSpan: cell.colSpan,
        display: '#CYCLE!',
        error: '#CYCLE!',
        formula: cell.rawText,
        isFormula: true,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value: { error: '#CYCLE!' },
      };
    }

    visiting.add(cell.ref);
    const parsed = parseCellIfFormula(cell);
    if (!parsed) return null as never;
    let evalValue: FormulaScalar;
    if (!parsed.ok) {
      evalValue = { error: parsed.error };
      if (parsed.error === '#BUDGET!') budgetExceeded = true;
    } else if (workCount >= maxSteps) {
      budgetExceeded = true;
      evalValue = { error: '#BUDGET!' };
    } else {
      const remainingSteps = Math.max(1, maxSteps - workCount);
      const resolveCellByRef = (ref: string): FormulaScalar => {
        const target = rawByRef.get(ref);
        if (!target) {
          const coords = parseCellRefCoords(ref);
          const spanned = coords
            ? rawByCoord.get(`${coords.row}:${coords.col}`)
            : undefined;
          if (!spanned) return { error: '#REF!' };
          return evalCell(spanned).value;
        }
        return evalCell(target).value;
      };
      const evalRes = evaluateFormulaAst(
        parsed.ast,
        {
          resolveCell: resolveCellByRef,
          resolveField: (name, fieldOpts) => {
            const lowerSlug = name.toLowerCase();
            const targetCol = slugToCol.get(lowerSlug);
            if (targetCol === undefined) {
              const maybeCell = normalizeCellRef(name);
              if (maybeCell) {
                return resolveCellByRef(maybeCell);
              }
              return { error: '#NAME?' };
            }
            if (fieldOpts?.inAggregate) {
              const vals: FormulaScalar[] = [];
              const startRow = hasHeaderRow ? 1 : 0;
              const targetSlug = columnSlugs[targetCol] ?? lowerSlug;
              for (let r = startRow; r < rowCount; r += 1) {
                workCount += 1;
                if (workCount > maxSteps) {
                  budgetExceeded = true;
                  return [{ error: '#BUDGET!' }];
                }
                if (r === cell.row && targetCol === cell.col) continue;
                const candidate = rawByCoord.get(`${r}:${targetCol}`);
                if (!candidate || candidate.row !== r) continue;
                const candAst = parseCellIfFormula(candidate);
                if (
                  candAst?.ok &&
                  isColumnTotalFormulaForColumn(
                    candAst.ast,
                    targetCol,
                    targetSlug,
                    r
                  )
                ) {
                  continue;
                }
                vals.push(evalCell(candidate).value);
              }
              return vals;
            }
            const sameRow = rawByCoord.get(`${cell.row}:${targetCol}`);
            if (!sameRow) return null;
            return evalCell(sameRow).value;
          },
          resolveRange: (from, to) => {
            const start = parseCellRefCoords(from);
            const end = parseCellRefCoords(to);
            if (!start || !end) return [{ error: '#REF!' }];
            const minR = Math.max(0, Math.min(start.row, end.row));
            const maxR = Math.min(rowCount - 1, Math.max(start.row, end.row));
            const minC = Math.max(0, Math.min(start.col, end.col));
            const maxC = Math.min(colCount - 1, Math.max(start.col, end.col));
            if (minR > maxR || minC > maxC) return [];
            const spanSize = (maxR - minR + 1) * (maxC - minC + 1);
            if (workCount + spanSize > maxSteps) {
              budgetExceeded = true;
              workCount = maxSteps;
              return [{ error: '#BUDGET!' }];
            }
            const out: FormulaScalar[] = [];
            const seenRefs = new Set<string>();
            for (let r = minR; r <= maxR; r += 1) {
              for (let c = minC; c <= maxC; c += 1) {
                workCount += 1;
                if (workCount > maxSteps) {
                  budgetExceeded = true;
                  return [{ error: '#BUDGET!' }];
                }
                const target = rawByCoord.get(`${r}:${c}`);
                if (!target || seenRefs.has(target.ref)) continue;
                seenRefs.add(target.ref);
                out.push(evalCell(target).value);
              }
            }
            return out;
          },
        },
        { ...options?.limits, maxSteps: remainingSteps }
      );
      workCount += evalRes.steps;
      if (workCount >= maxSteps) budgetExceeded = true;
      evalValue = evalRes.value;
    }
    visiting.delete(cell.ref);

    const error = isFormulaError(evalValue) ? evalValue.error : undefined;
    const result: LedgerCellResult = {
      col: cell.col,
      colSpan: cell.colSpan,
      display: formatFormulaScalar(evalValue),
      ...(error ? { error } : {}),
      formula: cell.rawText,
      isFormula: true,
      isHeader: cell.isHeader,
      rawText: cell.rawText,
      ref: cell.ref,
      row: cell.row,
      rowSpan: cell.rowSpan,
      value: evalValue,
    };
    evaluatedByRef.set(cell.ref, result);
    return result;
  };

  let formulaCount = 0;
  let errorCount = 0;
  const rows: LedgerCellResult[][] = [];

  for (const rawRow of rawGrid) {
    const outRow: LedgerCellResult[] = [];
    for (const rawCell of rawRow) {
      const evaluated = evalCell(rawCell);
      outRow.push(evaluated);
      if (evaluated.isFormula) formulaCount += 1;
      if (evaluated.error) errorCount += 1;
      for (let r = 0; r < evaluated.rowSpan; r += 1) {
        for (let c = 0; c < evaluated.colSpan; c += 1) {
          evaluatedByCoord.set(
            `${evaluated.row + r}:${evaluated.col + c}`,
            evaluated
          );
        }
      }
    }
    rows.push(outRow);
  }

  // Compute column summaries across non-header, non-column-total data rows.
  const summaries: LedgerColumnSummary[] = [];
  const dataStartRow = hasHeaderRow ? 1 : 0;
  for (let c = 0; c < colCount; c += 1) {
    const numericVals: bigint[] = [];
    let count = 0;
    const colSlug = columnSlugs[c] ?? `col_${c + 1}`;
    for (let r = dataStartRow; r < rowCount; r += 1) {
      const cell = evaluatedByCoord.get(`${r}:${c}`);
      if (!cell || cell.row !== r || cell.col !== c) continue;
      if (cell.isFormula) {
        const parsed = parsedAstByRef.get(cell.ref);
        if (
          parsed?.ok &&
          isColumnTotalFormulaForColumn(parsed.ast, c, colSlug, r)
        ) {
          continue;
        }
      }
      if (
        cell.value !== null &&
        cell.value !== '' &&
        !isFormulaError(cell.value)
      ) {
        count += 1;
        const s = scalarToScaled(cell.value);
        if (s !== null) numericVals.push(s);
      }
    }

    let sumVal: DecimalValue | null = null;
    let avgVal: DecimalValue | null = null;
    let minVal: DecimalValue | null = null;
    let maxVal: DecimalValue | null = null;

    if (numericVals.length > 0) {
      try {
        let total = 0n;
        let min = numericVals[0];
        let max = numericVals[0];
        for (const n of numericVals) {
          total = addScaled(total, n);
          if (n < min) min = n;
          if (n > max) max = n;
        }
        sumVal = { kind: 'decimal', value: formatScaledDecimal(total) };
        const avg = divScaled(total, BigInt(numericVals.length) * SCALE_FACTOR);
        if (avg !== null) {
          avgVal = { kind: 'decimal', value: formatScaledDecimal(avg) };
        }
        minVal = { kind: 'decimal', value: formatScaledDecimal(min) };
        maxVal = { kind: 'decimal', value: formatScaledDecimal(max) };
      } catch {
        // Magnitude overflow leaves summaries null rather than crashing render.
      }
    }

    summaries.push({
      avg: avgVal,
      col: c,
      count,
      header: columnHeaders[c] ?? '',
      max: maxVal,
      min: minVal,
      slug: columnSlugs[c] ?? `col_${c + 1}`,
      sum: sumVal,
    });
  }

  const evaluation: LedgerEvaluation = {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cellByCoord: evaluatedByCoord,
    cellByRef: evaluatedByRef,
    colCount,
    columnHeaders,
    columnSlugs,
    errorCount,
    formulaCount,
    hasHeaderRow,
    rowCount,
    rows,
    summaries,
    workCount,
  };

  if (canUseCache && typeof tableNode === 'object' && tableNode !== null) {
    LEDGER_EVAL_CACHE.set(tableNode, evaluation);
  }
  return evaluation;
}

// --- OWASP Spreadsheet CSV Sanitizer ---

function hasDangerousCsvLead(text: string): boolean {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (
      code <= 0x20 ||
      code === 0x00_a0 ||
      (code >= 0x20_00 && code <= 0x20_0f) ||
      code === 0x30_00 ||
      code === 0xfe_ff
    ) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) {
        return true;
      }
      idx += 1;
      continue;
    }
    const ch = text[idx];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20'
    );
  }
  return false;
}

function csvQuote(field: string): string {
  if (
    field.includes(',') ||
    field.includes(';') ||
    field.includes('\t') ||
    field.includes('"') ||
    field.includes('\n') ||
    field.includes('\r')
  ) {
    return `"${field.replaceAll('"', '""')}"`;
  }
  return field;
}

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV Injection) across headers and cells.
 * Pure finite numeric outputs (e.g. `-50.00` from the decimal engine) stay numeric;
 * all untrusted strings with leading whitespace/control + `[=+\-@\t\r\n＝＋－＠]`
 * are prefixed with `'` and RFC-4180 quoted.
 * Note: Spreadsheet apps such as Excel may strip leading `'` if a user re-saves CSV.
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return csvQuote(String(value));
  }
  if (isDecimalValue(value)) {
    const scaled = parseDecimalToScaled(value.value);
    if (scaled !== null) return csvQuote(formatScaledDecimal(scaled));
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const text = isFormulaError(value)
    ? value.error
    : Array.isArray(value)
      ? value
          .map((v) => formatFormulaScalar(normalizeCanonicalScalar(v)))
          .join(', ')
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);

  const safe = hasDangerousCsvLead(text) ? `'${text}` : text;
  return csvQuote(safe);
}

export function exportLedgerCsv(
  evaluation: LedgerEvaluation,
  options?: Readonly<{ includeSummaries?: boolean }>
): string {
  const lines: string[] = [];
  for (const row of evaluation.rows) {
    const cols: string[] = Array.from(
      { length: evaluation.colCount },
      () => ''
    );
    for (const cell of row) {
      cols[cell.col] = sanitizeSpreadsheetCell(
        cell.isHeader ? cell.rawText : cell.value
      );
    }
    lines.push(cols.join(','));
  }
  if (
    options?.includeSummaries &&
    evaluation.summaries.some((s) => s.sum !== null)
  ) {
    const summaryCols = evaluation.summaries.map((s, idx) => {
      if (s.sum !== null) return sanitizeSpreadsheetCell(s.sum);
      return idx === 0 ? sanitizeSpreadsheetCell('Total') : '';
    });
    lines.push(summaryCols.join(','));
  }
  return lines.join('\r\n');
}

export function exportRecordsRowsCsv(
  columns: readonly string[],
  columnLabels: Readonly<Record<string, string>>,
  rows: ReadonlyArray<Readonly<Record<string, FormulaScalar>>>
): string {
  const headerLine = columns
    .map((col) =>
      sanitizeSpreadsheetCell(
        Object.hasOwn(columnLabels, col) ? columnLabels[col] : col
      )
    )
    .join(',');
  const bodyLines = rows.map((row) =>
    columns
      .map((col) =>
        sanitizeSpreadsheetCell(Object.hasOwn(row, col) ? row[col] : null)
      )
      .join(',')
  );
  return [headerLine, ...bodyLines].join('\r\n');
}

// --- Zero-Dep Bounded YAML & Basic TOML Parser ---

type YamlNode = Record<string, unknown> | boolean | null | string | unknown[];

function stripYamlInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')
    ) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function findYamlKeySeparator(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === ':' && !inSingle && !inDouble) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return i;
      }
    }
  }
  return -1;
}

function isSingleQuotedYamlLiteral(t: string): boolean {
  if (t.length < 2) return false;
  const quote = t[0];
  if ((quote !== '"' && quote !== "'") || t.at(-1) !== quote) return false;
  for (let i = 1; i < t.length - 1; i += 1) {
    const ch = t[i];
    if (quote === '"' && ch === '\\') {
      i += 1;
      if (i >= t.length - 1) return false;
      continue;
    }
    if (quote === "'" && ch === "'" && t[i + 1] === "'") {
      i += 1;
      continue;
    }
    if (ch === quote) return false;
  }
  return true;
}

function unquoteYamlString(raw: string): string {
  const t = raw.trim();
  if (!isSingleQuotedYamlLiteral(t)) return t;
  if (t.startsWith('"')) {
    return t.slice(1, -1).replace(/\\([\\"nrt])/g, (_match, esc: string) => {
      switch (esc) {
        case 'n': {
          return '\n';
        }
        case 'r': {
          return '\r';
        }
        case 't': {
          return '\t';
        }
        default: {
          return esc;
        }
      }
    });
  }
  return t.slice(1, -1).replaceAll("''", "'");
}

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLen(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function parseYamlFlowArray(
  raw: string,
  depth = 0,
  diagnostics?: string[]
): unknown[] {
  if (depth > MAX_YAML_DEPTH) {
    diagnostics?.push(`YAML flow nesting exceeds ${MAX_YAML_DEPTH}`);
    return [];
  }
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items: unknown[] = [];
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let start = 0;
  for (let i = 0; i <= inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    }
    if (
      (ch === ',' && !inSingle && !inDouble && bracketDepth === 0) ||
      i === inner.length
    ) {
      const seg = inner.slice(start, i).trim();
      if (seg) items.push(parseYamlScalar(seg, depth + 1, diagnostics));
      start = i + 1;
    }
  }
  return items;
}

function parseYamlScalar(
  raw: string,
  depth = 0,
  diagnostics?: string[]
): YamlNode {
  const t = raw.trim();
  if (!t || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (isSingleQuotedYamlLiteral(t)) {
    return unquoteYamlString(t);
  }
  if (t.startsWith('[') && t.endsWith(']')) {
    return parseYamlFlowArray(t, depth, diagnostics);
  }
  if (t === '{}') return Object.create(null);
  if (STRICT_DECIMAL_RE.test(t)) {
    const scaled = parseDecimalToScaled(t);
    if (scaled !== null) {
      return {
        kind: 'decimal',
        value: formatScaledDecimal(scaled),
      };
    }
  }
  return t;
}

function parseYamlDocument(
  source: string
): Readonly<{ diagnostics: string[]; value: Record<string, unknown> }> {
  const diagnostics: string[] = [];
  const root = Object.create(null) as Record<string, unknown>;
  if (utf8ByteLen(source) > MAX_YAML_BYTES) {
    diagnostics.push(`YAML input exceeds ${MAX_YAML_BYTES} byte limit`);
    return { diagnostics, value: root };
  }

  const rawLines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  type LineEntry = Readonly<{ indent: number; raw: string; text: string }>;
  const lines: LineEntry[] = [];
  for (const rawLine of rawLines) {
    const cleaned = stripYamlInlineComment(rawLine);
    if (!cleaned.trim()) continue;
    let indent = 0;
    while (indent < cleaned.length && cleaned[indent] === ' ') indent += 1;
    lines.push({ indent, raw: rawLine, text: cleaned.slice(indent) });
  }

  let index = 0;

  const parseChildBlock = (parentIndent: number, depth: number): unknown => {
    if (index < lines.length) {
      const nextLine = lines[index];
      if (
        nextLine.indent === parentIndent &&
        (nextLine.text === '-' || nextLine.text.startsWith('- '))
      ) {
        return parseBlock(parentIndent, depth);
      }
    }
    return parseBlock(parentIndent + 1, depth);
  };

  const parseBlock = (minIndent: number, depth: number): unknown => {
    if (depth > MAX_YAML_DEPTH) {
      diagnostics.push(`YAML nesting exceeds max depth ${MAX_YAML_DEPTH}`);
      return Object.create(null);
    }
    if (index >= lines.length) return Object.create(null);
    const first = lines[index];
    if (first.indent < minIndent) return Object.create(null);

    if (first.text === '-' || first.text.startsWith('- ')) {
      const seqIndent = first.indent;
      const arr: unknown[] = [];
      while (index < lines.length) {
        const line = lines[index];
        if (line.indent < seqIndent) break;
        if (line.indent > seqIndent) {
          index += 1;
          continue;
        }
        if (!(line.text === '-' || line.text.startsWith('- '))) break;
        const rest = line.text.slice(1).trim();
        index += 1;
        if (!rest) {
          arr.push(parseBlock(seqIndent + 1, depth + 1));
          continue;
        }
        const colonIdx = findYamlKeySeparator(rest);
        if (colonIdx > 0) {
          const itemObj = Object.create(null) as Record<string, unknown>;
          const key = unquoteYamlString(rest.slice(0, colonIdx));
          const valStr = rest.slice(colonIdx + 1).trim();
          if (!isBlockedPropertyKey(key)) {
            if (!valStr) {
              itemObj[key] = parseBlock(seqIndent + 2, depth + 1);
            } else {
              itemObj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
            }
          }
          // Consume sibling map keys indented deeper than the `-` marker.
          while (index < lines.length && lines[index].indent > seqIndent) {
            const sub = lines[index];
            const subColon = findYamlKeySeparator(sub.text);
            if (subColon <= 0) break;
            const subKey = unquoteYamlString(sub.text.slice(0, subColon));
            const subVal = sub.text.slice(subColon + 1).trim();
            index += 1;
            if (isBlockedPropertyKey(subKey)) continue;
            if (!subVal) {
              itemObj[subKey] = parseChildBlock(sub.indent, depth + 1);
            } else {
              itemObj[subKey] = parseYamlScalar(subVal, depth + 1, diagnostics);
            }
          }
          arr.push(itemObj);
        } else {
          arr.push(parseYamlScalar(rest, depth + 1, diagnostics));
        }
      }
      return arr;
    }

    const mapIndent = first.indent;
    const obj = Object.create(null) as Record<string, unknown>;
    while (index < lines.length) {
      const line = lines[index];
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) {
        index += 1;
        continue;
      }
      const colonIdx = findYamlKeySeparator(line.text);
      if (colonIdx <= 0) {
        diagnostics.push(
          `Skipped unparseable YAML line: ${line.text.slice(0, 40)}`
        );
        index += 1;
        continue;
      }
      const key = unquoteYamlString(line.text.slice(0, colonIdx));
      const valStr = line.text.slice(colonIdx + 1).trim();
      index += 1;
      if (isBlockedPropertyKey(key)) {
        if (!valStr) parseChildBlock(mapIndent, depth + 1);
        continue;
      }
      if (valStr === '|' || valStr === '>') {
        const blockLines: string[] = [];
        while (index < lines.length && lines[index].indent > mapIndent) {
          blockLines.push(lines[index].text);
          index += 1;
        }
        obj[key] = blockLines.join(valStr === '|' ? '\n' : ' ');
      } else if (!valStr) {
        obj[key] = parseChildBlock(mapIndent, depth + 1);
      } else {
        obj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
      }
    }
    return obj;
  };

  const parsed = parseBlock(0, 0);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return { diagnostics, value: parsed as Record<string, unknown> };
  }
  return { diagnostics, value: root };
}

function parseBasicTomlDocument(
  source: string
): Readonly<{ diagnostics: string[]; value: Record<string, unknown> }> {
  const diagnostics: string[] = [];
  const obj = Object.create(null) as Record<string, unknown>;
  if (utf8ByteLen(source) > MAX_YAML_BYTES) {
    diagnostics.push(`TOML frontmatter exceeds ${MAX_YAML_BYTES} byte limit`);
    return { diagnostics, value: obj };
  }
  const lines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  for (const rawLine of lines) {
    const cleaned = stripYamlInlineComment(rawLine).trim();
    if (!cleaned) continue;
    if (cleaned.startsWith('[')) {
      diagnostics.push(
        `Unsupported TOML table header: ${cleaned.slice(0, 40)}`
      );
      continue;
    }
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) {
      diagnostics.push(`Unsupported TOML line: ${cleaned.slice(0, 40)}`);
      continue;
    }
    const key = unquoteYamlString(cleaned.slice(0, eqIdx));
    const valStr = cleaned.slice(eqIdx + 1).trim();
    if (isBlockedPropertyKey(key)) continue;
    obj[key] = parseYamlScalar(valStr, 0, diagnostics);
  }
  return { diagnostics, value: obj };
}

function extractRawFrontmatterFromMarkdown(
  markdown: string
): FrontmatterBlockInput | null {
  const source = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown;
  const lines = source
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n');
  const first = lines[0]?.trim();
  if (first !== '---' && first !== '+++') return null;
  const format: 'toml' | 'yaml' = first === '+++' ? 'toml' : 'yaml';
  const closeFence = format === 'toml' ? '+++' : '---';
  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === closeFence || (format === 'yaml' && trimmed === '...')) {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) return null;
  return {
    format,
    value: lines.slice(1, endIndex).join('\n'),
  };
}

function toRecordFieldValue(value: unknown): RecordFieldValue {
  if (value === null || value === undefined) return null;
  if (isDecimalValue(value)) return value;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const scaled = parseDecimalToScaled(String(value));
    return scaled === null
      ? String(value)
      : { kind: 'decimal', value: formatScaledDecimal(scaled) };
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      isDecimalValue(item) ? item.value : String(item ?? '')
    );
  }
  return null;
}

export function parseFrontmatterRecord(
  input: FrontmatterRecordInput
): WorkspaceRecordResult {
  const block =
    input.frontmatter ??
    (input.markdown ? extractRawFrontmatterFromMarkdown(input.markdown) : null);

  let diagnostics: string[] = [];
  let rawObj: Record<string, unknown> = Object.create(null);

  if (block) {
    const parsed =
      block.format === 'toml'
        ? parseBasicTomlDocument(block.value)
        : parseYamlDocument(block.value);
    ({ diagnostics, value: rawObj } = parsed);
  }

  const properties: Record<string, RecordFieldValue> = {};
  for (const key of Object.keys(rawObj)) {
    if (isBlockedPropertyKey(key)) continue;
    properties[key] = toRecordFieldValue(rawObj[key]);
  }

  const rawPath = input.file?.path ?? input.id ?? 'untitled.md';
  const normalizedPath = rawPath.replace(/^\/+/, '');
  const lastSlash = normalizedPath.lastIndexOf('/');
  const folder =
    input.file?.folder ??
    (lastSlash === -1 ? '' : normalizedPath.slice(0, lastSlash));
  const baseName =
    input.file?.name ??
    (lastSlash === -1
      ? normalizedPath
      : normalizedPath.slice(lastSlash + 1)
    ).replace(/\.[^.]+$/, '');

  const tagsFromProps = Array.isArray(properties.tags)
    ? properties.tags
    : typeof properties.tag === 'string'
      ? [properties.tag]
      : [];

  const file: WorkspaceFileMeta = {
    backlinks: input.file?.backlinks ?? [],
    ext: input.file?.ext ?? 'md',
    folder,
    links: input.file?.links ?? [],
    mtime: input.file?.mtime,
    name: baseName,
    path: normalizedPath,
    tags: input.file?.tags ?? tagsFromProps,
  };

  return {
    diagnostics,
    record: {
      file,
      id: input.id ?? normalizedPath,
      properties,
    },
  };
}

// --- Obsidian Bases `.base` Parser & Evaluator ---

function parseFilterNode(
  raw: unknown,
  diagnostics: string[],
  depth = 0
): BasesFilterNode | undefined {
  if (depth > MAX_YAML_DEPTH) {
    diagnostics.push('Filter nesting depth exceeded');
    return undefined;
  }
  if (typeof raw === 'string') {
    const parsed = parseFormula(raw);
    if (!parsed.ok) {
      diagnostics.push(`Invalid filter expression "${raw}": ${parsed.message}`);
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    const children = raw
      .map((item) => parseFilterNode(item, diagnostics, depth + 1))
      .filter((item): item is BasesFilterNode => item !== undefined);
    return children.length > 0 ? { and: children } : undefined;
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.and)) {
      const children = rec.and
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { and: children };
    }
    if (Array.isArray(rec.or)) {
      const children = rec.or
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { or: children };
    }
    if (Array.isArray(rec.not)) {
      const children = rec.not
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { not: children };
    }
    if (typeof rec.not === 'string') {
      return { not: [rec.not] };
    }
  }
  return undefined;
}

const VALID_VIEW_TYPES = new Set<BasesViewType>([
  'table',
  'board',
  'cards',
  'list',
]);

export function parseBasesQuerySpec(yaml: string): BasesParseResult {
  const { diagnostics, value } = parseYamlDocument(yaml);
  const formulas: Record<string, string> = {};
  const properties: Record<string, BasesPropertyMeta> = {};
  const summaries: Record<string, string> = {};

  if (
    value.formulas &&
    typeof value.formulas === 'object' &&
    !Array.isArray(value.formulas)
  ) {
    for (const [key, rawExpr] of Object.entries(
      value.formulas as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key)) continue;
      let expr: string | null = null;
      if (typeof rawExpr === 'string') {
        expr = rawExpr;
      } else if (isDecimalValue(rawExpr)) {
        expr = rawExpr.value;
      } else if (typeof rawExpr === 'boolean' || typeof rawExpr === 'number') {
        expr = String(rawExpr);
      }
      if (expr === null) continue;
      const parsed = parseFormula(expr);
      if (!parsed.ok) {
        diagnostics.push(`Invalid formula "${key}": ${parsed.message}`);
      }
      formulas[key] = expr;
    }
  }

  if (
    value.properties &&
    typeof value.properties === 'object' &&
    !Array.isArray(value.properties)
  ) {
    for (const [key, meta] of Object.entries(
      value.properties as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key) || !meta || typeof meta !== 'object') {
        continue;
      }
      const m = meta as Record<string, unknown>;
      properties[key] = {
        ...(typeof m.displayName === 'string'
          ? { displayName: m.displayName }
          : {}),
        ...(typeof m.format === 'string' ? { format: m.format } : {}),
      };
    }
  }

  if (
    value.summaries &&
    typeof value.summaries === 'object' &&
    !Array.isArray(value.summaries)
  ) {
    for (const [key, expr] of Object.entries(
      value.summaries as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key) || typeof expr !== 'string') continue;
      summaries[key] = expr;
    }
  }

  const globalFilters = parseFilterNode(value.filters, diagnostics);
  const views: BasesViewSpec[] = [];

  if (Array.isArray(value.views)) {
    for (const rawView of value.views) {
      if (!rawView || typeof rawView !== 'object' || Array.isArray(rawView)) {
        continue;
      }
      const v = rawView as Record<string, unknown>;
      const rawType =
        typeof v.type === 'string' ? v.type.toLowerCase() : 'table';
      const normalizedType: BasesViewType = VALID_VIEW_TYPES.has(
        rawType as BasesViewType
      )
        ? (rawType as BasesViewType)
        : rawType === 'kanban'
          ? 'board'
          : 'table';
      if (
        !VALID_VIEW_TYPES.has(rawType as BasesViewType) &&
        rawType !== 'kanban'
      ) {
        diagnostics.push(
          `Unsupported view type "${rawType}", falling back to table`
        );
      }

      const name =
        typeof v.name === 'string' && v.name.trim()
          ? v.name.trim()
          : `${normalizedType[0].toUpperCase()}${normalizedType.slice(1)}`;

      const order = Array.isArray(v.order)
        ? v.order.filter((item): item is string => typeof item === 'string')
        : undefined;

      let groupBy: BasesGroupBy | undefined;
      if (typeof v.groupBy === 'string' && v.groupBy.trim()) {
        groupBy = { direction: 'asc', property: v.groupBy.trim() };
      } else if (
        v.groupBy &&
        typeof v.groupBy === 'object' &&
        !Array.isArray(v.groupBy)
      ) {
        const gb = v.groupBy as Record<string, unknown>;
        if (typeof gb.property === 'string' && gb.property.trim()) {
          groupBy = {
            direction:
              typeof gb.direction === 'string' &&
              gb.direction.toLowerCase() === 'desc'
                ? 'desc'
                : 'asc',
            property: gb.property.trim(),
          };
        }
      }

      const sort: BasesSortRule[] = [];
      if (Array.isArray(v.sort)) {
        for (const rawSort of v.sort) {
          if (typeof rawSort === 'string' && rawSort.trim()) {
            sort.push({ direction: 'asc', property: rawSort.trim() });
          } else if (
            rawSort &&
            typeof rawSort === 'object' &&
            !Array.isArray(rawSort)
          ) {
            const sr = rawSort as Record<string, unknown>;
            if (typeof sr.property === 'string' && sr.property.trim()) {
              sort.push({
                direction:
                  typeof sr.direction === 'string' &&
                  sr.direction.toLowerCase() === 'desc'
                    ? 'desc'
                    : 'asc',
                property: sr.property.trim(),
              });
            }
          }
        }
      }

      let limit: number | undefined;
      if (isDecimalValue(v.limit)) {
        const parsedLim = Number.parseInt(v.limit.value, 10);
        if (Number.isFinite(parsedLim) && parsedLim > 0) limit = parsedLim;
      } else if (
        typeof v.limit === 'number' &&
        Number.isFinite(v.limit) &&
        v.limit > 0
      ) {
        limit = Math.trunc(v.limit);
      }

      let viewSummaries: Record<string, string> | undefined;
      if (
        v.summaries &&
        typeof v.summaries === 'object' &&
        !Array.isArray(v.summaries)
      ) {
        viewSummaries = {};
        for (const [k, sVal] of Object.entries(
          v.summaries as Record<string, unknown>
        )) {
          if (!isBlockedPropertyKey(k) && typeof sVal === 'string') {
            viewSummaries[k] = sVal;
          }
        }
      }

      views.push({
        ...(v.filters !== undefined
          ? { filters: parseFilterNode(v.filters, diagnostics) }
          : {}),
        ...(groupBy ? { groupBy } : {}),
        ...(limit !== undefined ? { limit } : {}),
        name,
        ...(order ? { order } : {}),
        ...(sort.length > 0 ? { sort } : {}),
        ...(viewSummaries ? { summaries: viewSummaries } : {}),
        type: normalizedType,
      });
    }
  }

  if (views.length === 0) {
    views.push({ name: 'Table', type: 'table' });
  }

  return {
    diagnostics,
    ok: diagnostics.length === 0,
    spec: {
      ...(globalFilters !== undefined ? { filters: globalFilters } : {}),
      formulas,
      properties,
      summaries,
      views,
    },
  };
}

export function validateFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): Readonly<{ deps: readonly FormulaDependency[]; ok: boolean }> {
  if (!filter) return { deps: [], ok: true };
  const out: FormulaDependency[] = [];
  const seen = new Set<string>();
  let ok = true;
  const addAll = (deps: readonly FormulaDependency[]) => {
    for (const dep of deps) {
      const key = `${dep.kind}:${dep.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(dep);
      }
    }
  };
  const walk = (node: unknown, depth: number): void => {
    if (depth > MAX_YAML_DEPTH) {
      ok = false;
      return;
    }
    if (typeof node === 'string') {
      const parsed = parseFormula(node, limits);
      if (!parsed.ok) {
        ok = false;
        return;
      }
      addAll(extractFormulaDependencies(parsed.ast));
      return;
    }
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      ok = false;
      return;
    }
    const rec = node as Record<string, unknown>;
    if ('and' in rec && Array.isArray(rec.and)) {
      for (const c of rec.and) walk(c, depth + 1);
    } else if ('or' in rec && Array.isArray(rec.or)) {
      for (const c of rec.or) walk(c, depth + 1);
    } else if ('not' in rec && Array.isArray(rec.not)) {
      for (const c of rec.not) walk(c, depth + 1);
    } else {
      ok = false;
    }
  };
  walk(filter, 0);
  return { deps: out, ok };
}

export function extractFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): readonly FormulaDependency[] {
  return validateFilterDependencies(filter, limits).deps;
}

function readRecordValue(
  record: WorkspaceRecord,
  formulas: Readonly<Record<string, FormulaScalar>>,
  key: string
): FormulaScalar {
  if (key.startsWith('formula.')) {
    const fName = key.slice('formula.'.length);
    return Object.hasOwn(formulas, fName) ? (formulas[fName] ?? null) : null;
  }
  if (key.startsWith('file.')) {
    return readFileMetaProperty(record.file, key.slice('file.'.length));
  }
  const propKey = key.startsWith('note.') ? key.slice('note.'.length) : key;
  if (isBlockedPropertyKey(propKey)) return null;
  if (!Object.hasOwn(record.properties, propKey)) return null;
  return normalizeCanonicalScalar(record.properties[propKey]);
}

export function evaluateBasesQuery(
  spec: BasesQuerySpec,
  records: readonly WorkspaceRecord[],
  options?: BasesEvalOptions
): BasesQueryResult {
  const specFormulas = spec.formulas ?? {};
  const specProperties = spec.properties ?? {};
  const specSummaries = spec.summaries ?? {};
  const view = (options?.viewName
    ? spec.views.find((v) => v.name === options.viewName)
    : undefined) ??
    spec.views[0] ?? { name: 'Table', type: 'table' as const };

  const diagnostics: string[] = [];
  const currentRecord = options?.currentRecord ?? null;

  const evalRecordFormulas = (
    record: WorkspaceRecord
  ): Record<string, FormulaScalar> => {
    const precomputed = options?.precomputedFormulas?.get(record);
    const results: Record<string, FormulaScalar> = precomputed
      ? { ...precomputed }
      : {};
    const visiting = new Set<string>();

    const resolveThis = (path: readonly string[]): FormulaScalar => {
      if (!currentRecord) return null;
      if (path[0] === 'file' && path[1]) {
        return readFileMetaProperty(currentRecord.file, path[1]);
      }
      if (path[0] === 'properties' && path[1]) {
        return Object.hasOwn(currentRecord.properties, path[1])
          ? normalizeCanonicalScalar(currentRecord.properties[path[1]])
          : null;
      }
      if (path[0] && Object.hasOwn(currentRecord.properties, path[0])) {
        return normalizeCanonicalScalar(currentRecord.properties[path[0]]);
      }
      return null;
    };

    const resolveFormulaByName = (name: string): FormulaScalar => {
      if (Object.hasOwn(results, name)) return results[name] ?? null;
      if (!Object.hasOwn(specFormulas, name)) return { error: '#NAME?' };
      if (visiting.has(name)) return { error: '#CYCLE!' };
      visiting.add(name);
      const expr = specFormulas[name] ?? '';
      const res = evaluateFormula(
        expr,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, results, fieldName),
          resolveFormula: resolveFormulaByName,
          resolveThis,
        },
        options?.limits
      );
      visiting.delete(name);
      results[name] = res.value;
      return res.value;
    };

    for (const fName of Object.keys(specFormulas)) {
      resolveFormulaByName(fName);
    }
    return results;
  };

  const matchesFilter = (
    filter: BasesFilterNode | undefined,
    record: WorkspaceRecord,
    formulas: Readonly<Record<string, FormulaScalar>>
  ): boolean => {
    if (!filter) return true;
    if (typeof filter === 'string') {
      const res = evaluateFormula(
        filter,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, formulas, fieldName),
          resolveFormula: (fName) =>
            Object.hasOwn(formulas, fName)
              ? (formulas[fName] ?? null)
              : { error: '#NAME?' },
          resolveThis: (path) => {
            if (!currentRecord) return null;
            if (path[0] === 'file' && path[1]) {
              return readFileMetaProperty(currentRecord.file, path[1]);
            }
            const propKey =
              path[0] === 'properties' && path[1] ? path[1] : (path[0] ?? '');
            if (propKey && Object.hasOwn(currentRecord.properties, propKey)) {
              return normalizeCanonicalScalar(
                currentRecord.properties[propKey]
              );
            }
            return null;
          },
        },
        options?.limits
      );
      return toBoolean(res.value);
    }
    if ('and' in filter) {
      return filter.and.every((child) =>
        matchesFilter(child, record, formulas)
      );
    }
    if ('or' in filter) {
      return filter.or.some((child) => matchesFilter(child, record, formulas));
    }
    return !filter.not.some((child) => matchesFilter(child, record, formulas));
  };

  // Determine ordered columns.
  const columns: string[] = [];
  const seenCols = new Set<string>();
  const addCol = (col: string) => {
    if (!seenCols.has(col)) {
      seenCols.add(col);
      columns.push(col);
    }
  };
  if (view.order && view.order.length > 0) {
    for (const col of view.order) addCol(col);
  } else if (!options?.explicitEmptyOrder) {
    addCol('file.name');
    for (const record of records) {
      for (const key of Object.keys(record.properties)) addCol(key);
    }
    for (const fName of Object.keys(specFormulas)) {
      addCol(`formula.${fName}`);
    }
  }

  const columnLabels = Object.create(null) as Record<string, string>;
  for (const col of columns) {
    if (isBlockedPropertyKey(col)) continue;
    const customLabel = Object.hasOwn(specProperties, col)
      ? specProperties[col]?.displayName
      : undefined;
    if (customLabel) {
      columnLabels[col] = customLabel;
    } else if (col === 'file.name') {
      columnLabels[col] = 'Name';
    } else if (col.startsWith('formula.')) {
      columnLabels[col] = col.slice('formula.'.length);
    } else if (col.startsWith('file.')) {
      columnLabels[col] = col.slice('file.'.length);
    } else {
      columnLabels[col] = col;
    }
  }

  const searchLower = options?.search?.trim().toLowerCase() ?? '';
  const matched: BasesEvaluatedRow[] = [];

  for (const record of records) {
    const formulas = evalRecordFormulas(record);
    if (!matchesFilter(spec.filters, record, formulas)) continue;
    if (!matchesFilter(view.filters, record, formulas)) continue;

    const values: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      values[col] = readRecordValue(record, formulas, col);
    }
    // Include sort/groupBy/summary properties in lookup map before projecting display columns.
    const extraKeys = new Set<string>();
    for (const s of view.sort ?? []) extraKeys.add(s.property);
    if (view.groupBy) extraKeys.add(view.groupBy.property);
    for (const col of Object.keys(view.summaries ?? {})) extraKeys.add(col);
    for (const key of extraKeys) {
      if (!Object.hasOwn(values, key)) {
        values[key] = readRecordValue(record, formulas, key);
      }
    }

    if (searchLower) {
      const fieldsToSearch = options?.searchFields ?? columns;
      const hit = fieldsToSearch.some((field) => {
        const val = Object.hasOwn(values, field)
          ? (values[field] ?? null)
          : readRecordValue(record, formulas, field);
        return formatFormulaScalar(val).toLowerCase().includes(searchLower);
      });
      if (!hit) continue;
    }

    matched.push({
      file: record.file,
      formulas,
      id: record.id,
      values,
    });
  }

  const totalMatched = matched.length;

  const sortRules = view.sort;
  if (sortRules && sortRules.length > 0) {
    matched.sort((a, b) => {
      for (const rule of sortRules) {
        const av = a.values[rule.property] ?? null;
        const bv = b.values[rule.property] ?? null;
        const cmp = compareScalars(av, bv) ?? 0;
        if (cmp !== 0) return rule.direction === 'desc' ? -cmp : cmp;
      }
      return a.id.localeCompare(b.id);
    });
  }

  const limited =
    view.limit !== undefined ? matched.slice(0, view.limit) : matched;

  // Strip temporary sort/groupBy keys that are not in visible `columns`.
  const finalRows: BasesEvaluatedRow[] = limited.map((row) => {
    const projected: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      projected[col] = row.values[col] ?? null;
    }
    return {
      file: row.file,
      formulas: row.formulas,
      id: row.id,
      values: projected,
    };
  });

  // Build board groups if groupBy is set or view.type === 'board'.
  const groups: BasesBoardGroup[] = [];
  if (view.groupBy || view.type === 'board') {
    const groupProp =
      view.groupBy?.property ??
      columns.find((c) => c === 'status' || c === 'stage') ??
      columns[1] ??
      'file.folder';
    const groupMap = new Map<string, BasesEvaluatedRow[]>();
    for (let i = 0; i < limited.length; i += 1) {
      const rawVal = limited[i].values[groupProp] ?? null;
      const label = formatFormulaScalar(rawVal) || 'Uncategorized';
      const bucket = groupMap.get(label) ?? [];
      bucket.push(finalRows[i]);
      groupMap.set(label, bucket);
    }
    const keys = [...groupMap.keys()].sort((a, b) =>
      view.groupBy?.direction === 'desc'
        ? b.localeCompare(a)
        : a.localeCompare(b)
    );
    for (const key of keys) {
      groups.push({ key, label: key, rows: groupMap.get(key) ?? [] });
    }
  }

  // Evaluate column summaries against pre-projection limited rows so non-ordered columns work.
  const summaries: Record<string, FormulaScalar> = {};
  if (view.summaries) {
    for (const [col, summaryRef] of Object.entries(view.summaries)) {
      const colValues = limited.map((r) => r.values[col] ?? null);
      const upper = summaryRef.trim().toUpperCase();
      let summaryExpr = summaryRef;
      if (
        upper === 'SUM' ||
        upper === 'AVG' ||
        upper === 'AVERAGE' ||
        upper === 'MEAN' ||
        upper === 'MIN' ||
        upper === 'MAX' ||
        upper === 'COUNT'
      ) {
        const fn = upper === 'AVERAGE' ? 'AVG' : upper;
        summaryExpr = `${fn}(values)`;
      } else if (Object.hasOwn(specSummaries, summaryRef)) {
        summaryExpr = specSummaries[summaryRef] ?? summaryRef;
      }
      const res = evaluateFormula(
        summaryExpr,
        { resolveField: (name) => (name === 'values' ? colValues : null) },
        options?.limits
      );
      summaries[col] = res.value;
    }
  }

  return {
    columnLabels,
    columns,
    diagnostics,
    groups,
    rows: finalRows,
    summaries,
    totalMatched,
    view,
  };
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidBasesFilter(value: unknown, depth = 0): boolean {
  if (depth > MAX_YAML_DEPTH) return false;
  if (typeof value === 'string') return true;
  if (!isPlainObj(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const key = keys[0];
  if (key !== 'and' && key !== 'or' && key !== 'not') return false;
  const arr = value[key];
  return (
    Array.isArray(arr) &&
    arr.every((item) => isValidBasesFilter(item, depth + 1))
  );
}

function hasBlockedPathKey(raw: string): boolean {
  if (!raw || isBlockedPropertyKey(raw)) return true;
  return raw.split('.').some((seg) => !seg || isBlockedPropertyKey(seg));
}

export function isValidBasesQuerySpec(value: unknown): value is BasesQuerySpec {
  if (!isPlainObj(value)) return false;
  if (!Array.isArray(value.views) || value.views.length === 0) return false;
  if (value.filters !== undefined && !isValidBasesFilter(value.filters)) {
    return false;
  }
  if (value.formulas !== undefined) {
    if (!isPlainObj(value.formulas)) return false;
    for (const [k, v] of Object.entries(value.formulas)) {
      if (isBlockedPropertyKey(k) || typeof v !== 'string') return false;
    }
  }
  if (value.summaries !== undefined) {
    if (!isPlainObj(value.summaries)) return false;
    for (const [k, v] of Object.entries(value.summaries)) {
      if (hasBlockedPathKey(k) || typeof v !== 'string') return false;
    }
  }
  if (value.properties !== undefined) {
    if (!isPlainObj(value.properties)) return false;
    for (const [k, meta] of Object.entries(value.properties)) {
      if (hasBlockedPathKey(k) || !isPlainObj(meta)) return false;
      if (
        meta.displayName !== undefined &&
        typeof meta.displayName !== 'string'
      ) {
        return false;
      }
      if (meta.format !== undefined && typeof meta.format !== 'string') {
        return false;
      }
    }
  }
  for (const view of value.views) {
    if (!isPlainObj(view)) return false;
    if (typeof view.name !== 'string' || !view.name) return false;
    if (
      view.type !== 'table' &&
      view.type !== 'board' &&
      view.type !== 'cards' &&
      view.type !== 'list'
    ) {
      return false;
    }
    if (view.filters !== undefined && !isValidBasesFilter(view.filters)) {
      return false;
    }
    if (
      view.order !== undefined &&
      (!Array.isArray(view.order) ||
        !view.order.every(
          (c) => typeof c === 'string' && !hasBlockedPathKey(c)
        ))
    ) {
      return false;
    }
    if (
      view.limit !== undefined &&
      (typeof view.limit !== 'number' ||
        !Number.isFinite(view.limit) ||
        view.limit < 0)
    ) {
      return false;
    }
    if (view.sort !== undefined) {
      if (!Array.isArray(view.sort)) return false;
      for (const s of view.sort) {
        if (
          !isPlainObj(s) ||
          typeof s.property !== 'string' ||
          hasBlockedPathKey(s.property) ||
          (s.direction !== 'asc' && s.direction !== 'desc')
        ) {
          return false;
        }
      }
    }
    if (
      view.groupBy !== undefined &&
      (!isPlainObj(view.groupBy) ||
        typeof view.groupBy.property !== 'string' ||
        hasBlockedPathKey(view.groupBy.property) ||
        (view.groupBy.direction !== 'asc' && view.groupBy.direction !== 'desc'))
    ) {
      return false;
    }
    if (view.summaries !== undefined) {
      if (!isPlainObj(view.summaries)) return false;
      for (const [k, v] of Object.entries(view.summaries)) {
        if (hasBlockedPathKey(k) || typeof v !== 'string') return false;
      }
    }
  }
  return true;
}

export function isValidLedgerTableNode(
  value: unknown
): value is LedgerTableNodeLike {
  if (!isPlainObj(value) || !Array.isArray(value.children)) return false;
  if (value.children.length > MAX_LEDGER_ROWS) return false;
  for (const row of value.children) {
    if (!isPlainObj(row) || !Array.isArray(row.children)) return false;
  }
  return true;
}
