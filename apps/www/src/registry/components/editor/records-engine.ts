// Zero-dependency exact-decimal formula engine, ledger evaluator, OWASP CSV sanitizer,
// and Obsidian-Bases-compatible YAML/TOML frontmatter query engine.
// Must remain standalone ES2023+DOM compatible with zero external imports so MIT,
// Pro (@plate-pro/database-block), and Business (@plate-business/security-kernel)
// keep byte-identical formula and dependency semantics.

export type FormulaErrorCode =
  | '#BUDGET!'
  | '#CYCLE!'
  | '#DIV/0!'
  | '#N/A'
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
  kind: 'cell' | 'field' | 'formula' | 'implied' | 'range' | 'sheet' | 'this';
  name: string;
  refKind?: 'cell' | 'column' | 'range' | 'ref';
  sheet?: string;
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
  | Readonly<{ kind: 'omitted' }>
  | Readonly<{ kind: 'range'; from: string; to: string }>
  | Readonly<{
      kind: 'sheetRef';
      ref: string;
      refKind: 'range' | 'ref';
      sheet: string;
      to?: string;
    }>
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

type FormulaMatrixValue = Readonly<{
  colCount: number;
  kind: 'matrix';
  rowCount: number;
  rows: ReadonlyArray<readonly FormulaScalar[]>;
}>;

export type FormulaEvalContext = Readonly<{
  currentFile?: WorkspaceFileMeta | null;
  file?: WorkspaceFileMeta | null;
  maxEvalDepth?: number;
  resolveCell?: (ref: string) => FormulaScalar;
  resolveField?: (
    name: string,
    options?: Readonly<{
      inAggregate?: boolean;
      mode?: 'aggregate' | 'matrix' | 'scalar' | 'vector';
    }>
  ) => FormulaMatrixValue | FormulaScalar;
  resolveFormula?: (name: string) => FormulaScalar;
  resolveMember?: (path: readonly string[]) => FormulaScalar | undefined;
  resolveRange?: (from: string, to: string) => readonly FormulaScalar[];
  resolveRangeMatrix?: (
    from: string,
    to: string
  ) => FormulaErrorValue | FormulaMatrixValue;
  resolveSheetRef?: (
    sheet: string,
    ref: string,
    options?: Readonly<{
      inAggregate?: boolean;
      mode?: 'aggregate' | 'matrix' | 'scalar' | 'vector';
      to?: string;
    }>
  ) => FormulaMatrixValue | FormulaScalar;
  resolveThis?: (path: readonly string[]) => FormulaScalar;
  strictNullComparison?: boolean;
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
  id?: string;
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
  excludedRowIndices?: ReadonlySet<number>;
  footerRowIndices?: ReadonlySet<number>;
  formulaCount: number;
  hasHeaderRow: boolean;
  rowCount: number;
  rowIds?: readonly string[];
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

export type BasesViewType =
  | 'board'
  | 'calendar'
  | 'cards'
  | 'chart'
  | 'gallery'
  | 'list'
  | 'pivot'
  | 'table'
  | 'timeline';

export type TimelineDependencyType = 'FF' | 'FS' | 'SF' | 'SS';

export type TimelineZoomScale = 'day' | 'month' | 'quarter' | 'week';

export type BasesTimelineConfig = Readonly<{
  cascadeMode?: 'auto' | 'highlight';
  colorField?: string;
  dependencyField?: string;
  endField?: string;
  milestoneField?: string;
  startField?: string;
  today?: string;
  zoom?: TimelineZoomScale;
}>;

export type BasesCalendarConfig = Readonly<{
  anchorDate?: string;
  dateField?: string;
  endDateField?: string;
  maxChipsPerDay?: number;
  mode?: 'month' | 'week';
  month?: string;
  weekStart?: 'monday' | 'sunday';
}>;

export type BasesGalleryConfig = Readonly<{
  aspectRatio?: '1:1' | '16:9' | '4:3';
  coverField?: string;
  fit?: 'contain' | 'cover';
}>;

export type BasesPivotConfig = Readonly<{
  agg: LedgerSummaryKind;
  colFields?: readonly string[];
  maxCells?: number;
  rowFields: readonly string[];
  showColTotals?: boolean;
  showGrandTotal?: boolean;
  showRowTotals?: boolean;
  valueField?: string;
}>;

export type BasesChartType = 'bar' | 'donut' | 'line';

export type BasesChartConfig = Readonly<{
  agg: LedgerSummaryKind;
  chartType: BasesChartType;
  cumulative?: boolean;
  horizontal?: boolean;
  maxBuckets?: number;
  xField: string;
  yField?: string;
}>;

export type BasesPropertyMeta = Readonly<{
  displayName?: string;
  format?: string;
}>;

export type BasesViewSpec = Readonly<{
  calendar?: BasesCalendarConfig;
  chart?: BasesChartConfig;
  filters?: BasesFilterNode;
  gallery?: BasesGalleryConfig;
  groupBy?: BasesGroupBy;
  limit?: number;
  name: string;
  order?: readonly string[];
  pivot?: BasesPivotConfig;
  sort?: readonly BasesSortRule[];
  summaries?: Readonly<Record<string, string>>;
  timeline?: BasesTimelineConfig;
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
  projectionRows?: readonly BasesEvaluatedRow[];
  rows: readonly BasesEvaluatedRow[];
  summaries: Readonly<Record<string, FormulaScalar>>;
  totalMatched: number;
  view: BasesViewSpec;
}>;

const DECIMAL_SCALE = 12;
const SCALE_FACTOR = BigInt(1_000_000_000_000);
// 26 integer digits + 12 fractional digits = DECIMAL(38, 12), blocking BigInt bit-blowup DoS.
const MAX_ABS_SCALED = BigInt(`1${'0'.repeat(38)}`);

const DEFAULT_MAX_EXPRESSION_LENGTH = 2048;
const DEFAULT_MAX_AST_DEPTH = 32;
const DEFAULT_MAX_STEPS = 10_000;
const DEFAULT_MAX_CONCAT_LENGTH = 16_384;
const DEFAULT_MAX_EVAL_DEPTH = 64;
const MAX_YAML_BYTES = 65_536;
const MAX_YAML_DEPTH = 16;
const MAX_PMT_PERIODS = 1200;
const PMT_GUARD_SCALE = 48;
const PMT_ONE_GUARD = BigInt(`1${'0'.repeat(PMT_GUARD_SCALE)}`);
const PMT_SCALE_DIFF = BigInt(
  `1${'0'.repeat(PMT_GUARD_SCALE - DECIMAL_SCALE)}`
);
const MAX_ARRAY_RESULT_LENGTH = 2000;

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

function isFormulaMatrix(value: unknown): value is FormulaMatrixValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'matrix' &&
    Array.isArray((value as { rows?: unknown }).rows)
  );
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
  let result = BigInt(1);
  for (let i = 0; i < exp; i += 1) {
    result *= BigInt(10);
  }
  return result;
}

function divRoundHalfAwayFromZero(numerator: bigint, divisor: bigint): bigint {
  if (divisor === BigInt(0)) {
    throw new Error('Division by zero');
  }
  const negative = numerator < BigInt(0) !== divisor < BigInt(0);
  const absNum = numerator < BigInt(0) ? -numerator : numerator;
  const absDiv = divisor < BigInt(0) ? -divisor : divisor;
  const quotient = absNum / absDiv;
  const remainder = absNum % absDiv;
  const rounded =
    remainder * BigInt(2) >= absDiv ? quotient + BigInt(1) : quotient;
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
      scaled += BigInt(1);
    }
  }
  const signed = negative && scaled !== BigInt(0) ? -scaled : scaled;
  return assertScaledMagnitude(signed);
}

export function formatScaledDecimal(
  scaled: bigint,
  fixedDigits?: number
): string {
  const negative = scaled < BigInt(0);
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
      return `${negative && target !== BigInt(0) ? '-' : ''}${intPart.toString()}`;
    }
    const fracStr = (target % SCALE_FACTOR)
      .toString()
      .padStart(DECIMAL_SCALE, '0')
      .slice(0, clamped);
    return `${negative && target !== BigInt(0) ? '-' : ''}${intPart.toString()}.${fracStr}`;
  }

  const intPart = target / SCALE_FACTOR;
  const fracPart = target % SCALE_FACTOR;
  if (fracPart === BigInt(0)) {
    return `${negative && target !== BigInt(0) ? '-' : ''}${intPart.toString()}`;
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
  if (b === BigInt(0)) return null;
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
    return value ? SCALE_FACTOR : BigInt(0);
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
  quote?: "'" | '"';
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
          if (quote === "'" && i + 1 < len && source[i + 1] === "'") {
            str += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        str += cur;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'string', quote, value: str });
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
      if (peek().kind === ',') {
        args.push({ kind: 'omitted' });
        advance();
        if (peek().kind === ')') {
          args.push({ kind: 'omitted' });
          advance();
          return args;
        }
        continue;
      }
      args.push(parseOr(depth + 1));
      if (peek().kind === ',') {
        advance();
        if (peek().kind === ')') {
          args.push({ kind: 'omitted' });
          advance();
          return args;
        }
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

  const parseSheetTarget = (sheetName: string): FormulaAstNode => {
    const trimmedSheet = sheetName.trim();
    if (!trimmedSheet || isBlockedPropertyKey(trimmedSheet)) {
      throw new Error(`Invalid sheet name: ${sheetName}`);
    }
    // consume '!'
    advance();
    const targetTok = peek();
    if (targetTok.kind !== 'ident') {
      throw new Error('Expected cell, range, or column reference after "!"');
    }
    advance();
    if (isBlockedPropertyKey(targetTok.value)) {
      throw new Error(`Blocked sheet reference: ${targetTok.value}`);
    }
    const normalizedStart = normalizeCellRef(targetTok.value);
    if (normalizedStart && peek().kind === ':') {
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
      return {
        kind: 'sheetRef',
        ref: normalizedStart,
        refKind: 'range',
        sheet: trimmedSheet,
        to: normalizedEnd,
      };
    }
    return {
      kind: 'sheetRef',
      ref: targetTok.value,
      refKind: 'ref',
      sheet: trimmedSheet,
    };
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
      if (tok.quote === "'" && peek().kind === '!') {
        return parseSheetTarget(tok.value);
      }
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
      if (isBlockedPropertyKey(tok.value)) {
        throw new Error(`Blocked identifier: ${tok.value}`);
      }
      if (peek().kind === '!') {
        return parseSheetTarget(tok.value);
      }
      const lower = tok.value.toLowerCase();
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
  const add = (
    kind: FormulaDependency['kind'],
    name: string,
    extra?: Readonly<{
      refKind?: FormulaDependency['refKind'];
      sheet?: string;
    }>
  ) => {
    const key = `${kind}:${extra?.sheet ?? ''}:${extra?.refKind ?? ''}:${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      deps.push({
        kind,
        name,
        ...(extra?.refKind ? { refKind: extra.refKind } : {}),
        ...(extra?.sheet ? { sheet: extra.sheet } : {}),
      });
    }
  };

  const walk = (node: FormulaAstNode): void => {
    switch (node.kind) {
      case 'boolean':
      case 'decimal':
      case 'null':
      case 'omitted':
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
      case 'sheetRef': {
        const refName =
          node.refKind === 'range' && node.to
            ? `${node.ref}:${node.to}`
            : node.ref;
        add('sheet', refName, {
          refKind: node.refKind,
          sheet: node.sheet,
        });
        return;
      }
      case 'identifier': {
        if (node.name !== 'values') {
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
    return s !== null && s !== BigInt(0);
  }
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return false;
}

function flattenValues(
  values: ReadonlyArray<FormulaMatrixValue | FormulaScalar>,
  charge?: () => void
): FormulaScalar[] {
  const out: FormulaScalar[] = [];
  const pushItem = (val: FormulaMatrixValue | FormulaScalar): void => {
    charge?.();
    if (isFormulaMatrix(val)) {
      for (const row of val.rows) {
        for (const cell of row) {
          pushItem(cell);
        }
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        pushItem(item);
      }
      return;
    }
    out.push(val);
  };
  for (const val of values) {
    pushItem(val);
  }
  return out;
}

function compareLookupScalars(
  left: FormulaScalar,
  right: FormulaScalar
): number | null {
  if (left === null && right === null) return 0;
  if (left === null || right === null) return null;
  if (isDecimalValue(left) && isDecimalValue(right)) {
    const ls = parseDecimalToScaled(left.value);
    const rs = parseDecimalToScaled(right.value);
    if (ls === null || rs === null) return null;
    if (ls < rs) return -1;
    if (ls > rs) return 1;
    return 0;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    const ll = left.toLowerCase();
    const rl = right.toLowerCase();
    if (ll < rl) return -1;
    if (ll > rl) return 1;
    return 0;
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return left === right ? 0 : left ? 1 : -1;
  }
  return null;
}

function matchExcelWildcard(pattern: string, text: string): boolean {
  const tokens: Array<
    | Readonly<{ ch: string; kind: 'char' }>
    | Readonly<{ kind: 'qmark' | 'star' }>
  > = [];
  const lowerPattern = pattern.toLowerCase();
  for (let i = 0; i < lowerPattern.length; i += 1) {
    const ch = lowerPattern[i];
    if (ch === '~' && i + 1 < lowerPattern.length) {
      tokens.push({ ch: lowerPattern[i + 1], kind: 'char' });
      i += 1;
      continue;
    }
    if (ch === '*') {
      if (tokens.at(-1)?.kind !== 'star') {
        tokens.push({ kind: 'star' });
      }
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark' });
      continue;
    }
    tokens.push({ ch, kind: 'char' });
  }
  const lowerText = text.toLowerCase();
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = -1;
  while (ti < lowerText.length) {
    const tok = tokens[pi];
    if (
      tok &&
      (tok.kind === 'qmark' ||
        (tok.kind === 'char' && tok.ch === lowerText[ti]))
    ) {
      pi += 1;
      ti += 1;
    } else if (tok && tok.kind === 'star') {
      starPi = pi;
      starTi = ti;
      pi += 1;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi += 1;
      ti = starTi;
    } else {
      return false;
    }
  }
  while (pi < tokens.length && tokens[pi].kind === 'star') {
    pi += 1;
  }
  return pi === tokens.length;
}

function hasUnescapedWildcard(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '~' && i + 1 < pattern.length) {
      i += 1;
      continue;
    }
    if (pattern[i] === '*' || pattern[i] === '?') return true;
  }
  return false;
}

type CriteriaSpec = Readonly<{
  decimalValue: bigint | null;
  op: '!=' | '<' | '<=' | '<>' | '=' | '>' | '>=';
  rawRhs: string;
  scalarCriteria?: FormulaScalar;
  wildcard: boolean;
}>;

function parseCriteriaSpec(criteria: FormulaScalar): CriteriaSpec {
  if (typeof criteria !== 'string') {
    return {
      decimalValue: isDecimalValue(criteria)
        ? parseDecimalToScaled(criteria.value)
        : null,
      op: '=',
      rawRhs: formatFormulaScalar(criteria),
      scalarCriteria: criteria,
      wildcard: false,
    };
  }
  const ops = ['>=', '<=', '<>', '!=', '>', '<', '='] as const;
  let op: CriteriaSpec['op'] = '=';
  let rhs = criteria;
  for (const candidate of ops) {
    if (criteria.startsWith(candidate)) {
      op = candidate;
      rhs = criteria.slice(candidate.length);
      break;
    }
  }
  const trimmedRhs = rhs.trim();
  const decimalValue =
    trimmedRhs.length > 0 && !/^0\d+$/.test(trimmedRhs)
      ? parseDecimalToScaled(trimmedRhs)
      : null;
  return {
    decimalValue,
    op,
    rawRhs: rhs,
    wildcard:
      (op === '=' || op === '<>' || op === '!=') &&
      (hasUnescapedWildcard(rhs) || rhs.includes('~')),
  };
}

function matchesCriteria(
  candidate: FormulaScalar,
  spec: CriteriaSpec
): boolean {
  if (isFormulaError(candidate)) return false;
  if (spec.scalarCriteria !== undefined) {
    return compareLookupScalars(candidate, spec.scalarCriteria) === 0;
  }
  if (spec.op === '=' || spec.op === '<>' || spec.op === '!=') {
    let eq = false;
    if (spec.rawRhs === '') {
      eq = candidate === null || candidate === '';
    } else if (spec.wildcard) {
      eq =
        typeof candidate === 'string' &&
        matchExcelWildcard(spec.rawRhs, candidate);
    } else if (spec.decimalValue !== null && isDecimalValue(candidate)) {
      const cs = parseDecimalToScaled(candidate.value);
      eq = cs !== null && cs === spec.decimalValue;
    } else if (typeof candidate === 'string') {
      eq = candidate.toLowerCase() === spec.rawRhs.toLowerCase();
    } else if (typeof candidate === 'boolean') {
      const lower = spec.rawRhs.trim().toLowerCase();
      eq = (candidate && lower === 'true') || (!candidate && lower === 'false');
    }
    return spec.op === '=' ? eq : !eq;
  }
  if (spec.decimalValue !== null && isDecimalValue(candidate)) {
    const cs = parseDecimalToScaled(candidate.value);
    if (cs === null) return false;
    if (spec.op === '>') return cs > spec.decimalValue;
    if (spec.op === '>=') return cs >= spec.decimalValue;
    if (spec.op === '<') return cs < spec.decimalValue;
    return cs <= spec.decimalValue;
  }
  if (typeof candidate === 'string' && spec.decimalValue === null) {
    const aLower = candidate.toLowerCase();
    const bLower = spec.rawRhs.toLowerCase();
    const cmp = aLower < bLower ? -1 : aLower > bLower ? 1 : 0;
    if (spec.op === '>') return cmp > 0;
    if (spec.op === '>=') return cmp >= 0;
    if (spec.op === '<') return cmp < 0;
    return cmp <= 0;
  }
  return false;
}

function scalarTypeTagKey(value: FormulaScalar): string {
  if (value === null) return 'n:null';
  if (isDecimalValue(value)) return `d:${value.value}`;
  if (isFormulaError(value)) return `e:${value.error}`;
  if (typeof value === 'boolean') return `b:${value ? '1' : '0'}`;
  if (typeof value === 'string') return `s:${value}`;
  return `a:${value.map(scalarTypeTagKey).join('\u0000')}`;
}

function computePmtScaled(
  rateScaled: bigint,
  nperScaled: bigint,
  pvScaled: bigint,
  fvScaled: bigint,
  typeScaled: bigint,
  tick: () => void
): FormulaScalar {
  if (nperScaled % SCALE_FACTOR !== BigInt(0)) {
    return { error: '#VALUE!' };
  }
  const nperInt = nperScaled / SCALE_FACTOR;
  if (nperInt === BigInt(0)) {
    return { error: '#DIV/0!' };
  }
  const absNper = nperInt < BigInt(0) ? -nperInt : nperInt;
  if (absNper > BigInt(MAX_PMT_PERIODS)) {
    return { error: '#BUDGET!' };
  }
  if (rateScaled <= -SCALE_FACTOR) {
    return { error: '#VALUE!' };
  }
  if (typeScaled !== BigInt(0) && typeScaled !== SCALE_FACTOR) {
    return { error: '#VALUE!' };
  }
  const typeBit = typeScaled === SCALE_FACTOR ? BigInt(1) : BigInt(0);

  if (rateScaled === BigInt(0)) {
    const res = assertScaledMagnitude(
      divRoundHalfAwayFromZero(-(pvScaled + fvScaled), nperInt)
    );
    return { kind: 'decimal', value: formatScaledDecimal(res) };
  }

  // Compute (1 + rate)^|nper| at 10^48 guard scale so large periods (nper=1200)
  // never overflow DECIMAL(38,12) and tiny rates preserve full 12-digit precision.
  const base = PMT_ONE_GUARD + rateScaled * PMT_SCALE_DIFF;
  let factor = PMT_ONE_GUARD;
  let cur = base;
  let exp = absNper;
  while (exp > BigInt(0)) {
    tick();
    if ((exp & BigInt(1)) === BigInt(1)) {
      factor = divRoundHalfAwayFromZero(factor * cur, PMT_ONE_GUARD);
    }
    exp >>= BigInt(1);
    if (exp > BigInt(0)) {
      cur = divRoundHalfAwayFromZero(cur * cur, PMT_ONE_GUARD);
    }
  }

  const rateAdj = SCALE_FACTOR + rateScaled * typeBit;
  let num: bigint;
  let den: bigint;
  if (nperInt > BigInt(0)) {
    num = -(pvScaled * factor + fvScaled * PMT_ONE_GUARD) * rateScaled;
    den = (factor - PMT_ONE_GUARD) * rateAdj;
  } else {
    num = -(pvScaled * PMT_ONE_GUARD + fvScaled * factor) * rateScaled;
    den = (PMT_ONE_GUARD - factor) * rateAdj;
  }
  if (den === BigInt(0)) {
    return { error: '#DIV/0!' };
  }
  const pmtScaled = assertScaledMagnitude(divRoundHalfAwayFromZero(num, den));
  return { kind: 'decimal', value: formatScaledDecimal(pmtScaled) };
}

function extract1DVector(
  val: FormulaMatrixValue | FormulaScalar
): readonly FormulaScalar[] | null {
  if (isFormulaMatrix(val)) {
    if (val.rowCount === 1) return val.rows[0] ?? [];
    if (val.colCount === 1) return val.rows.map((r) => r[0] ?? null);
    return null;
  }
  if (Array.isArray(val)) return val;
  if (isFormulaError(val)) return null;
  return [val];
}

function extractPositionalList(
  val: FormulaMatrixValue | FormulaScalar
): readonly FormulaScalar[] | null {
  if (isFormulaMatrix(val)) {
    const out: FormulaScalar[] = [];
    for (const row of val.rows) {
      for (const cell of row) out.push(cell);
    }
    return out;
  }
  if (Array.isArray(val)) return val;
  if (isFormulaError(val)) return null;
  return [val];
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
  const maxEvalDepth = context.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH;
  let steps = 0;

  const tick = () => {
    steps += 1;
    if (steps > maxSteps) {
      throw new BudgetError(`Formula step budget (${maxSteps}) exceeded`);
    }
  };

  const toScalar = (val: FormulaMatrixValue | FormulaScalar): FormulaScalar =>
    isFormulaMatrix(val) ? { error: '#VALUE!' } : val;

  const evaluateRaw = (
    node: FormulaAstNode,
    mode: 'aggregate' | 'matrix' | 'scalar' | 'vector' = 'scalar',
    depth = 0
  ): FormulaMatrixValue | FormulaScalar => {
    tick();
    if (depth > maxEvalDepth) {
      throw new BudgetError(
        `Formula evaluation depth (${maxEvalDepth}) exceeded`
      );
    }
    const inAggregate = mode !== 'scalar';
    switch (node.kind) {
      case 'null':
      case 'omitted': {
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
          return context.resolveField(node.ref, { inAggregate, mode });
        }
        return { error: '#REF!' };
      }
      case 'range': {
        if (
          (mode === 'matrix' || mode === 'vector') &&
          context.resolveRangeMatrix
        ) {
          return context.resolveRangeMatrix(node.from, node.to);
        }
        if (!context.resolveRange) return { error: '#REF!' };
        return context.resolveRange(node.from, node.to);
      }
      case 'sheetRef': {
        if (!context.resolveSheetRef) return { error: '#REF!' };
        return context.resolveSheetRef(node.sheet, node.ref, {
          inAggregate,
          mode,
          ...(node.to ? { to: node.to } : {}),
        });
      }
      case 'identifier': {
        if (context.resolveField) {
          return context.resolveField(node.name, { inAggregate, mode });
        }
        return { error: '#NAME?' };
      }
      case 'unary': {
        const val = toScalar(evaluateRaw(node.operand, 'scalar', depth + 1));
        if (isFormulaError(val)) return val;
        if (node.op === '!') return !toBoolean(val);
        const scaled = scalarToScaled(val);
        if (scaled === null) return { error: '#VALUE!' };
        const res = node.op === '-' ? -scaled : scaled;
        return { kind: 'decimal', value: formatScaledDecimal(res) };
      }
      case 'binary': {
        if (node.op === '&&') {
          const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
          if (isFormulaError(left)) return left;
          if (!toBoolean(left)) return false;
          const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        if (node.op === '||') {
          const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
          if (isFormulaError(left)) return left;
          if (toBoolean(left)) return true;
          const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
          if (isFormulaError(right)) return right;
          return toBoolean(right);
        }
        const left = toScalar(evaluateRaw(node.left, 'scalar', depth + 1));
        if (isFormulaError(left)) return left;
        const right = toScalar(evaluateRaw(node.right, 'scalar', depth + 1));
        if (isFormulaError(right)) return right;

        if (node.op === '==' || node.op === '=') {
          if (
            context.strictNullComparison &&
            (left === null || right === null) &&
            node.left.kind !== 'null' &&
            node.right.kind !== 'null'
          ) {
            return { error: '#VALUE!' };
          }
          const cmp = compareScalars(left, right);
          return cmp === 0;
        }
        if (node.op === '!=') {
          if (
            context.strictNullComparison &&
            (left === null || right === null) &&
            node.left.kind !== 'null' &&
            node.right.kind !== 'null'
          ) {
            return { error: '#VALUE!' };
          }
          const cmp = compareScalars(left, right);
          return cmp !== 0;
        }
        if (
          node.op === '<' ||
          node.op === '<=' ||
          node.op === '>' ||
          node.op === '>='
        ) {
          if (
            context.strictNullComparison &&
            (left === null || right === null)
          ) {
            return { error: '#VALUE!' };
          }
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
          const [rawRoot] = rawChain;
          if (
            rawChain.length >= 2 &&
            context.resolveMember &&
            rawRoot !== 'formula' &&
            rawRoot !== 'note' &&
            rawRoot !== 'file' &&
            rawRoot !== 'this'
          ) {
            const direct = context.resolveMember(rawChain);
            if (direct !== undefined) {
              return toScalar(direct);
            }
            if (hasTrailingLength && rawChain.length >= 3) {
              const base = context.resolveMember(rawChain.slice(0, -1));
              if (base !== undefined) {
                const scalar = toScalar(base);
                if (isFormulaError(scalar)) return scalar;
                if (typeof scalar === 'string' || Array.isArray(scalar)) {
                  return { kind: 'decimal', value: String(scalar.length) };
                }
                return context.strictNullComparison
                  ? { error: '#VALUE!' }
                  : { kind: 'decimal', value: '0' };
              }
            }
            return { error: '#NAME?' };
          }
          const chain = hasTrailingLength ? rawChain.slice(0, -1) : rawChain;
          let resolved: FormulaMatrixValue | FormulaScalar | undefined;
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
            const scalar = toScalar(resolved);
            if (!hasTrailingLength) return scalar;
            if (isFormulaError(scalar)) return scalar;
            if (typeof scalar === 'string' || Array.isArray(scalar)) {
              return { kind: 'decimal', value: String(scalar.length) };
            }
            return { kind: 'decimal', value: '0' };
          }
        }
        const target = toScalar(evaluateRaw(node.object, 'scalar', depth + 1));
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
          const argVals = node.args.map((a) =>
            toScalar(evaluateRaw(a, 'scalar', depth + 1))
          );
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

        const target = toScalar(evaluateRaw(node.object, 'scalar', depth + 1));
        if (isFormulaError(target)) return target;
        const argVals = node.args.map((a) =>
          toScalar(evaluateRaw(a, 'scalar', depth + 1))
        );
        for (const a of argVals) if (isFormulaError(a)) return a;

        switch (node.method) {
          case 'toFixed': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0]
              ? scalarToScaled(argVals[0])
              : BigInt(0);
            const digits =
              digitsScaled === null ? 0 : Number(digitsScaled / SCALE_FACTOR);
            return formatScaledDecimal(scaled, digits);
          }
          case 'round': {
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled = argVals[0]
              ? scalarToScaled(argVals[0])
              : BigInt(0);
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
              value: formatScaledDecimal(scaled < BigInt(0) ? -scaled : scaled),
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
          const cond = toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1));
          if (isFormulaError(cond)) return cond;
          if (toBoolean(cond)) {
            return evaluateRaw(node.args[1], mode, depth + 1);
          }
          return node.args[2]
            ? evaluateRaw(node.args[2], mode, depth + 1)
            : null;
        }
        if (fn === 'IFERROR') {
          if (node.args.length !== 2) return { error: '#VALUE!' };
          const primary = toScalar(
            evaluateRaw(node.args[0], 'scalar', depth + 1)
          );
          if (isFormulaError(primary)) {
            return evaluateRaw(node.args[1], mode, depth + 1);
          }
          return primary;
        }
        if (fn === 'IFNA') {
          if (node.args.length !== 2) return { error: '#VALUE!' };
          const primary = toScalar(
            evaluateRaw(node.args[0], 'scalar', depth + 1)
          );
          if (isFormulaError(primary) && primary.error === '#N/A') {
            return evaluateRaw(node.args[1], mode, depth + 1);
          }
          return primary;
        }
        if (fn === 'AND') {
          for (const arg of node.args) {
            const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
            if (isFormulaError(v)) return v;
            if (!toBoolean(v)) return false;
          }
          return true;
        }
        if (fn === 'OR') {
          for (const arg of node.args) {
            const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
            if (isFormulaError(v)) return v;
            if (toBoolean(v)) return true;
          }
          return false;
        }
        if (fn === 'NOT') {
          const v = node.args[0]
            ? toScalar(evaluateRaw(node.args[0], 'scalar', depth + 1))
            : false;
          if (isFormulaError(v)) return v;
          return !toBoolean(v);
        }
        if (fn === 'COALESCE') {
          for (const arg of node.args) {
            const v = toScalar(evaluateRaw(arg, 'scalar', depth + 1));
            if (isFormulaError(v)) return v;
            if (v !== null && v !== '') return v;
          }
          return null;
        }

        // Positional / matrix / lazy lookup & financial functions
        if (fn === 'XLOOKUP') {
          if (node.args.length < 3 || node.args.length > 6) {
            return { error: '#VALUE!' };
          }
          const lookupVal = toScalar(
            evaluateRaw(node.args[0], 'scalar', depth + 1)
          );
          if (isFormulaError(lookupVal)) return lookupVal;

          const lookupRaw = evaluateRaw(node.args[1], 'vector', depth + 1);
          if (isFormulaError(lookupRaw)) return lookupRaw;
          const lookupVec = extract1DVector(lookupRaw);
          if (!lookupVec || lookupVec.length === 0) return { error: '#VALUE!' };
          const lookupIsHorizontal =
            isFormulaMatrix(lookupRaw) &&
            lookupRaw.rowCount === 1 &&
            lookupRaw.colCount > 1;

          const returnRaw = evaluateRaw(node.args[2], 'matrix', depth + 1);
          if (isFormulaError(returnRaw)) return returnRaw;
          const returnVec = extract1DVector(returnRaw);
          const returnMatrix = isFormulaMatrix(returnRaw) ? returnRaw : null;
          if (!returnVec && !returnMatrix) return { error: '#VALUE!' };

          const expectedLen = lookupVec.length;
          if (returnVec) {
            if (returnVec.length !== expectedLen) return { error: '#VALUE!' };
          } else if (returnMatrix) {
            const matchDim = lookupIsHorizontal
              ? returnMatrix.colCount
              : returnMatrix.rowCount;
            if (matchDim !== expectedLen) return { error: '#VALUE!' };
          }

          let matchMode = 0;
          const matchArg = node.args[4];
          if (matchArg && matchArg.kind !== 'omitted') {
            const mv = toScalar(evaluateRaw(matchArg, 'scalar', depth + 1));
            if (isFormulaError(mv)) return mv;
            const ms = scalarToScaled(mv);
            if (ms === null || ms % SCALE_FACTOR !== BigInt(0)) {
              return { error: '#VALUE!' };
            }
            matchMode = Number(ms / SCALE_FACTOR);
            if (
              matchMode !== 0 &&
              matchMode !== -1 &&
              matchMode !== 1 &&
              matchMode !== 2
            ) {
              return { error: '#VALUE!' };
            }
          }

          let searchMode = 1;
          const searchArg = node.args[5];
          if (searchArg && searchArg.kind !== 'omitted') {
            const sv = toScalar(evaluateRaw(searchArg, 'scalar', depth + 1));
            if (isFormulaError(sv)) return sv;
            const ss = scalarToScaled(sv);
            if (ss === null || ss % SCALE_FACTOR !== BigInt(0)) {
              return { error: '#VALUE!' };
            }
            searchMode = Number(ss / SCALE_FACTOR);
            if (searchMode !== 1 && searchMode !== -1) {
              return { error: '#VALUE!' };
            }
          }

          let foundIndex = -1;
          const start = searchMode === 1 ? 0 : expectedLen - 1;
          const step = searchMode === 1 ? 1 : -1;

          if (matchMode === 0 || matchMode === 2) {
            for (let idx = start; idx >= 0 && idx < expectedLen; idx += step) {
              tick();
              const item = lookupVec[idx];
              if (isFormulaError(item)) continue;
              if (matchMode === 2) {
                if (
                  typeof lookupVal === 'string' &&
                  typeof item === 'string' &&
                  matchExcelWildcard(lookupVal, item)
                ) {
                  foundIndex = idx;
                  break;
                }
                if (
                  typeof lookupVal !== 'string' &&
                  compareLookupScalars(item, lookupVal) === 0
                ) {
                  foundIndex = idx;
                  break;
                }
              } else if (compareLookupScalars(item, lookupVal) === 0) {
                foundIndex = idx;
                break;
              }
            }
          } else {
            // match_mode -1 (exact or next smaller) or 1 (exact or next larger)
            let bestVal: FormulaScalar | null = null;
            for (let idx = start; idx >= 0 && idx < expectedLen; idx += step) {
              tick();
              const item = lookupVec[idx];
              if (isFormulaError(item)) continue;
              const cmp = compareLookupScalars(item, lookupVal);
              if (cmp === null) continue;
              if (cmp === 0) {
                foundIndex = idx;
                break;
              }
              if (matchMode === -1 && cmp < 0) {
                if (
                  bestVal === null ||
                  (compareLookupScalars(item, bestVal) ?? -1) > 0
                ) {
                  bestVal = item;
                  foundIndex = idx;
                }
              } else if (
                matchMode === 1 &&
                cmp > 0 &&
                (bestVal === null ||
                  (compareLookupScalars(item, bestVal) ?? 1) < 0)
              ) {
                bestVal = item;
                foundIndex = idx;
              }
            }
          }

          if (foundIndex === -1) {
            const notFoundArg = node.args[3];
            if (notFoundArg && notFoundArg.kind !== 'omitted') {
              return evaluateRaw(notFoundArg, mode, depth + 1);
            }
            return { error: '#N/A' };
          }
          if (returnVec) {
            return returnVec[foundIndex] ?? null;
          }
          if (lookupIsHorizontal && returnMatrix) {
            const matchedCol = returnMatrix.rows.map(
              (r) => r[foundIndex] ?? null
            );
            return matchedCol.length === 1
              ? (matchedCol[0] ?? null)
              : matchedCol;
          }
          const matchedRow = returnMatrix?.rows[foundIndex] ?? [];
          return matchedRow.length === 1 ? (matchedRow[0] ?? null) : matchedRow;
        }

        if (fn === 'MATCH') {
          if (node.args.length < 2 || node.args.length > 3) {
            return { error: '#VALUE!' };
          }
          const lookupVal = toScalar(
            evaluateRaw(node.args[0], 'scalar', depth + 1)
          );
          if (isFormulaError(lookupVal)) return lookupVal;
          const arrayRaw = evaluateRaw(node.args[1], 'vector', depth + 1);
          if (isFormulaError(arrayRaw)) return arrayRaw;
          const vec = extract1DVector(arrayRaw);
          if (!vec || vec.length === 0) return { error: '#N/A' };

          let matchType = 1;
          const typeArg = node.args[2];
          if (typeArg && typeArg.kind !== 'omitted') {
            const tv = toScalar(evaluateRaw(typeArg, 'scalar', depth + 1));
            if (isFormulaError(tv)) return tv;
            const ts = scalarToScaled(tv);
            if (ts === null || ts % SCALE_FACTOR !== BigInt(0)) {
              return { error: '#VALUE!' };
            }
            matchType = Number(ts / SCALE_FACTOR);
            if (matchType !== 0 && matchType !== 1 && matchType !== -1) {
              return { error: '#VALUE!' };
            }
          }

          let foundIndex = -1;
          if (matchType === 0) {
            const useWildcard =
              typeof lookupVal === 'string' &&
              (hasUnescapedWildcard(lookupVal) || lookupVal.includes('~'));
            for (let i = 0; i < vec.length; i += 1) {
              tick();
              const item = vec[i];
              if (isFormulaError(item)) continue;
              if (useWildcard) {
                if (
                  typeof item === 'string' &&
                  matchExcelWildcard(lookupVal, item)
                ) {
                  foundIndex = i;
                  break;
                }
              } else if (compareLookupScalars(item, lookupVal) === 0) {
                foundIndex = i;
                break;
              }
            }
          } else if (matchType === 1) {
            // Ascending: largest value <= lookupVal (deterministic scan)
            for (let i = 0; i < vec.length; i += 1) {
              tick();
              const item = vec[i];
              if (isFormulaError(item)) continue;
              const cmp = compareLookupScalars(item, lookupVal);
              if (cmp === null) continue;
              if (cmp <= 0) {
                foundIndex = i;
              } else {
                break;
              }
            }
          } else {
            // Descending (-1): smallest value >= lookupVal
            for (let i = 0; i < vec.length; i += 1) {
              tick();
              const item = vec[i];
              if (isFormulaError(item)) continue;
              const cmp = compareLookupScalars(item, lookupVal);
              if (cmp === null) continue;
              if (cmp >= 0) {
                foundIndex = i;
              } else {
                break;
              }
            }
          }

          if (foundIndex === -1) return { error: '#N/A' };
          return { kind: 'decimal', value: String(foundIndex + 1) };
        }

        if (fn === 'INDEX') {
          if (node.args.length < 2 || node.args.length > 3) {
            return { error: '#VALUE!' };
          }
          const sourceRaw = evaluateRaw(node.args[0], 'matrix', depth + 1);
          if (isFormulaError(sourceRaw)) return sourceRaw;

          const rowVal = toScalar(
            evaluateRaw(node.args[1], 'scalar', depth + 1)
          );
          if (isFormulaError(rowVal)) return rowVal;
          const rowScaled = scalarToScaled(rowVal);
          if (rowScaled === null || rowScaled % SCALE_FACTOR !== BigInt(0)) {
            return { error: '#VALUE!' };
          }
          const rowNum = Number(rowScaled / SCALE_FACTOR);

          let colNum: number | undefined;
          const colArg = node.args[2];
          if (colArg && colArg.kind !== 'omitted') {
            const colVal = toScalar(evaluateRaw(colArg, 'scalar', depth + 1));
            if (isFormulaError(colVal)) return colVal;
            const colScaled = scalarToScaled(colVal);
            if (colScaled === null || colScaled % SCALE_FACTOR !== BigInt(0)) {
              return { error: '#VALUE!' };
            }
            colNum = Number(colScaled / SCALE_FACTOR);
          }

          if (isFormulaMatrix(sourceRaw)) {
            if (rowNum <= 0) return { error: '#VALUE!' };
            if (colNum !== undefined && colNum <= 0) {
              return { error: '#VALUE!' };
            }
            if (sourceRaw.rowCount === 1 && colNum === undefined) {
              if (rowNum > sourceRaw.colCount) return { error: '#REF!' };
              return sourceRaw.rows[0]?.[rowNum - 1] ?? null;
            }
            const resolvedCol = colNum ?? (sourceRaw.colCount === 1 ? 1 : 0);
            if (resolvedCol <= 0) return { error: '#VALUE!' };
            if (
              rowNum > sourceRaw.rowCount ||
              resolvedCol > sourceRaw.colCount
            ) {
              return { error: '#REF!' };
            }
            return sourceRaw.rows[rowNum - 1]?.[resolvedCol - 1] ?? null;
          }

          if (Array.isArray(sourceRaw)) {
            if (rowNum <= 0) return { error: '#VALUE!' };
            if (colNum !== undefined && colNum !== 1) {
              return colNum <= 0 ? { error: '#VALUE!' } : { error: '#REF!' };
            }
            if (rowNum > sourceRaw.length) return { error: '#REF!' };
            return sourceRaw[rowNum - 1] ?? null;
          }

          return { error: '#VALUE!' };
        }

        if (fn === 'PMT') {
          if (node.args.length < 3 || node.args.length > 5) {
            return { error: '#VALUE!' };
          }
          const rateVal = toScalar(
            evaluateRaw(node.args[0], 'scalar', depth + 1)
          );
          if (isFormulaError(rateVal)) return rateVal;
          const nperVal = toScalar(
            evaluateRaw(node.args[1], 'scalar', depth + 1)
          );
          if (isFormulaError(nperVal)) return nperVal;
          const pvVal = toScalar(
            evaluateRaw(node.args[2], 'scalar', depth + 1)
          );
          if (isFormulaError(pvVal)) return pvVal;

          let fvScaled = BigInt(0);
          const fvArg = node.args[3];
          if (fvArg && fvArg.kind !== 'omitted') {
            const fvVal = toScalar(evaluateRaw(fvArg, 'scalar', depth + 1));
            if (isFormulaError(fvVal)) return fvVal;
            const parsedFv = scalarToScaled(fvVal);
            if (parsedFv === null) return { error: '#VALUE!' };
            fvScaled = parsedFv;
          }

          let typeScaled = BigInt(0);
          const typeArg = node.args[4];
          if (typeArg && typeArg.kind !== 'omitted') {
            const typeVal = toScalar(evaluateRaw(typeArg, 'scalar', depth + 1));
            if (isFormulaError(typeVal)) return typeVal;
            const parsedType = scalarToScaled(typeVal);
            if (parsedType === null) return { error: '#VALUE!' };
            typeScaled = parsedType;
          }

          const rateScaled = scalarToScaled(rateVal);
          const nperScaled = scalarToScaled(nperVal);
          const pvScaled = scalarToScaled(pvVal);
          if (rateScaled === null || nperScaled === null || pvScaled === null) {
            return { error: '#VALUE!' };
          }
          return computePmtScaled(
            rateScaled,
            nperScaled,
            pvScaled,
            fvScaled,
            typeScaled,
            tick
          );
        }

        if (fn === 'UNIQUE') {
          if (node.args.length !== 1) return { error: '#VALUE!' };
          const raw = evaluateRaw(node.args[0], 'matrix', depth + 1);
          if (isFormulaError(raw)) return raw;
          const flat = flattenValues([raw], tick);
          const seen = new Set<string>();
          const unique: FormulaScalar[] = [];
          for (const item of flat) {
            tick();
            if (isFormulaError(item)) return item;
            if (item === null || item === '') continue;
            const key = scalarTypeTagKey(item);
            if (!seen.has(key)) {
              seen.add(key);
              unique.push(item);
              if (unique.length > MAX_ARRAY_RESULT_LENGTH) {
                throw new BudgetError(
                  `UNIQUE output exceeds ${MAX_ARRAY_RESULT_LENGTH} items`
                );
              }
            }
          }
          return unique;
        }

        if (fn === 'COUNTIF' || fn === 'SUMIF') {
          const minArgs = 2;
          const maxArgs = fn === 'SUMIF' ? 3 : 2;
          if (node.args.length < minArgs || node.args.length > maxArgs) {
            return { error: '#VALUE!' };
          }
          const rangeRaw = evaluateRaw(node.args[0], 'matrix', depth + 1);
          if (isFormulaError(rangeRaw)) return rangeRaw;
          const rangeList = extractPositionalList(rangeRaw);
          if (!rangeList) return { error: '#VALUE!' };

          const criteriaVal = toScalar(
            evaluateRaw(node.args[1], 'scalar', depth + 1)
          );
          if (isFormulaError(criteriaVal)) return criteriaVal;
          const criteriaSpec = parseCriteriaSpec(criteriaVal);

          let sumList: readonly FormulaScalar[] = rangeList;
          if (
            fn === 'SUMIF' &&
            node.args[2] &&
            node.args[2].kind !== 'omitted'
          ) {
            const sumRaw = evaluateRaw(node.args[2], 'matrix', depth + 1);
            if (isFormulaError(sumRaw)) return sumRaw;
            const extracted = extractPositionalList(sumRaw);
            if (!extracted || extracted.length !== rangeList.length) {
              return { error: '#VALUE!' };
            }
            sumList = extracted;
          }

          if (fn === 'COUNTIF') {
            let count = 0;
            for (const item of rangeList) {
              tick();
              if (matchesCriteria(item, criteriaSpec)) count += 1;
            }
            return { kind: 'decimal', value: String(count) };
          }

          let total = BigInt(0);
          for (let i = 0; i < rangeList.length; i += 1) {
            tick();
            if (!matchesCriteria(rangeList[i], criteriaSpec)) continue;
            const sumItem = sumList[i];
            if (isFormulaError(sumItem)) return sumItem;
            if (sumItem === null || sumItem === '') continue;
            const s = scalarToScaled(sumItem);
            if (s !== null) total = addScaled(total, s);
          }
          return { kind: 'decimal', value: formatScaledDecimal(total) };
        }

        const isAggCall = AGGREGATE_FN_NAMES.has(fn);
        const argMode = isAggCall ? 'aggregate' : 'scalar';
        const evalArgsRaw = node.args.map((a) =>
          evaluateRaw(a, argMode, depth + 1)
        );
        for (const v of evalArgsRaw) {
          if (isFormulaError(v)) return v;
        }

        if (isAggCall) {
          const flat = flattenValues(evalArgsRaw, tick);
          return evaluateAggregate(fn, flat);
        }

        const evalArgs = evalArgsRaw.map(toScalar);
        for (const v of evalArgs) {
          if (isFormulaError(v)) return v;
        }

        switch (fn) {
          case 'ROUND': {
            const target = evalArgs[0];
            if (target === undefined) return { error: '#VALUE!' };
            const scaled = scalarToScaled(target);
            if (scaled === null) return { error: '#VALUE!' };
            const digitsScaled =
              evalArgs[1] !== undefined
                ? scalarToScaled(evalArgs[1])
                : BigInt(0);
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
              value: formatScaledDecimal(scaled < BigInt(0) ? -scaled : scaled),
            };
          }
          case 'CONCAT': {
            let out = '';
            for (const item of flattenValues(evalArgsRaw, tick)) {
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
      let total = BigInt(0);
      for (const n of nums) total = addScaled(total, n);
      return { kind: 'decimal', value: formatScaledDecimal(total) };
    }
    if (fn === 'AVG' || fn === 'MEAN') {
      let total = BigInt(0);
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
    const value = toScalar(evaluateRaw(ast, 'scalar', 0));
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
    throw error;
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

function isTopLevelColumnTotalFormula(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  if (ast.kind === 'call' && AGGREGATE_FN_NAMES.has(ast.name.toUpperCase())) {
    return isColumnTotalFormulaForColumn(ast, colIndex, colSlug, cellRow);
  }
  return false;
}

const FOOTER_LABEL_RE = /^(total|totals|subtotal|grand\s+total|summary)$/i;

function isAuthoredRowExcluded(
  rowNode: LedgerTableNodeLike | undefined,
  authoredMode: 'accepted' | 'all' | 'original'
): boolean {
  if (!rowNode || authoredMode === 'all' || !Array.isArray(rowNode.authored)) {
    return false;
  }
  for (const mark of rowNode.authored) {
    if (authoredMode === 'accepted' && mark?.kind === 'delete') return true;
    if (authoredMode === 'original' && mark?.kind === 'insert') return true;
  }
  return false;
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
  const rowIds: string[] = [];
  const excludedRowIndices = new Set<number>();

  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
    const rowNode = rawRows[rowIndex] as LedgerTableNodeLike | undefined;
    rowIds.push(
      typeof rowNode?.id === 'string' && rowNode.id.trim()
        ? rowNode.id.trim()
        : `row-${rowIndex}`
    );
    if (isAuthoredRowExcluded(rowNode, authoredMode)) {
      excludedRowIndices.add(rowIndex);
    }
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

  const evalCell = (cell: RawGridCell, depth = 0): LedgerCellResult => {
    const cached = evaluatedByRef.get(cell.ref);
    if (cached) return cached;

    if (!cell.rawText.startsWith('=')) {
      const isLeadingZeroId = /^0\d+$/.test(cell.rawText);
      const cleanedNum = isLeadingZeroId
        ? null
        : cleanDisplayDecimalString(cell.rawText);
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

    if (depth > DEFAULT_MAX_EVAL_DEPTH) {
      budgetExceeded = true;
      return {
        col: cell.col,
        colSpan: cell.colSpan,
        display: '#BUDGET!',
        error: '#BUDGET!',
        formula: cell.rawText,
        isFormula: true,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value: { error: '#BUDGET!' },
      };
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
          return evalCell(spanned, depth + 1).value;
        }
        return evalCell(target, depth + 1).value;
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
                if (excludedRowIndices.has(r)) continue;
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
                vals.push(evalCell(candidate, depth + 1).value);
              }
              return vals;
            }
            const sameRow = rawByCoord.get(`${cell.row}:${targetCol}`);
            if (!sameRow) return null;
            return evalCell(sameRow, depth + 1).value;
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
                out.push(evalCell(target, depth + 1).value);
              }
            }
            return out;
          },
          resolveRangeMatrix: (from, to) => {
            const start = parseCellRefCoords(from);
            const end = parseCellRefCoords(to);
            if (!start || !end) return { error: '#REF!' };
            const minR = Math.min(start.row, end.row);
            const maxR = Math.max(start.row, end.row);
            const minC = Math.min(start.col, end.col);
            const maxC = Math.max(start.col, end.col);
            const rCount = maxR - minR + 1;
            const cCount = maxC - minC + 1;
            if (rCount <= 0 || cCount <= 0) return { error: '#REF!' };
            if (workCount + rCount * cCount > maxSteps) {
              budgetExceeded = true;
              workCount = maxSteps;
              return { error: '#BUDGET!' };
            }
            const matrixRows: FormulaScalar[][] = [];
            for (let r = minR; r <= maxR; r += 1) {
              const rowArr: FormulaScalar[] = [];
              for (let c = minC; c <= maxC; c += 1) {
                workCount += 1;
                if (workCount > maxSteps) {
                  budgetExceeded = true;
                  return { error: '#BUDGET!' };
                }
                const target = rawByCoord.get(`${r}:${c}`);
                rowArr.push(target ? evalCell(target, depth + 1).value : null);
              }
              matrixRows.push(rowArr);
            }
            return {
              colCount: cCount,
              kind: 'matrix',
              rowCount: rCount,
              rows: matrixRows,
            };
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

  // Iterative post-order pre-evaluation so deep reverse cell chains evaluate
  // bottom-up in O(1) JS call-stack depth identically on Node V8 and Bun.
  {
    const preVisited = new Set<string>();
    const preStack: Array<{ cell: RawGridCell; expanded: boolean }> = [];
    for (const rawRow of rawGrid) {
      for (const rawCell of rawRow) {
        if (!rawCell.rawText.startsWith('=') || preVisited.has(rawCell.ref)) {
          continue;
        }
        preStack.push({ cell: rawCell, expanded: false });
        while (preStack.length > 0) {
          const frame = preStack.pop();
          if (!frame) break;
          if (frame.expanded) {
            evalCell(frame.cell, 0);
            continue;
          }
          if (preVisited.has(frame.cell.ref)) continue;
          preVisited.add(frame.cell.ref);
          preStack.push({ cell: frame.cell, expanded: true });
          const parsed = parseCellIfFormula(frame.cell);
          if (parsed?.ok) {
            for (const dep of extractFormulaDependencies(parsed.ast)) {
              let depCell: RawGridCell | undefined;
              if (dep.kind === 'cell') {
                depCell = rawByRef.get(
                  normalizeCellRef(dep.name) ?? dep.name.toUpperCase()
                );
              } else if (dep.kind === 'field') {
                const targetCol = slugToCol.get(dep.name.toLowerCase());
                if (targetCol !== undefined) {
                  depCell = rawByCoord.get(`${frame.cell.row}:${targetCol}`);
                } else {
                  const maybeCell = normalizeCellRef(dep.name);
                  if (maybeCell) depCell = rawByRef.get(maybeCell);
                }
              }
              if (
                depCell &&
                depCell.rawText.startsWith('=') &&
                !preVisited.has(depCell.ref)
              ) {
                preStack.push({ cell: depCell, expanded: false });
              }
            }
          }
        }
      }
    }
  }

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
      if (excludedRowIndices.has(r)) continue;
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
        let total = BigInt(0);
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

  const footerRowIndices = new Set<number>();
  for (let r = dataStartRow; r < rowCount; r += 1) {
    if (excludedRowIndices.has(r)) continue;
    let formulaCellsInRow = 0;
    let topLevelTotalFormulas = 0;
    let nonEmptyNonFormulaNumeric = 0;
    let firstNonEmptyText = '';
    for (let c = 0; c < colCount; c += 1) {
      const cell = evaluatedByCoord.get(`${r}:${c}`);
      if (!cell || cell.row !== r || cell.col !== c) continue;
      const colSlug = columnSlugs[c] ?? `col_${c + 1}`;
      if (cell.isFormula) {
        formulaCellsInRow += 1;
        const parsed = parsedAstByRef.get(cell.ref);
        if (
          parsed?.ok &&
          isTopLevelColumnTotalFormula(parsed.ast, c, colSlug, r)
        ) {
          topLevelTotalFormulas += 1;
        }
      } else if (cell.rawText) {
        if (!firstNonEmptyText) firstNonEmptyText = cell.rawText;
        if (scalarToScaled(cell.value) !== null) {
          nonEmptyNonFormulaNumeric += 1;
        }
      }
    }
    const isAggregateFooter =
      formulaCellsInRow > 0 &&
      topLevelTotalFormulas === formulaCellsInRow &&
      nonEmptyNonFormulaNumeric === 0;
    const isLabeledTotalFooter =
      r === rowCount - 1 &&
      FOOTER_LABEL_RE.test(firstNonEmptyText) &&
      (topLevelTotalFormulas > 0 || nonEmptyNonFormulaNumeric > 0);
    if (isAggregateFooter || isLabeledTotalFooter) {
      footerRowIndices.add(r);
    }
  }

  const evaluation: LedgerEvaluation = {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cellByCoord: evaluatedByCoord,
    cellByRef: evaluatedByRef,
    colCount,
    columnHeaders,
    columnSlugs,
    errorCount,
    excludedRowIndices,
    footerRowIndices,
    formulaCount,
    hasHeaderRow,
    rowCount,
    rowIds,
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
  let braceDepth = 0;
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
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    }
    if (
      (ch === ',' &&
        !inSingle &&
        !inDouble &&
        bracketDepth === 0 &&
        braceDepth === 0) ||
      i === inner.length
    ) {
      const seg = inner.slice(start, i).trim();
      if (seg) items.push(parseYamlScalar(seg, depth + 1, diagnostics));
      start = i + 1;
    }
  }
  return items;
}

function parseYamlFlowMap(
  raw: string,
  depth: number,
  diagnostics?: string[]
): Record<string, YamlNode> {
  const obj = Object.create(null) as Record<string, YamlNode>;
  if (depth > MAX_YAML_DEPTH) {
    diagnostics?.push(`YAML flow nesting exceeds max depth ${MAX_YAML_DEPTH}`);
    return obj;
  }
  const inner = raw.slice(1, -1).trim();
  if (!inner) return obj;
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  let braceDepth = 0;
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
      else if (ch === '{') braceDepth += 1;
      else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    }
    if (
      (ch === ',' &&
        !inSingle &&
        !inDouble &&
        bracketDepth === 0 &&
        braceDepth === 0) ||
      i === inner.length
    ) {
      const seg = inner.slice(start, i).trim();
      start = i + 1;
      if (!seg) continue;
      const colonIdx = findYamlKeySeparator(seg);
      if (colonIdx <= 0) {
        diagnostics?.push(
          `Skipped unparseable flow-map entry: ${seg.slice(0, 40)}`
        );
        continue;
      }
      const key = unquoteYamlString(seg.slice(0, colonIdx));
      const valStr = seg.slice(colonIdx + 1).trim();
      if (isBlockedPropertyKey(key)) continue;
      obj[key] = parseYamlScalar(valStr, depth + 1, diagnostics);
    }
  }
  return obj;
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
  if (t.startsWith('{') && t.endsWith('}')) {
    return parseYamlFlowMap(t, depth, diagnostics);
  }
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
              itemObj[key] = parseChildBlock(seqIndent + 1, depth + 1);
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
  'board',
  'calendar',
  'cards',
  'chart',
  'gallery',
  'list',
  'pivot',
  'table',
  'timeline',
]);

const VALID_SUMMARY_KINDS = new Set<LedgerSummaryKind>([
  'avg',
  'count',
  'max',
  'min',
  'sum',
]);

function parsePositiveIntYaml(value: unknown): number | undefined {
  if (isDecimalValue(value)) {
    const parsed = Number.parseInt(value.value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  return undefined;
}

function parseSummaryKindYaml(value: unknown): LedgerSummaryKind | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === 'average' || lower === 'mean') return 'avg';
  return VALID_SUMMARY_KINDS.has(lower as LedgerSummaryKind)
    ? (lower as LedgerSummaryKind)
    : undefined;
}

function parseStringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === 'string' && !!item.trim())
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

function parseTimelineConfigYaml(
  raw: unknown
): BasesTimelineConfig | undefined {
  if (!isPlainObj(raw)) return undefined;
  const zoomRaw = parseStringField(raw.zoom)?.toLowerCase();
  const zoom: TimelineZoomScale | undefined =
    zoomRaw === 'day' ||
    zoomRaw === 'week' ||
    zoomRaw === 'month' ||
    zoomRaw === 'quarter'
      ? zoomRaw
      : undefined;
  const cascadeRaw = parseStringField(raw.cascadeMode)?.toLowerCase();
  const cascadeMode: 'auto' | 'highlight' | undefined =
    cascadeRaw === 'auto' || cascadeRaw === 'highlight'
      ? cascadeRaw
      : undefined;
  return {
    ...(cascadeMode ? { cascadeMode } : {}),
    ...(parseStringField(raw.colorField)
      ? { colorField: parseStringField(raw.colorField) }
      : {}),
    ...(parseStringField(raw.dependencyField)
      ? { dependencyField: parseStringField(raw.dependencyField) }
      : {}),
    ...(parseStringField(raw.endField)
      ? { endField: parseStringField(raw.endField) }
      : {}),
    ...(parseStringField(raw.milestoneField)
      ? { milestoneField: parseStringField(raw.milestoneField) }
      : {}),
    ...(parseStringField(raw.startField)
      ? { startField: parseStringField(raw.startField) }
      : {}),
    ...(parseStringField(raw.today)
      ? { today: parseStringField(raw.today) }
      : {}),
    ...(zoom ? { zoom } : {}),
  };
}

function parseCalendarConfigYaml(
  raw: unknown
): BasesCalendarConfig | undefined {
  if (!isPlainObj(raw)) return undefined;
  const modeRaw = parseStringField(raw.mode)?.toLowerCase();
  const mode: 'month' | 'week' | undefined =
    modeRaw === 'month' || modeRaw === 'week' ? modeRaw : undefined;
  const wsRaw = parseStringField(raw.weekStart)?.toLowerCase();
  const weekStart: 'monday' | 'sunday' | undefined =
    wsRaw === 'monday' || wsRaw === 'sunday' ? wsRaw : undefined;
  const maxChipsPerDay = parsePositiveIntYaml(raw.maxChipsPerDay);
  return {
    ...(parseStringField(raw.anchorDate)
      ? { anchorDate: parseStringField(raw.anchorDate) }
      : {}),
    ...(parseStringField(raw.dateField)
      ? { dateField: parseStringField(raw.dateField) }
      : {}),
    ...(parseStringField(raw.endDateField)
      ? { endDateField: parseStringField(raw.endDateField) }
      : {}),
    ...(maxChipsPerDay !== undefined ? { maxChipsPerDay } : {}),
    ...(mode ? { mode } : {}),
    ...(parseStringField(raw.month)
      ? { month: parseStringField(raw.month) }
      : {}),
    ...(weekStart ? { weekStart } : {}),
  };
}

function parseGalleryConfigYaml(raw: unknown): BasesGalleryConfig | undefined {
  if (!isPlainObj(raw)) return undefined;
  const arRaw = parseStringField(raw.aspectRatio);
  const aspectRatio: '1:1' | '16:9' | '4:3' | undefined =
    arRaw === '16:9' || arRaw === '4:3' || arRaw === '1:1' ? arRaw : undefined;
  const fitRaw = parseStringField(raw.fit)?.toLowerCase();
  const fit: 'contain' | 'cover' | undefined =
    fitRaw === 'contain' || fitRaw === 'cover' ? fitRaw : undefined;
  return {
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(parseStringField(raw.coverField)
      ? { coverField: parseStringField(raw.coverField) }
      : {}),
    ...(fit ? { fit } : {}),
  };
}

function parsePivotConfigYaml(raw: unknown): BasesPivotConfig | undefined {
  if (!isPlainObj(raw)) return undefined;
  const rowFields = parseStringList(raw.rowFields);
  if (!rowFields) return undefined;
  const colFields = parseStringList(raw.colFields);
  const agg = parseSummaryKindYaml(raw.agg) ?? 'count';
  const maxCells = parsePositiveIntYaml(raw.maxCells);
  return {
    agg,
    ...(colFields ? { colFields } : {}),
    ...(maxCells !== undefined ? { maxCells } : {}),
    rowFields,
    ...(typeof raw.showColTotals === 'boolean'
      ? { showColTotals: raw.showColTotals }
      : {}),
    ...(typeof raw.showGrandTotal === 'boolean'
      ? { showGrandTotal: raw.showGrandTotal }
      : {}),
    ...(typeof raw.showRowTotals === 'boolean'
      ? { showRowTotals: raw.showRowTotals }
      : {}),
    ...(parseStringField(raw.valueField)
      ? { valueField: parseStringField(raw.valueField) }
      : {}),
  };
}

function parseChartConfigYaml(raw: unknown): BasesChartConfig | undefined {
  if (!isPlainObj(raw)) return undefined;
  const xField = parseStringField(raw.xField);
  if (!xField) return undefined;
  const typeRaw = parseStringField(raw.chartType)?.toLowerCase();
  const chartType: BasesChartType =
    typeRaw === 'line' || typeRaw === 'donut' ? typeRaw : 'bar';
  const agg = parseSummaryKindYaml(raw.agg) ?? 'count';
  const maxBuckets = parsePositiveIntYaml(raw.maxBuckets);
  return {
    agg,
    chartType,
    ...(typeof raw.cumulative === 'boolean'
      ? { cumulative: raw.cumulative }
      : {}),
    ...(typeof raw.horizontal === 'boolean'
      ? { horizontal: raw.horizontal }
      : {}),
    ...(maxBuckets !== undefined ? { maxBuckets } : {}),
    xField,
    ...(parseStringField(raw.yField)
      ? { yField: parseStringField(raw.yField) }
      : {}),
  };
}

export function extractViewDependencies(
  view: BasesViewSpec
): readonly string[] {
  const deps = new Set<string>();
  const add = (field: string | undefined) => {
    if (field && !hasBlockedPathKey(field)) deps.add(field);
  };
  for (const s of view.sort ?? []) add(s.property);
  if (view.groupBy) add(view.groupBy.property);
  for (const col of Object.keys(view.summaries ?? {})) add(col);
  if (view.timeline) {
    add(view.timeline.startField);
    add(view.timeline.endField);
    add(view.timeline.dependencyField);
    add(view.timeline.colorField);
    add(view.timeline.milestoneField);
  }
  if (view.calendar) {
    add(view.calendar.dateField);
    add(view.calendar.endDateField);
  }
  if (view.gallery) {
    add(view.gallery.coverField);
  }
  if (view.pivot) {
    for (const f of view.pivot.rowFields) add(f);
    for (const f of view.pivot.colFields ?? []) add(f);
    add(view.pivot.valueField);
  }
  if (view.chart) {
    add(view.chart.xField);
    add(view.chart.yField);
  }
  return [...deps];
}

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
          : rawType === 'gantt'
            ? 'timeline'
            : 'table';
      if (
        !VALID_VIEW_TYPES.has(rawType as BasesViewType) &&
        rawType !== 'kanban' &&
        rawType !== 'gantt'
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

      const timelineConfig = parseTimelineConfigYaml(v.timeline);
      const calendarConfig = parseCalendarConfigYaml(v.calendar);
      const galleryConfig = parseGalleryConfigYaml(v.gallery);
      const pivotConfig = parsePivotConfigYaml(v.pivot);
      const chartConfig = parseChartConfigYaml(v.chart);

      views.push({
        ...(calendarConfig ? { calendar: calendarConfig } : {}),
        ...(chartConfig ? { chart: chartConfig } : {}),
        ...(v.filters !== undefined
          ? { filters: parseFilterNode(v.filters, diagnostics) }
          : {}),
        ...(galleryConfig ? { gallery: galleryConfig } : {}),
        ...(groupBy ? { groupBy } : {}),
        ...(limit !== undefined ? { limit } : {}),
        name,
        ...(order ? { order } : {}),
        ...(pivotConfig ? { pivot: pivotConfig } : {}),
        ...(sort.length > 0 ? { sort } : {}),
        ...(viewSummaries ? { summaries: viewSummaries } : {}),
        ...(timelineConfig ? { timeline: timelineConfig } : {}),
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
      const key = `${dep.kind}:${dep.sheet ?? ''}:${dep.refKind ?? ''}:${dep.name}`;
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
    // Include sort/groupBy/summary and dataviz view config properties before projecting display columns.
    const extraKeys = new Set<string>(extractViewDependencies(view));
    if (view.type === 'timeline') {
      if (!view.timeline?.startField) {
        for (const fallback of TIMELINE_START_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.endField) {
        for (const fallback of TIMELINE_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.dependencyField) {
        for (const fallback of TIMELINE_DEP_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.colorField) {
        for (const fallback of TIMELINE_COLOR_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.milestoneField) {
        for (const fallback of TIMELINE_MILESTONE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'calendar') {
      if (!view.calendar?.dateField) {
        for (const fallback of CALENDAR_DATE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.calendar?.endDateField) {
        for (const fallback of CALENDAR_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'gallery' && !view.gallery?.coverField) {
      for (const fallback of ['cover', 'image', 'thumbnail', 'avatar']) {
        extraKeys.add(fallback);
      }
    }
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
    projectionRows: limited,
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
    if (!VALID_VIEW_TYPES.has(view.type as BasesViewType)) {
      return false;
    }
    if (view.timeline !== undefined) {
      if (!isPlainObj(view.timeline)) return false;
      for (const fKey of [
        'startField',
        'endField',
        'dependencyField',
        'colorField',
        'milestoneField',
      ] as const) {
        const fv = view.timeline[fKey];
        if (
          fv !== undefined &&
          (typeof fv !== 'string' || hasBlockedPathKey(fv))
        ) {
          return false;
        }
      }
      if (
        view.timeline.zoom !== undefined &&
        view.timeline.zoom !== 'day' &&
        view.timeline.zoom !== 'week' &&
        view.timeline.zoom !== 'month' &&
        view.timeline.zoom !== 'quarter'
      ) {
        return false;
      }
      if (
        view.timeline.cascadeMode !== undefined &&
        view.timeline.cascadeMode !== 'auto' &&
        view.timeline.cascadeMode !== 'highlight'
      ) {
        return false;
      }
      if (
        view.timeline.today !== undefined &&
        typeof view.timeline.today !== 'string'
      ) {
        return false;
      }
    }
    if (view.calendar !== undefined) {
      if (!isPlainObj(view.calendar)) return false;
      for (const fKey of ['dateField', 'endDateField'] as const) {
        const fv = view.calendar[fKey];
        if (
          fv !== undefined &&
          (typeof fv !== 'string' || hasBlockedPathKey(fv))
        ) {
          return false;
        }
      }
      if (
        view.calendar.mode !== undefined &&
        view.calendar.mode !== 'month' &&
        view.calendar.mode !== 'week'
      ) {
        return false;
      }
      if (
        view.calendar.weekStart !== undefined &&
        view.calendar.weekStart !== 'monday' &&
        view.calendar.weekStart !== 'sunday'
      ) {
        return false;
      }
      if (
        view.calendar.month !== undefined &&
        typeof view.calendar.month !== 'string'
      ) {
        return false;
      }
      if (
        view.calendar.anchorDate !== undefined &&
        typeof view.calendar.anchorDate !== 'string'
      ) {
        return false;
      }
      if (
        view.calendar.maxChipsPerDay !== undefined &&
        (typeof view.calendar.maxChipsPerDay !== 'number' ||
          !Number.isFinite(view.calendar.maxChipsPerDay) ||
          view.calendar.maxChipsPerDay < 1)
      ) {
        return false;
      }
    }
    if (view.gallery !== undefined) {
      if (!isPlainObj(view.gallery)) return false;
      if (
        view.gallery.coverField !== undefined &&
        (typeof view.gallery.coverField !== 'string' ||
          hasBlockedPathKey(view.gallery.coverField))
      ) {
        return false;
      }
      if (
        view.gallery.aspectRatio !== undefined &&
        view.gallery.aspectRatio !== '16:9' &&
        view.gallery.aspectRatio !== '4:3' &&
        view.gallery.aspectRatio !== '1:1'
      ) {
        return false;
      }
      if (
        view.gallery.fit !== undefined &&
        view.gallery.fit !== 'cover' &&
        view.gallery.fit !== 'contain'
      ) {
        return false;
      }
    }
    if (view.pivot !== undefined) {
      if (!isPlainObj(view.pivot)) return false;
      if (
        !Array.isArray(view.pivot.rowFields) ||
        view.pivot.rowFields.length === 0 ||
        !view.pivot.rowFields.every(
          (f) => typeof f === 'string' && !hasBlockedPathKey(f)
        )
      ) {
        return false;
      }
      if (
        view.pivot.colFields !== undefined &&
        (!Array.isArray(view.pivot.colFields) ||
          !view.pivot.colFields.every(
            (f) => typeof f === 'string' && !hasBlockedPathKey(f)
          ))
      ) {
        return false;
      }
      if (
        view.pivot.valueField !== undefined &&
        (typeof view.pivot.valueField !== 'string' ||
          hasBlockedPathKey(view.pivot.valueField))
      ) {
        return false;
      }
      if (!VALID_SUMMARY_KINDS.has(view.pivot.agg as LedgerSummaryKind)) {
        return false;
      }
      if (
        view.pivot.maxCells !== undefined &&
        (typeof view.pivot.maxCells !== 'number' ||
          !Number.isFinite(view.pivot.maxCells) ||
          view.pivot.maxCells < 1)
      ) {
        return false;
      }
    }
    if (view.chart !== undefined) {
      if (!isPlainObj(view.chart)) return false;
      if (
        typeof view.chart.xField !== 'string' ||
        hasBlockedPathKey(view.chart.xField)
      ) {
        return false;
      }
      if (
        view.chart.yField !== undefined &&
        (typeof view.chart.yField !== 'string' ||
          hasBlockedPathKey(view.chart.yField))
      ) {
        return false;
      }
      if (
        view.chart.chartType !== 'bar' &&
        view.chart.chartType !== 'line' &&
        view.chart.chartType !== 'donut'
      ) {
        return false;
      }
      if (!VALID_SUMMARY_KINDS.has(view.chart.agg as LedgerSummaryKind)) {
        return false;
      }
      if (
        view.chart.maxBuckets !== undefined &&
        (typeof view.chart.maxBuckets !== 'number' ||
          !Number.isFinite(view.chart.maxBuckets) ||
          view.chart.maxBuckets < 1)
      ) {
        return false;
      }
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

// --- Relational Tables, Two-Way Back-Links, Bounded DAG Rollups & Multi-Sheet Workbooks ---

export type RollupAggKind =
  | 'avg'
  | 'count'
  | 'list'
  | 'max'
  | 'min'
  | 'sum'
  | 'unique';

export type RelationalScalarColumnDef = Readonly<{
  id: string;
  kind: 'boolean' | 'date' | 'number' | 'select' | 'text';
  name: string;
}>;

export type RelationalRelationColumnDef = Readonly<{
  backlinkColumn?: string;
  id: string;
  kind: 'relation';
  multiple?: boolean;
  name: string;
  targetTable: string;
  twoWay?: boolean;
}>;

export type RelationalLookupColumnDef = Readonly<{
  id: string;
  kind: 'lookup';
  name: string;
  relationColumn: string;
  targetColumn: string;
}>;

export type RelationalRollupColumnDef = Readonly<{
  agg: RollupAggKind;
  filter?: string;
  id: string;
  kind: 'rollup';
  name: string;
  relationColumn: string;
  targetColumn: string;
}>;

export type RelationalFormulaColumnDef = Readonly<{
  formula: string;
  id: string;
  kind: 'formula';
  name: string;
}>;

export type RelationalColumnDef =
  | RelationalFormulaColumnDef
  | RelationalLookupColumnDef
  | RelationalRelationColumnDef
  | RelationalRollupColumnDef
  | RelationalScalarColumnDef;

export type RelationalTableSchema = Readonly<{
  columns: readonly RelationalColumnDef[];
  id: string;
  name: string;
  primaryColumn?: string;
}>;

export type RelationalRow = Readonly<{
  cells: Readonly<
    Record<string, DecimalValue | RecordFieldValue | readonly string[]>
  >;
  id: string;
}>;

export type RelationalTableInput = Readonly<{
  rows: readonly RelationalRow[];
  schema: RelationalTableSchema;
}>;

export type RelationalNamedRange = Readonly<{
  ref: string;
  table: string;
}>;

export type RelationalWorkspaceInput = Readonly<{
  namedRanges?: Readonly<Record<string, RelationalNamedRange>>;
  tables: readonly RelationalTableInput[];
}>;

export type RelationalOrphanLink = Readonly<{
  columnId: string;
  rowId: string;
  tableId: string;
  targetRowId: string;
  targetTableId: string;
}>;

export type RelationalColumnRef = Readonly<{
  columnId: string;
  tableId: string;
}>;

export type RelationalBacklinkMeta = Readonly<{
  columnId: string;
  sourceColumnId: string;
  sourceTableId: string;
  targetTableId: string;
}>;

export type RelationalDependencyGraph = Readonly<{
  backlinksByTable: Readonly<Record<string, readonly RelationalBacklinkMeta[]>>;
  dependenciesByNode: Readonly<Record<string, readonly RelationalColumnRef[]>>;
  parseErrorsByNode: Readonly<Record<string, string>>;
  primaryDisplayDeps: Readonly<Record<string, RelationalColumnRef>>;
  unresolvedNodes: readonly string[];
}>;

export type RelationalEvaluatedRow = Readonly<{
  backlinks: Readonly<Record<string, readonly string[]>>;
  id: string;
  links: Readonly<Record<string, readonly string[]>>;
  values: Readonly<Record<string, FormulaScalar>>;
}>;

export type RelationalTableEvaluation = Readonly<{
  backlinkColumns: readonly RelationalBacklinkMeta[];
  columns: readonly RelationalColumnDef[];
  id: string;
  name: string;
  primaryColumn?: string;
  rows: readonly RelationalEvaluatedRow[];
}>;

export type RelationalEvaluateOptions = Readonly<{
  limits?: FormulaLimits;
  maxDagDepth?: number;
  maxLinksPerCell?: number;
  maxRows?: number;
  maxTables?: number;
  maxWorkCount?: number;
}>;

export type RelationalEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cycles: readonly string[];
  orphanLinks: readonly RelationalOrphanLink[];
  tables: Readonly<Record<string, RelationalTableEvaluation>>;
  workCount: number;
}>;

export type WorkbookNamedRange = Readonly<{
  ref: string;
  sheet: string;
}>;

export type WorkbookSheetInput = Readonly<{
  aliases?: readonly string[];
  headerRow?: boolean;
  id: string;
  name: string;
  table: LedgerTableNodeLike;
}>;

export type WorkbookInput = Readonly<{
  namedRanges?: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: readonly WorkbookSheetInput[];
}>;

export type WorkbookEvaluateOptions = Readonly<{
  authoredMode?: 'accepted' | 'all' | 'original';
  limits?: FormulaLimits;
  maxCells?: number;
  maxEvalDepth?: number;
  maxSheets?: number;
  maxSteps?: number;
}>;

export type WorkbookEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cycles: readonly string[];
  namedRanges: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: Readonly<Record<string, LedgerEvaluation>>;
  workCount: number;
}>;

export type DocumentWorkbookExtraction = Readonly<{
  sheetIdByTableNode: WeakMap<object, string>;
  sheetNameById: Readonly<Record<string, string>>;
  sheets: readonly WorkbookSheetInput[];
}>;

const MAX_RELATIONAL_TABLES = 64;
const MAX_RELATIONAL_ROWS = 10_000;
const MAX_RELATION_LINKS_PER_CELL = 500;
const MAX_RELATIONAL_DAG_DEPTH = 16;
const MAX_RELATIONAL_WORK_COUNT = 50_000;
const MAX_WORKBOOK_SHEETS = 32;
const MAX_WORKBOOK_CELLS = 20_000;

const RESERVED_RELATIONAL_COLUMN_IDS = new Set([
  'false',
  'file',
  'formula',
  'note',
  'null',
  'this',
  'true',
  'values',
]);

const VALID_ROLLUP_AGGS = new Set<RollupAggKind>([
  'avg',
  'count',
  'list',
  'max',
  'min',
  'sum',
  'unique',
]);

export function resolveBacklinkColumnId(
  sourceTableId: string,
  col: RelationalRelationColumnDef
): string | null {
  if (col.backlinkColumn) return col.backlinkColumn;
  if (col.twoWay) return `${sourceTableId}__${col.id}`;
  return null;
}

function isValidRelationalIdentifier(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed || trimmed !== id || trimmed.length > 128) return false;
  if (isBlockedPropertyKey(trimmed)) return false;
  if (trimmed.includes('.')) return false;
  return true;
}

function isValidRelationalColumnId(id: unknown): id is string {
  if (!isValidRelationalIdentifier(id)) return false;
  const lower = id.toLowerCase();
  if (RESERVED_RELATIONAL_COLUMN_IDS.has(lower)) return false;
  if (CELL_REF_RE.test(id)) return false;
  return true;
}

export function isValidRelationalWorkspaceInput(
  value: unknown
): value is RelationalWorkspaceInput {
  if (!isPlainObj(value) || !Array.isArray(value.tables)) return false;
  if (value.tables.length > MAX_RELATIONAL_TABLES) return false;

  const tableIdsLower = new Set<string>();
  const tableNamesLower = new Set<string>();
  const tableIdByKey = new Map<string, string>();
  const allColIdsLower = new Set<string>();
  const explicitColsByTable = new Map<string, Set<string>>();
  const backlinkColsByTable = new Map<string, Set<string>>();
  let totalRows = 0;

  for (const table of value.tables) {
    if (!isPlainObj(table) || !isPlainObj(table.schema)) return false;
    if (!Array.isArray(table.rows)) return false;
    const { schema } = table;
    if (!isValidRelationalIdentifier(schema.id)) return false;
    if (
      typeof schema.name !== 'string' ||
      !schema.name.trim() ||
      isBlockedPropertyKey(schema.name.trim())
    ) {
      return false;
    }
    const idLower = schema.id.toLowerCase();
    const nameLower = schema.name.trim().toLowerCase();
    // Reject duplicate table IDs (case-insensitive), duplicate names, and any
    // cross-table ID/name shadowing so lookup resolution is unambiguous.
    if (
      tableIdsLower.has(idLower) ||
      tableNamesLower.has(nameLower) ||
      (tableIdByKey.has(idLower) && tableIdByKey.get(idLower) !== schema.id) ||
      (tableIdByKey.has(nameLower) && tableIdByKey.get(nameLower) !== schema.id)
    ) {
      return false;
    }
    tableIdsLower.add(idLower);
    tableNamesLower.add(nameLower);
    tableIdByKey.set(idLower, schema.id);
    tableIdByKey.set(nameLower, schema.id);

    if (!Array.isArray(schema.columns)) return false;
    const colIds = new Set<string>();
    for (const col of schema.columns) {
      if (!isPlainObj(col) || !isValidRelationalColumnId(col.id)) return false;
      if (typeof col.name !== 'string' || !col.name.trim()) return false;
      if (colIds.has(col.id)) return false;
      colIds.add(col.id);
      allColIdsLower.add(col.id.toLowerCase());

      if (
        col.kind === 'text' ||
        col.kind === 'number' ||
        col.kind === 'boolean' ||
        col.kind === 'date' ||
        col.kind === 'select'
      ) {
        continue;
      }
      if (col.kind === 'relation') {
        if (!isValidRelationalIdentifier(col.targetTable)) return false;
        if (
          col.backlinkColumn !== undefined &&
          !isValidRelationalColumnId(col.backlinkColumn)
        ) {
          return false;
        }
        if (col.twoWay !== undefined && typeof col.twoWay !== 'boolean') {
          return false;
        }
        if (col.multiple !== undefined && typeof col.multiple !== 'boolean') {
          return false;
        }
        continue;
      }
      if (col.kind === 'lookup') {
        if (
          !isValidRelationalColumnId(col.relationColumn) ||
          !isValidRelationalColumnId(col.targetColumn)
        ) {
          return false;
        }
        continue;
      }
      if (col.kind === 'rollup') {
        if (
          !isValidRelationalColumnId(col.relationColumn) ||
          !isValidRelationalColumnId(col.targetColumn) ||
          !VALID_ROLLUP_AGGS.has(col.agg as RollupAggKind)
        ) {
          return false;
        }
        if (col.filter !== undefined && typeof col.filter !== 'string') {
          return false;
        }
        continue;
      }
      if (col.kind === 'formula') {
        if (typeof col.formula !== 'string') return false;
        continue;
      }
      return false;
    }

    if (
      schema.primaryColumn !== undefined &&
      (!isValidRelationalColumnId(schema.primaryColumn) ||
        !colIds.has(schema.primaryColumn))
    ) {
      return false;
    }

    explicitColsByTable.set(schema.id, colIds);
    backlinkColsByTable.set(schema.id, new Set());

    totalRows += table.rows.length;
    if (totalRows > MAX_RELATIONAL_ROWS) return false;
    const rowIds = new Set<string>();
    for (const row of table.rows) {
      if (!isPlainObj(row) || !isValidRelationalIdentifier(row.id)) {
        return false;
      }
      if (rowIds.has(row.id)) return false;
      rowIds.add(row.id);
      if (!isPlainObj(row.cells)) return false;
      for (const cellKey of Object.keys(row.cells)) {
        if (isBlockedPropertyKey(cellKey)) return false;
      }
    }
  }

  // Validate back-link collisions across all relation columns using canonical target table IDs.
  for (const table of value.tables) {
    const { schema } = table as RelationalTableInput;
    for (const col of schema.columns) {
      if (col.kind !== 'relation') continue;
      const backlinkId = resolveBacklinkColumnId(schema.id, col);
      if (!backlinkId) continue;
      if (!isValidRelationalColumnId(backlinkId)) return false;
      const canonicalTargetId =
        tableIdByKey.get(col.targetTable.toLowerCase()) ?? col.targetTable;
      if (canonicalTargetId === schema.id && backlinkId === col.id) {
        return false;
      }
      const targetExplicit = explicitColsByTable.get(canonicalTargetId);
      if (targetExplicit?.has(backlinkId)) return false;
      const targetBacklinks = backlinkColsByTable.get(canonicalTargetId);
      if (targetBacklinks) {
        if (targetBacklinks.has(backlinkId)) return false;
        targetBacklinks.add(backlinkId);
      }
      allColIdsLower.add(backlinkId.toLowerCase());
    }
  }

  if (value.namedRanges !== undefined) {
    if (!isPlainObj(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        allColIdsLower.has(k.toLowerCase()) ||
        !isPlainObj(v) ||
        !isValidRelationalIdentifier(v.table) ||
        !isValidRelationalColumnId(v.ref)
      ) {
        return false;
      }
    }
  }

  return true;
}

function relationalNodeKey(tableId: string, columnId: string): string {
  return `${tableId}.${columnId}`;
}

/**
 * Compiles all relational column dependencies (relations, synthesized back-links,
 * lookups, rollups + rollup filters, cross-table formulas, named ranges, and
 * primary display columns) into canonical `(tableId, columnId)` edges.
 * Consumed by both MIT cycle/DAG evaluation and Business `RelationAclGuard`.
 */
export function extractRelationalDependencies(
  workspace: RelationalWorkspaceInput,
  limits?: FormulaLimits
): RelationalDependencyGraph {
  const tableByKey = new Map<string, RelationalTableInput>();
  const backlinksByTable: Record<string, RelationalBacklinkMeta[]> =
    Object.create(null);
  const backlinkByTableAndCol = new Map<string, RelationalBacklinkMeta>();
  const colByTableAndId = new Map<string, RelationalColumnDef>();
  const dependenciesByNode: Record<string, RelationalColumnRef[]> =
    Object.create(null);
  const parseErrorsByNode: Record<string, string> = Object.create(null);
  const primaryDisplayDeps: Record<string, RelationalColumnRef> =
    Object.create(null);
  const unresolvedNodes: string[] = [];

  for (const table of workspace.tables) {
    tableByKey.set(table.schema.id, table);
    tableByKey.set(table.schema.id.toLowerCase(), table);
    tableByKey.set(table.schema.name.trim().toLowerCase(), table);
    backlinksByTable[table.schema.id] = [];
    for (const col of table.schema.columns) {
      colByTableAndId.set(relationalNodeKey(table.schema.id, col.id), col);
    }
  }

  const namedRangesByLower = new Map<string, RelationalNamedRange>();
  if (workspace.namedRanges) {
    for (const [name, range] of Object.entries(workspace.namedRanges)) {
      namedRangesByLower.set(name.toLowerCase(), range);
    }
  }

  // Synthesize two-way back-link metadata on target tables.
  for (const table of workspace.tables) {
    for (const col of table.schema.columns) {
      if (col.kind !== 'relation') continue;
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      const resolvedTargetId = targetTable?.schema.id ?? col.targetTable;
      if (targetTable?.schema.primaryColumn) {
        primaryDisplayDeps[relationalNodeKey(table.schema.id, col.id)] = {
          columnId: targetTable.schema.primaryColumn,
          tableId: resolvedTargetId,
        };
      }
      const backlinkId = resolveBacklinkColumnId(table.schema.id, col);
      if (!backlinkId || !targetTable) continue;
      const meta: RelationalBacklinkMeta = {
        columnId: backlinkId,
        sourceColumnId: col.id,
        sourceTableId: table.schema.id,
        targetTableId: resolvedTargetId,
      };
      backlinksByTable[resolvedTargetId].push(meta);
      const blKey = relationalNodeKey(resolvedTargetId, backlinkId);
      backlinkByTableAndCol.set(blKey, meta);
      dependenciesByNode[blKey] = [
        { columnId: col.id, tableId: table.schema.id },
      ];
      if (table.schema.primaryColumn) {
        primaryDisplayDeps[blKey] = {
          columnId: table.schema.primaryColumn,
          tableId: table.schema.id,
        };
      }
    }
  }

  const addUniqueDep = (
    list: RelationalColumnRef[],
    seen: Set<string>,
    dep: RelationalColumnRef
  ) => {
    const key = relationalNodeKey(dep.tableId, dep.columnId);
    if (!seen.has(key)) {
      seen.add(key);
      list.push(dep);
    }
  };

  const resolveTableId = (raw: string): string | null => {
    const found = tableByKey.get(raw) ?? tableByKey.get(raw.toLowerCase());
    return found ? found.schema.id : null;
  };

  const resolveRelationTargetTable = (
    tableId: string,
    relationColId: string
  ): string | null => {
    const key = relationalNodeKey(tableId, relationColId);
    const col = colByTableAndId.get(key);
    if (col?.kind === 'relation') {
      return resolveTableId(col.targetTable);
    }
    const bl = backlinkByTableAndCol.get(key);
    if (bl) return bl.sourceTableId;
    return null;
  };

  const extractFormulaDepsInto = (
    expr: string,
    defaultTableId: string,
    outerTableId: string,
    nodeKey: string,
    deps: RelationalColumnRef[],
    seen: Set<string>
  ) => {
    const parsed = parseFormula(expr, limits);
    if (!parsed.ok) {
      parseErrorsByNode[nodeKey] = parsed.message;
      unresolvedNodes.push(nodeKey);
      return;
    }
    const rawDeps = extractFormulaDependencies(parsed.ast);
    for (const dep of rawDeps) {
      if (dep.kind === 'sheet' && dep.sheet) {
        const targetId = resolveTableId(dep.sheet);
        if (!targetId || dep.refKind === 'range') {
          parseErrorsByNode[nodeKey] =
            `Unresolved table ref: ${dep.sheet}!${dep.name}`;
          unresolvedNodes.push(nodeKey);
          continue;
        }
        addUniqueDep(deps, seen, { columnId: dep.name, tableId: targetId });
      } else if (dep.kind === 'this') {
        const rest = dep.name.startsWith('this.')
          ? dep.name.slice('this.'.length)
          : dep.name;
        const afterProps = rest.startsWith('properties.')
          ? rest.slice('properties.'.length)
          : rest;
        const field = afterProps.split('.')[0];
        if (field) {
          addUniqueDep(deps, seen, { columnId: field, tableId: outerTableId });
        }
      } else if (dep.kind === 'field') {
        const namedRange = namedRangesByLower.get(dep.name.toLowerCase());
        if (namedRange) {
          const targetId = resolveTableId(namedRange.table);
          if (!targetId) {
            parseErrorsByNode[nodeKey] = `Unresolved named range: ${dep.name}`;
            unresolvedNodes.push(nodeKey);
            continue;
          }
          addUniqueDep(deps, seen, {
            columnId: namedRange.ref,
            tableId: targetId,
          });
        } else {
          addUniqueDep(deps, seen, {
            columnId: dep.name,
            tableId: defaultTableId,
          });
        }
      } else {
        parseErrorsByNode[nodeKey] =
          `Unsupported dependency kind "${dep.kind}" in relational formula`;
        unresolvedNodes.push(nodeKey);
      }
    }
  };

  for (const table of workspace.tables) {
    const tableId = table.schema.id;
    for (const col of table.schema.columns) {
      const nodeKey = relationalNodeKey(tableId, col.id);
      const deps: RelationalColumnRef[] = [];
      const seen = new Set<string>();

      if (col.kind === 'lookup' || col.kind === 'rollup') {
        addUniqueDep(deps, seen, { columnId: col.relationColumn, tableId });
        const targetTableId = resolveRelationTargetTable(
          tableId,
          col.relationColumn
        );
        if (!targetTableId) {
          parseErrorsByNode[nodeKey] =
            `Unresolved relation column: ${col.relationColumn}`;
          unresolvedNodes.push(nodeKey);
        } else {
          addUniqueDep(deps, seen, {
            columnId: col.targetColumn,
            tableId: targetTableId,
          });
          if (col.kind === 'rollup' && col.filter?.trim()) {
            extractFormulaDepsInto(
              col.filter,
              targetTableId,
              tableId,
              nodeKey,
              deps,
              seen
            );
          }
        }
      } else if (col.kind === 'formula') {
        extractFormulaDepsInto(
          col.formula,
          tableId,
          tableId,
          nodeKey,
          deps,
          seen
        );
      }

      dependenciesByNode[nodeKey] = deps;
    }
  }

  return {
    backlinksByTable,
    dependenciesByNode,
    parseErrorsByNode,
    primaryDisplayDeps,
    unresolvedNodes,
  };
}

function findCycleAndDepthInfo(
  nodeKeys: readonly string[],
  depsByNode: Readonly<Record<string, readonly RelationalColumnRef[]>>
): Readonly<{
  cycleBlocked: ReadonlySet<string>;
  cycleParticipants: readonly string[];
  depthByNode: ReadonlyMap<string, number>;
  topoOrder: readonly string[];
}> {
  const known = new Set(nodeKeys);
  const adj = new Map<string, string[]>();
  for (const k of nodeKeys) {
    const edges = (depsByNode[k] ?? [])
      .map((d) => relationalNodeKey(d.tableId, d.columnId))
      .filter((target) => known.has(target));
    adj.set(k, edges);
  }

  // Tarjan SCC on dependency graph (edge u -> v means u depends on v).
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycleSet = new Set<string>();

  const strongConnect = (v: string): void => {
    indices.set(v, indexCounter);
    lowlink.set(v, indexCounter);
    indexCounter += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, lowlink.get(w) ?? 0));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, indices.get(w) ?? 0));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        for (const member of scc) cycleSet.add(member);
      } else if (scc.length === 1) {
        const only = scc[0];
        if ((adj.get(only) ?? []).includes(only)) {
          cycleSet.add(only);
        }
      }
    }
  };

  for (const k of nodeKeys) {
    if (!indices.has(k)) strongConnect(k);
  }

  // Kahn topological sort over reverse edges (dep -> dependent) to isolate
  // cycle participants + downstream cycle-blocked nodes and compute depths.
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const k of nodeKeys) {
    inDegree.set(k, 0);
    dependents.set(k, []);
  }
  for (const k of nodeKeys) {
    const uniqueDeps = new Set(adj.get(k));
    inDegree.set(k, uniqueDeps.size);
    for (const dep of uniqueDeps) {
      dependents.get(dep)?.push(k);
    }
  }

  const queue: string[] = [];
  const depthByNode = new Map<string, number>();
  for (const k of nodeKeys) {
    if ((inDegree.get(k) ?? 0) === 0) {
      queue.push(k);
      depthByNode.set(k, 0);
    }
  }

  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    topoOrder.push(cur);
    const curDepth = depthByNode.get(cur) ?? 0;
    for (const next of dependents.get(cur) ?? []) {
      const nextDepth = Math.max(depthByNode.get(next) ?? 0, curDepth + 1);
      depthByNode.set(next, nextDepth);
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  const resolvedSet = new Set(topoOrder);
  const cycleBlocked = new Set<string>();
  for (const k of nodeKeys) {
    if (!resolvedSet.has(k)) cycleBlocked.add(k);
  }

  return {
    cycleBlocked,
    cycleParticipants: [...cycleSet].sort(),
    depthByNode,
    topoOrder,
  };
}

function normalizeLinkCellIds(
  raw: unknown,
  maxLinks: number
): readonly string[] {
  const rawList: string[] = [];
  if (typeof raw === 'string' && raw.trim()) {
    rawList.push(raw.trim());
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        rawList.push(item.trim());
      }
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of rawList) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= maxLinks) break;
    }
  }
  return out;
}

export function evaluateRelationalWorkspace(
  input: RelationalWorkspaceInput,
  options?: RelationalEvaluateOptions
): RelationalEvaluation {
  const maxTables = options?.maxTables ?? MAX_RELATIONAL_TABLES;
  const maxRows = options?.maxRows ?? MAX_RELATIONAL_ROWS;
  const maxLinksPerCell =
    options?.maxLinksPerCell ?? MAX_RELATION_LINKS_PER_CELL;
  const maxDagDepth = options?.maxDagDepth ?? MAX_RELATIONAL_DAG_DEPTH;
  const maxWorkCount = options?.maxWorkCount ?? MAX_RELATIONAL_WORK_COUNT;

  let workCount = 0;
  let budgetExceeded = false;
  const charge = (delta = 1): boolean => {
    workCount += delta;
    if (workCount > maxWorkCount) {
      budgetExceeded = true;
      return false;
    }
    return true;
  };

  if (input.tables.length > maxTables) {
    return {
      budgetExceeded: true,
      cycles: [],
      orphanLinks: [],
      tables: Object.create(null),
      workCount: 0,
    };
  }
  let totalRowCount = 0;
  for (const t of input.tables) totalRowCount += t.rows.length;
  if (totalRowCount > maxRows) {
    return {
      budgetExceeded: true,
      cycles: [],
      orphanLinks: [],
      tables: Object.create(null),
      workCount: 0,
    };
  }

  const depGraph = extractRelationalDependencies(input, options?.limits);
  const tableByKey = new Map<string, RelationalTableInput>();
  const rowIndexByTable = new Map<string, Map<string, number>>();
  const colDefByKey = new Map<string, RelationalColumnDef>();
  const backlinkByKey = new Map<string, RelationalBacklinkMeta>();
  const allNodeKeys: string[] = [];

  for (const table of input.tables) {
    tableByKey.set(table.schema.id, table);
    tableByKey.set(table.schema.id.toLowerCase(), table);
    tableByKey.set(table.schema.name.trim().toLowerCase(), table);
    const idxMap = new Map<string, number>();
    for (let i = 0; i < table.rows.length; i += 1) {
      idxMap.set(table.rows[i].id, i);
    }
    rowIndexByTable.set(table.schema.id, idxMap);
    for (const col of table.schema.columns) {
      const k = relationalNodeKey(table.schema.id, col.id);
      colDefByKey.set(k, col);
      allNodeKeys.push(k);
    }
    for (const bl of depGraph.backlinksByTable[table.schema.id] ?? []) {
      const k = relationalNodeKey(table.schema.id, bl.columnId);
      backlinkByKey.set(k, bl);
      allNodeKeys.push(k);
    }
  }

  const namedRangesByLower = new Map<string, RelationalNamedRange>();
  if (input.namedRanges) {
    for (const [k, v] of Object.entries(input.namedRanges)) {
      namedRangesByLower.set(k.toLowerCase(), v);
    }
  }

  // Mutable per-table row state initialized with scalar values, links, and back-links.
  const valuesByTable = new Map<string, Array<Record<string, FormulaScalar>>>();
  const linksByTable = new Map<
    string,
    Array<Record<string, readonly string[]>>
  >();
  const backlinksStateByTable = new Map<
    string,
    Array<Record<string, string[]>>
  >();
  const orphanLinks: RelationalOrphanLink[] = [];

  for (const table of input.tables) {
    const valRows: Array<Record<string, FormulaScalar>> = [];
    const linkRows: Array<Record<string, readonly string[]>> = [];
    const blRows: Array<Record<string, string[]>> = [];
    const blCols = depGraph.backlinksByTable[table.schema.id] ?? [];

    for (const row of table.rows) {
      const rowVals: Record<string, FormulaScalar> = Object.create(null);
      const rowLinks: Record<string, readonly string[]> = Object.create(null);
      const rowBl: Record<string, string[]> = Object.create(null);
      for (const bl of blCols) rowBl[bl.columnId] = [];

      if (charge()) {
        for (const col of table.schema.columns) {
          if (!charge()) break;
          if (
            col.kind === 'text' ||
            col.kind === 'number' ||
            col.kind === 'boolean' ||
            col.kind === 'date' ||
            col.kind === 'select'
          ) {
            const raw = Object.hasOwn(row.cells, col.id)
              ? row.cells[col.id]
              : null;
            rowVals[col.id] = normalizeCanonicalScalar(raw);
          }
        }
      }
      valRows.push(rowVals);
      linkRows.push(rowLinks);
      blRows.push(rowBl);
    }
    valuesByTable.set(table.schema.id, valRows);
    linksByTable.set(table.schema.id, linkRows);
    backlinksStateByTable.set(table.schema.id, blRows);
  }

  // Phase 0: Materialize typed relation links and two-way back-links.
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const linkRows = linksByTable.get(table.schema.id);
    if (!valRows || !linkRows) continue;
    for (const col of table.schema.columns) {
      if (col.kind !== 'relation') continue;
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      const targetId = targetTable?.schema.id ?? col.targetTable;
      const targetRowIdx = rowIndexByTable.get(targetId);
      const targetBlRows = backlinksStateByTable.get(targetId);
      const backlinkId = resolveBacklinkColumnId(table.schema.id, col);

      for (let rIdx = 0; rIdx < table.rows.length; rIdx += 1) {
        if (!charge()) break;
        const row = table.rows[rIdx];
        const rawCell = Object.hasOwn(row.cells, col.id)
          ? row.cells[col.id]
          : null;
        const ids = normalizeLinkCellIds(
          rawCell,
          col.multiple === false ? 1 : maxLinksPerCell
        );
        const validIds: string[] = [];
        for (const targetRowId of ids) {
          if (!charge()) break;
          const tIdx = targetRowIdx?.get(targetRowId);
          if (tIdx === undefined) {
            orphanLinks.push({
              columnId: col.id,
              rowId: row.id,
              tableId: table.schema.id,
              targetRowId,
              targetTableId: targetId,
            });
            continue;
          }
          validIds.push(targetRowId);
          if (backlinkId && targetBlRows) {
            const list = targetBlRows[tIdx][backlinkId];
            if (
              list &&
              list.length < maxLinksPerCell &&
              !list.includes(row.id)
            ) {
              list.push(row.id);
            }
          }
        }
        linkRows[rIdx][col.id] = validIds;
        valRows[rIdx][col.id] =
          col.multiple === false ? (validIds[0] ?? null) : validIds;
      }
    }
  }

  // Copy synthesized back-link arrays into row values so formulas/lookups can read them.
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const blRows = backlinksStateByTable.get(table.schema.id);
    if (!valRows || !blRows) continue;
    const blCols = depGraph.backlinksByTable[table.schema.id] ?? [];
    for (let rIdx = 0; rIdx < table.rows.length; rIdx += 1) {
      for (const bl of blCols) {
        valRows[rIdx][bl.columnId] = [...(blRows[rIdx][bl.columnId] ?? [])];
      }
    }
  }

  // Phase 1: Column-level Tarjan SCC + Kahn topological sort.
  const { cycleBlocked, cycleParticipants, depthByNode, topoOrder } =
    findCycleAndDepthInfo(allNodeKeys, depGraph.dependenciesByNode);

  for (const blockedKey of cycleBlocked) {
    const dot = blockedKey.indexOf('.');
    const tableId = blockedKey.slice(0, dot);
    const colId = blockedKey.slice(dot + 1);
    const valRows = valuesByTable.get(tableId);
    if (!valRows) continue;
    for (const rowVals of valRows) {
      rowVals[colId] = { error: '#CYCLE!' };
    }
  }

  const resolveLinkedRowIndices = (
    tableId: string,
    rowIdx: number,
    relationColId: string
  ): Readonly<{ indices: readonly number[]; targetTableId: string }> | null => {
    const colKey = relationalNodeKey(tableId, relationColId);
    const col = colDefByKey.get(colKey);
    if (col?.kind === 'relation') {
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      if (!targetTable) return null;
      const targetIdxMap = rowIndexByTable.get(targetTable.schema.id);
      if (!targetIdxMap) return null;
      const linkIds =
        linksByTable.get(tableId)?.[rowIdx]?.[relationColId] ?? [];
      const indices: number[] = [];
      for (const id of linkIds) {
        const idx = targetIdxMap.get(id);
        if (idx !== undefined) indices.push(idx);
      }
      return { indices, targetTableId: targetTable.schema.id };
    }
    const bl = backlinkByKey.get(colKey);
    if (bl) {
      const sourceIdxMap = rowIndexByTable.get(bl.sourceTableId);
      if (!sourceIdxMap) return null;
      const linkIds =
        backlinksStateByTable.get(tableId)?.[rowIdx]?.[relationColId] ?? [];
      const indices: number[] = [];
      for (const id of linkIds) {
        const idx = sourceIdxMap.get(id);
        if (idx !== undefined) indices.push(idx);
      }
      return { indices, targetTableId: bl.sourceTableId };
    }
    return null;
  };

  const evaluateRollupAgg = (
    agg: RollupAggKind,
    values: readonly FormulaScalar[]
  ): FormulaScalar => {
    for (const item of values) {
      if (!charge()) return { error: '#BUDGET!' };
      if (isFormulaError(item)) return item;
    }
    if (agg === 'list') {
      const nonEmpty = values.filter((v) => v !== null && v !== '');
      return nonEmpty.slice(0, maxLinksPerCell);
    }
    if (agg === 'unique') {
      const seen = new Set<string>();
      const out: FormulaScalar[] = [];
      for (const item of values) {
        if (item === null || item === '') continue;
        const key = scalarTypeTagKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
          if (out.length >= maxLinksPerCell) break;
        }
      }
      return out;
    }
    if (agg === 'count') {
      let count = 0;
      for (const item of values) {
        if (item !== null && item !== '') count += 1;
      }
      return { kind: 'decimal', value: String(count) };
    }
    const nums: bigint[] = [];
    for (const item of values) {
      if (item === null || item === '') continue;
      const s = scalarToScaled(item);
      if (s !== null) nums.push(s);
    }
    if (nums.length === 0) {
      return agg === 'sum' ? { kind: 'decimal', value: '0' } : null;
    }
    try {
      if (agg === 'sum') {
        let total = BigInt(0);
        for (const n of nums) total = addScaled(total, n);
        return { kind: 'decimal', value: formatScaledDecimal(total) };
      }
      if (agg === 'avg') {
        let total = BigInt(0);
        for (const n of nums) total = addScaled(total, n);
        const avg = divScaled(total, BigInt(nums.length) * SCALE_FACTOR);
        return avg === null
          ? { error: '#DIV/0!' }
          : { kind: 'decimal', value: formatScaledDecimal(avg) };
      }
      if (agg === 'min') {
        let best = nums[0];
        for (let i = 1; i < nums.length; i += 1) {
          if (nums[i] < best) best = nums[i];
        }
        return { kind: 'decimal', value: formatScaledDecimal(best) };
      }
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] > best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    } catch (error) {
      if (error instanceof BudgetError) {
        budgetExceeded = true;
        return { error: '#BUDGET!' };
      }
      throw error;
    }
  };

  const getTableColumnVector = (
    targetTableId: string,
    colId: string
  ): readonly FormulaScalar[] | FormulaErrorValue => {
    const targetVals = valuesByTable.get(targetTableId);
    if (!targetVals) return { error: '#REF!' };
    const colKey = relationalNodeKey(targetTableId, colId);
    if (!colDefByKey.has(colKey) && !backlinkByKey.has(colKey)) {
      return { error: '#NAME?' };
    }
    const out: FormulaScalar[] = [];
    for (const rowVals of targetVals) {
      if (!charge()) return { error: '#BUDGET!' };
      out.push(Object.hasOwn(rowVals, colId) ? (rowVals[colId] ?? null) : null);
    }
    return out;
  };

  // Phase 2: Evaluate computed columns in topological order.
  for (const nodeKey of topoOrder) {
    const col = colDefByKey.get(nodeKey);
    if (
      !col ||
      col.kind === 'text' ||
      col.kind === 'number' ||
      col.kind === 'boolean' ||
      col.kind === 'date' ||
      col.kind === 'select' ||
      col.kind === 'relation'
    ) {
      continue;
    }
    const dot = nodeKey.indexOf('.');
    const tableId = nodeKey.slice(0, dot);
    const valRows = valuesByTable.get(tableId);
    if (!valRows) continue;
    const depth = depthByNode.get(nodeKey) ?? 0;

    if (depth > maxDagDepth) {
      budgetExceeded = true;
      for (const rowVals of valRows) {
        rowVals[col.id] = { error: '#BUDGET!' };
      }
      continue;
    }

    if (depGraph.parseErrorsByNode[nodeKey]) {
      for (const rowVals of valRows) {
        rowVals[col.id] = { error: '#VALUE!' };
      }
      continue;
    }

    if (col.kind === 'lookup' || col.kind === 'rollup') {
      const relationCol = colDefByKey.get(
        relationalNodeKey(tableId, col.relationColumn)
      );
      const isSingleRelation =
        relationCol?.kind === 'relation' && relationCol.multiple === false;
      const parsedFilter =
        col.kind === 'rollup' && col.filter?.trim()
          ? parseFormula(col.filter, options?.limits)
          : null;

      for (let rIdx = 0; rIdx < valRows.length; rIdx += 1) {
        if (!charge()) {
          valRows[rIdx][col.id] = { error: '#BUDGET!' };
          continue;
        }
        const linked = resolveLinkedRowIndices(
          tableId,
          rIdx,
          col.relationColumn
        );
        if (!linked) {
          valRows[rIdx][col.id] = { error: '#REF!' };
          continue;
        }
        const targetVals = valuesByTable.get(linked.targetTableId);
        const targetTableMeta = tableByKey.get(linked.targetTableId);
        const targetHasCol = Boolean(
          targetTableMeta &&
          (targetTableMeta.schema.columns.some(
            (c) => c.id === col.targetColumn
          ) ||
            (depGraph.backlinksByTable[linked.targetTableId] ?? []).some(
              (b) => b.columnId === col.targetColumn
            ))
        );
        if (!targetVals || !targetHasCol) {
          valRows[rIdx][col.id] = { error: '#REF!' };
          continue;
        }
        const collected: FormulaScalar[] = [];
        let filterErr: FormulaErrorValue | null = null;

        for (const tIdx of linked.indices) {
          if (!charge()) {
            filterErr = { error: '#BUDGET!' };
            break;
          }
          const tRowVals = targetVals[tIdx];
          if (parsedFilter) {
            if (!parsedFilter.ok) {
              filterErr = { error: parsedFilter.error };
              break;
            }
            const remaining = Math.max(1, maxWorkCount - workCount);
            const fRes = evaluateFormulaAst(
              parsedFilter.ast,
              {
                resolveField: (fieldName, fieldOpts) => {
                  const nr = namedRangesByLower.get(fieldName.toLowerCase());
                  if (nr) {
                    const t =
                      tableByKey.get(nr.table) ??
                      tableByKey.get(nr.table.toLowerCase());
                    return t
                      ? getTableColumnVector(t.schema.id, nr.ref)
                      : { error: '#REF!' };
                  }
                  if (fieldOpts?.inAggregate) {
                    return getTableColumnVector(
                      linked.targetTableId,
                      fieldName
                    );
                  }
                  return Object.hasOwn(tRowVals, fieldName)
                    ? (tRowVals[fieldName] ?? null)
                    : null;
                },
                resolveSheetRef: (sheet, ref) => {
                  const t =
                    tableByKey.get(sheet) ??
                    tableByKey.get(sheet.toLowerCase());
                  return t
                    ? getTableColumnVector(t.schema.id, ref)
                    : { error: '#REF!' };
                },
                resolveThis: (path) => {
                  const key =
                    path[0] === 'properties' && path[1] ? path[1] : path[0];
                  if (!key) return null;
                  return Object.hasOwn(valRows[rIdx], key)
                    ? (valRows[rIdx][key] ?? null)
                    : null;
                },
              },
              { ...options?.limits, maxSteps: remaining }
            );
            workCount += fRes.steps;
            if (workCount > maxWorkCount) {
              budgetExceeded = true;
              filterErr = { error: '#BUDGET!' };
              break;
            }
            if (isFormulaError(fRes.value)) {
              filterErr = fRes.value;
              break;
            }
            if (!toBoolean(fRes.value)) continue;
          }

          const rawTarget = Object.hasOwn(tRowVals, col.targetColumn)
            ? (tRowVals[col.targetColumn] ?? null)
            : null;
          if (Array.isArray(rawTarget)) {
            for (const item of rawTarget) {
              if (!charge()) {
                filterErr = { error: '#BUDGET!' };
                break;
              }
              if (collected.length >= maxLinksPerCell) {
                budgetExceeded = true;
                filterErr = { error: '#BUDGET!' };
                break;
              }
              collected.push(item);
            }
            if (filterErr) break;
          } else {
            if (collected.length >= maxLinksPerCell) {
              budgetExceeded = true;
              filterErr = { error: '#BUDGET!' };
              break;
            }
            collected.push(rawTarget);
          }
        }

        if (filterErr) {
          valRows[rIdx][col.id] = filterErr;
        } else if (col.kind === 'lookup') {
          valRows[rIdx][col.id] = isSingleRelation
            ? (collected[0] ?? null)
            : collected;
        } else {
          valRows[rIdx][col.id] = evaluateRollupAgg(col.agg, collected);
        }
      }
      continue;
    }

    if (col.kind === 'formula') {
      const parsed = parseFormula(col.formula, options?.limits);
      for (const rowVals of valRows) {
        if (!parsed.ok) {
          rowVals[col.id] = { error: parsed.error };
          if (parsed.error === '#BUDGET!') budgetExceeded = true;
          continue;
        }
        if (!charge()) {
          rowVals[col.id] = { error: '#BUDGET!' };
          continue;
        }
        const remaining = Math.max(1, maxWorkCount - workCount);
        const res = evaluateFormulaAst(
          parsed.ast,
          {
            resolveField: (fieldName, fieldOpts) => {
              const nr = namedRangesByLower.get(fieldName.toLowerCase());
              if (nr) {
                const t =
                  tableByKey.get(nr.table) ??
                  tableByKey.get(nr.table.toLowerCase());
                return t
                  ? getTableColumnVector(t.schema.id, nr.ref)
                  : { error: '#REF!' };
              }
              if (fieldOpts?.inAggregate) {
                return getTableColumnVector(tableId, fieldName);
              }
              return Object.hasOwn(rowVals, fieldName)
                ? (rowVals[fieldName] ?? null)
                : { error: '#NAME?' };
            },
            resolveSheetRef: (sheet, ref) => {
              const t =
                tableByKey.get(sheet) ?? tableByKey.get(sheet.toLowerCase());
              return t
                ? getTableColumnVector(t.schema.id, ref)
                : { error: '#REF!' };
            },
            resolveThis: (path) => {
              const key =
                path[0] === 'properties' && path[1] ? path[1] : path[0];
              if (!key) return null;
              return Object.hasOwn(rowVals, key)
                ? (rowVals[key] ?? null)
                : null;
            },
          },
          { ...options?.limits, maxSteps: remaining }
        );
        workCount += res.steps;
        if (workCount > maxWorkCount) {
          budgetExceeded = true;
          rowVals[col.id] = { error: '#BUDGET!' };
        } else {
          rowVals[col.id] = res.value;
        }
      }
    }
  }

  const tablesOut: Record<string, RelationalTableEvaluation> =
    Object.create(null);
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const linkRows = linksByTable.get(table.schema.id);
    const blRows = backlinksStateByTable.get(table.schema.id);
    if (!valRows || !linkRows || !blRows) continue;
    const rowsOut: RelationalEvaluatedRow[] = table.rows.map((row, rIdx) => {
      const cleanValues: Record<string, FormulaScalar> = Object.create(null);
      for (const [k, v] of Object.entries(valRows[rIdx])) cleanValues[k] = v;
      const cleanLinks: Record<string, readonly string[]> = Object.create(null);
      for (const [k, v] of Object.entries(linkRows[rIdx])) cleanLinks[k] = v;
      const cleanBl: Record<string, readonly string[]> = Object.create(null);
      for (const [k, v] of Object.entries(blRows[rIdx])) cleanBl[k] = [...v];
      return {
        backlinks: cleanBl,
        id: row.id,
        links: cleanLinks,
        values: cleanValues,
      };
    });
    tablesOut[table.schema.id] = {
      backlinkColumns: depGraph.backlinksByTable[table.schema.id] ?? [],
      columns: table.schema.columns,
      id: table.schema.id,
      name: table.schema.name,
      ...(table.schema.primaryColumn
        ? { primaryColumn: table.schema.primaryColumn }
        : {}),
      rows: rowsOut,
    };
  }

  return {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cycles: cycleParticipants,
    orphanLinks,
    tables: tablesOut,
    workCount,
  };
}

// --- Multi-Sheet Workbook Evaluator ---

export function isValidWorkbookInput(value: unknown): value is WorkbookInput {
  if (!isPlainObj(value) || !Array.isArray(value.sheets)) return false;
  if (value.sheets.length === 0 || value.sheets.length > MAX_WORKBOOK_SHEETS) {
    return false;
  }
  const seenIdsLower = new Set<string>();
  const seenKeysLower = new Map<string, string>();
  for (const sheet of value.sheets) {
    if (!isPlainObj(sheet)) return false;
    if (!isValidRelationalIdentifier(sheet.id)) return false;
    if (
      typeof sheet.name !== 'string' ||
      !sheet.name.trim() ||
      isBlockedPropertyKey(sheet.name.trim())
    ) {
      return false;
    }
    const idLower = sheet.id.toLowerCase();
    const nameLower = sheet.name.trim().toLowerCase();
    if (
      seenIdsLower.has(idLower) ||
      (seenKeysLower.has(idLower) && seenKeysLower.get(idLower) !== sheet.id) ||
      (seenKeysLower.has(nameLower) &&
        seenKeysLower.get(nameLower) !== sheet.id)
    ) {
      return false;
    }
    seenIdsLower.add(idLower);
    seenKeysLower.set(idLower, sheet.id);
    seenKeysLower.set(nameLower, sheet.id);
    if (sheet.headerRow !== undefined && typeof sheet.headerRow !== 'boolean') {
      return false;
    }
    if (sheet.aliases !== undefined) {
      if (
        !Array.isArray(sheet.aliases) ||
        !sheet.aliases.every(
          (a) =>
            typeof a === 'string' &&
            a.trim().length > 0 &&
            !isBlockedPropertyKey(a.trim())
        )
      ) {
        return false;
      }
      for (const alias of sheet.aliases) {
        const aliasLower = alias.trim().toLowerCase();
        if (
          seenKeysLower.has(aliasLower) &&
          seenKeysLower.get(aliasLower) !== sheet.id
        ) {
          return false;
        }
        seenKeysLower.set(aliasLower, sheet.id);
      }
    }
    if (!isValidLedgerTableNode(sheet.table)) return false;
  }
  if (value.namedRanges !== undefined) {
    if (!isPlainObj(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        !isPlainObj(v) ||
        typeof v.sheet !== 'string' ||
        !v.sheet.trim() ||
        isBlockedPropertyKey(v.sheet.trim()) ||
        typeof v.ref !== 'string' ||
        !v.ref.trim() ||
        isBlockedPropertyKey(v.ref.trim())
      ) {
        return false;
      }
    }
  }
  return true;
}

type PreparedWorkbookSheet = Readonly<{
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  evaluatedByCoord: Map<string, LedgerCellResult>;
  evaluatedByRef: Map<string, LedgerCellResult>;
  excludedRowIndices: ReadonlySet<number>;
  hasHeaderRow: boolean;
  id: string;
  name: string;
  parsedAstByRef: Map<string, FormulaParseResult>;
  rawByCoord: Map<string, RawGridCell>;
  rawByRef: Map<string, RawGridCell>;
  rawGrid: ReadonlyArray<readonly RawGridCell[]>;
  rowCount: number;
  rowIds: readonly string[];
  slugToCol: Map<string, number>;
}>;

/**
 * Evaluates a multi-sheet Plate workbook (`sheets[]` + `namedRanges`) with one
 * unified cross-sheet cell evaluator, global `${sheetId}:${cellRef}` cycle
 * detection, shared work-count and eval-depth budgets, and 2D positional matrix
 * resolution for `XLOOKUP`, `INDEX`, `MATCH`, `SUMIF`, `COUNTIF`, and `PMT`.
 * Never reads or writes the single-table `LEDGER_EVAL_CACHE`.
 */
export function evaluateWorkbook(
  input: WorkbookInput,
  options?: WorkbookEvaluateOptions
): WorkbookEvaluation {
  const maxSheets = options?.maxSheets ?? MAX_WORKBOOK_SHEETS;
  const maxCells = options?.maxCells ?? MAX_WORKBOOK_CELLS;
  const maxEvalDepth = options?.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH;
  const authoredMode = options?.authoredMode ?? 'accepted';
  const namedRangesOut: Record<string, WorkbookNamedRange> =
    Object.create(null);
  const namedRangesByLower = new Map<string, WorkbookNamedRange>();
  if (input.namedRanges) {
    for (const [k, v] of Object.entries(input.namedRanges)) {
      if (!isBlockedPropertyKey(k)) {
        namedRangesOut[k] = v;
        namedRangesByLower.set(k.toLowerCase(), v);
      }
    }
  }

  if (input.sheets.length > maxSheets) {
    return {
      budgetExceeded: true,
      cycles: [],
      namedRanges: namedRangesOut,
      sheets: Object.create(null),
      workCount: 0,
    };
  }

  const preparedSheets: PreparedWorkbookSheet[] = [];
  const sheetByKey = new Map<string, PreparedWorkbookSheet>();
  let totalRawCells = 0;
  let totalOccupiedCells = 0;
  let workCount = 0;
  let budgetExceeded = false;
  const textBudget = { depthExceeded: false };

  for (let sIdx = 0; sIdx < input.sheets.length; sIdx += 1) {
    const sheetInput = input.sheets[sIdx];
    const rawRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : [];
    if (rawRows.length > MAX_LEDGER_ROWS) {
      budgetExceeded = true;
      break;
    }

    const occupied = new Set<string>();
    const rawGrid: RawGridCell[][] = [];
    const rawByCoord = new Map<string, RawGridCell>();
    const rawByRef = new Map<string, RawGridCell>();
    const rowIds: string[] = [];
    const excludedRowIndices = new Set<number>();
    let maxCol = 0;

    for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
      const rowNode = rawRows[rowIndex] as LedgerTableNodeLike | undefined;
      rowIds.push(
        typeof rowNode?.id === 'string' && rowNode.id.trim()
          ? rowNode.id.trim()
          : `row-${rowIndex}`
      );
      if (isAuthoredRowExcluded(rowNode, authoredMode)) {
        excludedRowIndices.add(rowIndex);
      }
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
        const colSpan = Math.max(
          1,
          Math.min(64, Math.trunc(cell.colSpan ?? 1))
        );
        const rowSpan = Math.max(
          1,
          Math.min(64, Math.trunc(cell.rowSpan ?? 1))
        );
        totalOccupiedCells += colSpan * rowSpan;
        if (
          colCursor + colSpan > MAX_LEDGER_COLS ||
          totalOccupiedCells > maxCells
        ) {
          budgetExceeded = true;
          break;
        }
        const rawText = extractNodeText(
          cell,
          authoredMode,
          0,
          textBudget
        ).trim();
        if (textBudget.depthExceeded) {
          budgetExceeded = true;
          break;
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
      if (budgetExceeded) break;
      rawGrid.push(placedRow);
    }
    if (budgetExceeded) break;

    const firstRow = rawGrid[0] ?? [];
    const hasHeaderRow =
      sheetInput.headerRow ?? firstRow.some((cell) => cell.isHeader);
    const columnHeaders: string[] = [];
    const columnSlugs: string[] = [];
    const slugToCol = new Map<string, number>();

    for (let c = 0; c < maxCol; c += 1) {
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

    const prepared: PreparedWorkbookSheet = {
      colCount: maxCol,
      columnHeaders,
      columnSlugs,
      evaluatedByCoord: new Map(),
      evaluatedByRef: new Map(),
      excludedRowIndices,
      hasHeaderRow,
      id: sheetInput.id,
      name: sheetInput.name,
      parsedAstByRef: new Map(),
      rawByCoord,
      rawByRef,
      rawGrid,
      rowCount: rawRows.length,
      rowIds,
      slugToCol,
    };
    preparedSheets.push(prepared);
    sheetByKey.set(sheetInput.id.toLowerCase(), prepared);
    sheetByKey.set(sheetInput.name.trim().toLowerCase(), prepared);
    const slugName = slugifyColumnHeader(sheetInput.name, sIdx);
    if (!sheetByKey.has(slugName)) {
      sheetByKey.set(slugName, prepared);
    }
    for (const alias of sheetInput.aliases ?? []) {
      const key = alias.trim().toLowerCase();
      if (key && !sheetByKey.has(key)) sheetByKey.set(key, prepared);
    }
  }

  if (budgetExceeded) {
    return {
      budgetExceeded: true,
      cycles: [],
      namedRanges: namedRangesOut,
      sheets: Object.create(null),
      workCount,
    };
  }

  const maxSteps =
    options?.maxSteps ??
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(300_000, totalRawCells * 64));
  const visiting = new Set<string>();
  const cycleRefs = new Set<string>();

  const parseSheetCell = (
    sheet: PreparedWorkbookSheet,
    cell: RawGridCell
  ): FormulaParseResult | null => {
    if (!cell.rawText.startsWith('=')) return null;
    const existing = sheet.parsedAstByRef.get(cell.ref);
    if (existing) return existing;
    const parsed = parseFormula(cell.rawText, options?.limits);
    sheet.parsedAstByRef.set(cell.ref, parsed);
    return parsed;
  };

  const buildRangeMatrix = (
    sheet: PreparedWorkbookSheet,
    from: string,
    to: string,
    depth: number
  ): FormulaErrorValue | FormulaMatrixValue => {
    const start = parseCellRefCoords(from);
    const end = parseCellRefCoords(to);
    if (!start || !end) return { error: '#REF!' };
    const minR = Math.min(start.row, end.row);
    const maxR = Math.max(start.row, end.row);
    const minC = Math.min(start.col, end.col);
    const maxC = Math.max(start.col, end.col);
    const rCount = maxR - minR + 1;
    const cCount = maxC - minC + 1;
    if (rCount <= 0 || cCount <= 0) return { error: '#REF!' };
    if (workCount + rCount * cCount > maxSteps) {
      budgetExceeded = true;
      workCount = maxSteps;
      return { error: '#BUDGET!' };
    }
    const matrixRows: FormulaScalar[][] = [];
    for (let r = minR; r <= maxR; r += 1) {
      const rowArr: FormulaScalar[] = [];
      for (let c = minC; c <= maxC; c += 1) {
        workCount += 1;
        if (workCount > maxSteps) {
          budgetExceeded = true;
          return { error: '#BUDGET!' };
        }
        const target = sheet.rawByCoord.get(`${r}:${c}`);
        rowArr.push(target ? evalCell(sheet, target, depth + 1).value : null);
      }
      matrixRows.push(rowArr);
    }
    return {
      colCount: cCount,
      kind: 'matrix',
      rowCount: rCount,
      rows: matrixRows,
    };
  };

  const buildFlatRange = (
    sheet: PreparedWorkbookSheet,
    from: string,
    to: string,
    depth: number
  ): readonly FormulaScalar[] => {
    const start = parseCellRefCoords(from);
    const end = parseCellRefCoords(to);
    if (!start || !end) return [{ error: '#REF!' }];
    const minR = Math.max(0, Math.min(start.row, end.row));
    const maxR = Math.min(sheet.rowCount - 1, Math.max(start.row, end.row));
    const minC = Math.max(0, Math.min(start.col, end.col));
    const maxC = Math.min(sheet.colCount - 1, Math.max(start.col, end.col));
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
        const target = sheet.rawByCoord.get(`${r}:${c}`);
        if (!target || seenRefs.has(target.ref)) continue;
        seenRefs.add(target.ref);
        out.push(evalCell(sheet, target, depth + 1).value);
      }
    }
    return out;
  };

  const buildColumnVector = (
    sheet: PreparedWorkbookSheet,
    targetCol: number,
    callerSheetId: string,
    callerCell: RawGridCell,
    depth: number,
    positional: boolean
  ): FormulaErrorValue | FormulaMatrixValue | readonly FormulaScalar[] => {
    const startRow = sheet.hasHeaderRow ? 1 : 0;
    const targetSlug = sheet.columnSlugs[targetCol] ?? `col_${targetCol + 1}`;
    const vals: FormulaScalar[] = [];
    for (let r = startRow; r < sheet.rowCount; r += 1) {
      workCount += 1;
      if (workCount > maxSteps) {
        budgetExceeded = true;
        return { error: '#BUDGET!' };
      }
      if (
        !positional &&
        (sheet.excludedRowIndices.has(r) ||
          (sheet.id === callerSheetId &&
            r === callerCell.row &&
            targetCol === callerCell.col))
      ) {
        continue;
      }
      const candidate = sheet.rawByCoord.get(`${r}:${targetCol}`);
      if (!candidate) {
        if (positional) vals.push(null);
        continue;
      }
      if (!positional) {
        if (candidate.row !== r) continue;
        const candAst = parseSheetCell(sheet, candidate);
        if (
          candAst?.ok &&
          isColumnTotalFormulaForColumn(candAst.ast, targetCol, targetSlug, r)
        ) {
          continue;
        }
      }
      vals.push(evalCell(sheet, candidate, depth + 1).value);
    }
    if (positional) {
      return {
        colCount: 1,
        kind: 'matrix',
        rowCount: vals.length,
        rows: vals.map((v) => [v]),
      };
    }
    return vals;
  };

  const resolveSheetTargetRef = (
    targetSheet: PreparedWorkbookSheet,
    ref: string,
    callerSheetId: string,
    callerCell: RawGridCell,
    depth: number,
    opts?: Readonly<{
      inAggregate?: boolean;
      mode?: 'aggregate' | 'matrix' | 'scalar' | 'vector';
      to?: string;
    }>
  ): FormulaMatrixValue | FormulaScalar => {
    const mode = opts?.mode ?? (opts?.inAggregate ? 'aggregate' : 'scalar');
    if (opts?.to) {
      if (mode === 'matrix' || mode === 'vector') {
        return buildRangeMatrix(targetSheet, ref, opts.to, depth);
      }
      return buildFlatRange(targetSheet, ref, opts.to, depth);
    }
    if (ref.includes(':')) {
      const [fromRaw, toRaw] = ref.split(':');
      const from = normalizeCellRef(fromRaw ?? '');
      const to = normalizeCellRef(toRaw ?? '');
      if (!from || !to) return { error: '#REF!' };
      if (mode === 'matrix' || mode === 'vector') {
        return buildRangeMatrix(targetSheet, from, to, depth);
      }
      return buildFlatRange(targetSheet, from, to, depth);
    }

    const colIdx = targetSheet.slugToCol.get(ref.toLowerCase());
    if (colIdx !== undefined) {
      if (mode !== 'scalar') {
        return buildColumnVector(
          targetSheet,
          colIdx,
          callerSheetId,
          callerCell,
          depth,
          mode === 'matrix' || mode === 'vector'
        );
      }
      const sameRow = targetSheet.rawByCoord.get(`${callerCell.row}:${colIdx}`);
      return sameRow ? evalCell(targetSheet, sameRow, depth + 1).value : null;
    }

    const normalizedCell = normalizeCellRef(ref);
    if (normalizedCell) {
      const direct = targetSheet.rawByRef.get(normalizedCell);
      if (direct) return evalCell(targetSheet, direct, depth + 1).value;
      const coords = parseCellRefCoords(normalizedCell);
      const spanned = coords
        ? targetSheet.rawByCoord.get(`${coords.row}:${coords.col}`)
        : undefined;
      return spanned
        ? evalCell(targetSheet, spanned, depth + 1).value
        : { error: '#REF!' };
    }
    return { error: '#NAME?' };
  };

  const evalCell = (
    sheet: PreparedWorkbookSheet,
    cell: RawGridCell,
    depth = 0
  ): LedgerCellResult => {
    const cached = sheet.evaluatedByRef.get(cell.ref);
    if (cached) return cached;

    if (!cell.rawText.startsWith('=')) {
      const isLeadingZeroId = /^0\d+$/.test(cell.rawText);
      const cleanedNum = isLeadingZeroId
        ? null
        : cleanDisplayDecimalString(cell.rawText);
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
      sheet.evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (depth > maxEvalDepth) {
      budgetExceeded = true;
      return {
        col: cell.col,
        colSpan: cell.colSpan,
        display: '#BUDGET!',
        error: '#BUDGET!',
        formula: cell.rawText,
        isFormula: true,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value: { error: '#BUDGET!' },
      };
    }

    const globalKey = `${sheet.id}:${cell.ref}`;
    if (visiting.has(globalKey)) {
      let inCycle = false;
      for (const vKey of visiting) {
        if (vKey === globalKey) inCycle = true;
        if (inCycle) cycleRefs.add(vKey);
      }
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

    visiting.add(globalKey);
    const parsed = parseSheetCell(sheet, cell);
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
      const evalRes = evaluateFormulaAst(
        parsed.ast,
        {
          maxEvalDepth: Math.max(1, maxEvalDepth - depth),
          resolveCell: (ref) => {
            const target = sheet.rawByRef.get(ref);
            if (target) return evalCell(sheet, target, depth + 1).value;
            const coords = parseCellRefCoords(ref);
            const spanned = coords
              ? sheet.rawByCoord.get(`${coords.row}:${coords.col}`)
              : undefined;
            return spanned
              ? evalCell(sheet, spanned, depth + 1).value
              : { error: '#REF!' };
          },
          resolveField: (name, fieldOpts) => {
            const nr = namedRangesByLower.get(name.toLowerCase());
            if (nr) {
              const targetSheet = sheetByKey.get(nr.sheet.trim().toLowerCase());
              if (!targetSheet) return { error: '#REF!' };
              return resolveSheetTargetRef(
                targetSheet,
                nr.ref,
                sheet.id,
                cell,
                depth,
                fieldOpts
              );
            }
            return resolveSheetTargetRef(
              sheet,
              name,
              sheet.id,
              cell,
              depth,
              fieldOpts
            );
          },
          resolveRange: (from, to) => buildFlatRange(sheet, from, to, depth),
          resolveRangeMatrix: (from, to) =>
            buildRangeMatrix(sheet, from, to, depth),
          resolveSheetRef: (targetSheetName, ref, sheetOpts) => {
            const targetSheet = sheetByKey.get(
              targetSheetName.trim().toLowerCase()
            );
            if (!targetSheet) return { error: '#REF!' };
            return resolveSheetTargetRef(
              targetSheet,
              ref,
              sheet.id,
              cell,
              depth,
              sheetOpts
            );
          },
        },
        { ...options?.limits, maxSteps: remainingSteps }
      );
      workCount += evalRes.steps;
      if (
        workCount > maxSteps ||
        (isFormulaError(evalRes.value) && evalRes.value.error === '#BUDGET!')
      ) {
        budgetExceeded = true;
      }
      evalValue = evalRes.value;
    }

    visiting.delete(globalKey);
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
    sheet.evaluatedByRef.set(cell.ref, result);
    return result;
  };

  // Iterative post-order pre-evaluation across sheets so deep same-sheet or
  // cross-sheet reverse chains evaluate bottom-up in O(1) JS stack depth.
  {
    const preVisited = new Set<string>();
    const preStack: Array<{
      cell: RawGridCell;
      expanded: boolean;
      sheet: PreparedWorkbookSheet;
    }> = [];
    for (const sheet of preparedSheets) {
      for (const rawRow of sheet.rawGrid) {
        for (const rawCell of rawRow) {
          const gKey = `${sheet.id}:${rawCell.ref}`;
          if (!rawCell.rawText.startsWith('=') || preVisited.has(gKey)) {
            continue;
          }
          preStack.push({ cell: rawCell, expanded: false, sheet });
          while (preStack.length > 0) {
            const frame = preStack.pop();
            if (!frame) break;
            const fKey = `${frame.sheet.id}:${frame.cell.ref}`;
            if (frame.expanded) {
              evalCell(frame.sheet, frame.cell, 0);
              continue;
            }
            if (preVisited.has(fKey)) continue;
            preVisited.add(fKey);
            preStack.push({
              cell: frame.cell,
              expanded: true,
              sheet: frame.sheet,
            });
            const parsed = parseSheetCell(frame.sheet, frame.cell);
            if (parsed?.ok) {
              for (const dep of extractFormulaDependencies(parsed.ast)) {
                let targetSheet: PreparedWorkbookSheet | undefined;
                let depCell: RawGridCell | undefined;
                if (dep.kind === 'cell') {
                  targetSheet = frame.sheet;
                  depCell = frame.sheet.rawByRef.get(
                    normalizeCellRef(dep.name) ?? dep.name.toUpperCase()
                  );
                } else if (dep.kind === 'field') {
                  const lowerName = dep.name.toLowerCase();
                  const namedRange = namedRangesByLower.get(lowerName);
                  if (namedRange && !namedRange.ref.includes(':')) {
                    targetSheet =
                      sheetByKey.get(namedRange.sheet) ??
                      sheetByKey.get(namedRange.sheet.toLowerCase());
                    const normRef = normalizeCellRef(namedRange.ref);
                    depCell = normRef
                      ? targetSheet?.rawByRef.get(normRef)
                      : undefined;
                  } else {
                    targetSheet = frame.sheet;
                    const targetCol = frame.sheet.slugToCol.get(lowerName);
                    if (targetCol !== undefined) {
                      depCell = frame.sheet.rawByCoord.get(
                        `${frame.cell.row}:${targetCol}`
                      );
                    } else {
                      const maybeCell = normalizeCellRef(dep.name);
                      if (maybeCell) {
                        depCell = frame.sheet.rawByRef.get(maybeCell);
                      }
                    }
                  }
                } else if (
                  dep.kind === 'sheet' &&
                  dep.sheet &&
                  dep.refKind === 'ref'
                ) {
                  const normSheet = dep.sheet.trim().toLowerCase();
                  targetSheet =
                    sheetByKey.get(dep.sheet) ?? sheetByKey.get(normSheet);
                  if (targetSheet) {
                    const targetCol = targetSheet.slugToCol.get(
                      dep.name.toLowerCase()
                    );
                    if (targetCol !== undefined) {
                      depCell = targetSheet.rawByCoord.get(
                        `${frame.cell.row}:${targetCol}`
                      );
                    } else {
                      const normRef = normalizeCellRef(dep.name);
                      depCell = normRef
                        ? targetSheet.rawByRef.get(normRef)
                        : undefined;
                    }
                  }
                }
                const dKey =
                  targetSheet && depCell
                    ? `${targetSheet.id}:${depCell.ref}`
                    : '';
                if (
                  targetSheet &&
                  depCell &&
                  depCell.rawText.startsWith('=') &&
                  !preVisited.has(dKey)
                ) {
                  preStack.push({
                    cell: depCell,
                    expanded: false,
                    sheet: targetSheet,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  const sheetsOut: Record<string, LedgerEvaluation> = Object.create(null);

  for (const sheet of preparedSheets) {
    let formulaCount = 0;
    let errorCount = 0;
    const rows: LedgerCellResult[][] = [];

    for (const rawRow of sheet.rawGrid) {
      const outRow: LedgerCellResult[] = [];
      for (const rawCell of rawRow) {
        const evaluated = evalCell(sheet, rawCell, 0);
        outRow.push(evaluated);
        if (evaluated.isFormula) formulaCount += 1;
        if (evaluated.error) errorCount += 1;
        for (let r = 0; r < evaluated.rowSpan; r += 1) {
          for (let c = 0; c < evaluated.colSpan; c += 1) {
            sheet.evaluatedByCoord.set(
              `${evaluated.row + r}:${evaluated.col + c}`,
              evaluated
            );
          }
        }
      }
      rows.push(outRow);
    }

    const summaries: LedgerColumnSummary[] = [];
    const dataStartRow = sheet.hasHeaderRow ? 1 : 0;
    for (let c = 0; c < sheet.colCount; c += 1) {
      const numericVals: bigint[] = [];
      let count = 0;
      const colSlug = sheet.columnSlugs[c] ?? `col_${c + 1}`;
      for (let r = dataStartRow; r < sheet.rowCount; r += 1) {
        if (sheet.excludedRowIndices.has(r)) continue;
        const cell = sheet.evaluatedByCoord.get(`${r}:${c}`);
        if (!cell || cell.row !== r || cell.col !== c) continue;
        if (cell.isFormula) {
          const parsed = sheet.parsedAstByRef.get(cell.ref);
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
          let total = BigInt(0);
          let min = numericVals[0];
          let max = numericVals[0];
          for (const n of numericVals) {
            total = addScaled(total, n);
            if (n < min) min = n;
            if (n > max) max = n;
          }
          sumVal = { kind: 'decimal', value: formatScaledDecimal(total) };
          const avg = divScaled(
            total,
            BigInt(numericVals.length) * SCALE_FACTOR
          );
          if (avg !== null) {
            avgVal = { kind: 'decimal', value: formatScaledDecimal(avg) };
          }
          minVal = { kind: 'decimal', value: formatScaledDecimal(min) };
          maxVal = { kind: 'decimal', value: formatScaledDecimal(max) };
        } catch {
          // Magnitude overflow leaves summary null rather than throwing.
        }
      }

      summaries.push({
        avg: avgVal,
        col: c,
        count,
        header: sheet.columnHeaders[c] ?? '',
        max: maxVal,
        min: minVal,
        slug: colSlug,
        sum: sumVal,
      });
    }

    const footerRowIndices = new Set<number>();
    for (let r = dataStartRow; r < sheet.rowCount; r += 1) {
      if (sheet.excludedRowIndices.has(r)) continue;
      let formulaCellsInRow = 0;
      let topLevelTotalFormulas = 0;
      let nonEmptyNonFormulaNumeric = 0;
      let firstNonEmptyText = '';
      for (let c = 0; c < sheet.colCount; c += 1) {
        const cell = sheet.evaluatedByCoord.get(`${r}:${c}`);
        if (!cell || cell.row !== r || cell.col !== c) continue;
        const colSlug = sheet.columnSlugs[c] ?? `col_${c + 1}`;
        if (cell.isFormula) {
          formulaCellsInRow += 1;
          const parsed = sheet.parsedAstByRef.get(cell.ref);
          if (
            parsed?.ok &&
            isTopLevelColumnTotalFormula(parsed.ast, c, colSlug, r)
          ) {
            topLevelTotalFormulas += 1;
          }
        } else if (cell.rawText) {
          if (!firstNonEmptyText) firstNonEmptyText = cell.rawText;
          if (scalarToScaled(cell.value) !== null) {
            nonEmptyNonFormulaNumeric += 1;
          }
        }
      }
      const isAggregateFooter =
        formulaCellsInRow > 0 &&
        topLevelTotalFormulas === formulaCellsInRow &&
        nonEmptyNonFormulaNumeric === 0;
      const isLabeledTotalFooter =
        r === sheet.rowCount - 1 &&
        FOOTER_LABEL_RE.test(firstNonEmptyText) &&
        (topLevelTotalFormulas > 0 || nonEmptyNonFormulaNumeric > 0);
      if (isAggregateFooter || isLabeledTotalFooter) {
        footerRowIndices.add(r);
      }
    }

    sheetsOut[sheet.id] = {
      ...(budgetExceeded ? { budgetExceeded: true } : {}),
      cellByCoord: sheet.evaluatedByCoord,
      cellByRef: sheet.evaluatedByRef,
      colCount: sheet.colCount,
      columnHeaders: sheet.columnHeaders,
      columnSlugs: sheet.columnSlugs,
      errorCount,
      excludedRowIndices: sheet.excludedRowIndices,
      footerRowIndices,
      formulaCount,
      hasHeaderRow: sheet.hasHeaderRow,
      rowCount: sheet.rowCount,
      rowIds: sheet.rowIds,
      rows,
      summaries,
      workCount,
    };
  }

  return {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cycles: [...cycleRefs].sort(),
    namedRanges: namedRangesOut,
    sheets: sheetsOut,
    workCount,
  };
}

const HEADING_BLOCK_TYPES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
]);

/**
 * Extracts all top-level Plate `table` nodes in document order into a
 * multi-sheet `WorkbookInput` without storing undeclared properties on
 * `BaseTablePlugin` nodes. Derives unique case-insensitive underscore-slug
 * sheet names from each table's preceding heading (fallback `SheetN`) while
 * registering raw heading text as an alias for quoted `'Rate Card'!A1` refs.
 */
export function extractDocumentWorkbook(
  nodes: readonly unknown[],
  options?: Readonly<{ authoredMode?: 'accepted' | 'all' | 'original' }>
): DocumentWorkbookExtraction {
  const authoredMode = options?.authoredMode ?? 'accepted';
  const sheets: WorkbookSheetInput[] = [];
  const sheetIdByTableNode = new WeakMap<object, string>();
  const sheetNameById: Record<string, string> = Object.create(null);
  const usedNamesLower = new Set<string>();
  let pendingHeading: string | null = null;

  for (const rawNode of nodes) {
    if (!isPlainObj(rawNode)) continue;
    const node = rawNode as LedgerTableNodeLike;
    if (typeof node.type === 'string' && HEADING_BLOCK_TYPES.has(node.type)) {
      const text = extractNodeText(node, authoredMode).trim();
      pendingHeading = text || null;
      continue;
    }
    if (node.type === 'table') {
      const ordinal = sheets.length + 1;
      const fallbackName = `Sheet${ordinal}`;
      const rawHeading = pendingHeading;
      pendingHeading = null;
      const baseName = rawHeading
        ? slugifyColumnHeader(rawHeading, ordinal - 1)
        : fallbackName;
      let name = baseName;
      let suffix = 2;
      while (usedNamesLower.has(name.toLowerCase())) {
        name = `${baseName}_${suffix}`;
        suffix += 1;
      }
      usedNamesLower.add(name.toLowerCase());
      const id = name;
      const aliases: string[] = [];
      if (
        rawHeading &&
        !isBlockedPropertyKey(rawHeading) &&
        rawHeading.toLowerCase() !== name.toLowerCase()
      ) {
        aliases.push(rawHeading);
      }
      if (fallbackName.toLowerCase() !== name.toLowerCase()) {
        aliases.push(fallbackName);
      }
      sheets.push({
        ...(aliases.length > 0 ? { aliases } : {}),
        id,
        name,
        table: node,
      });
      sheetIdByTableNode.set(node, id);
      sheetNameById[id] = name;
    }
  }

  return { sheetIdByTableNode, sheetNameById, sheets };
}

// --- Multi-View Dataviz Engine (UTC Dates, Ledger Adapter, Timeline, Calendar, Gallery, Pivot, SVG Charts) ---

const MS_PER_DAY = 86_400_000;
const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
const TIMELINE_DEP_TAIL_RE = /^(.+?):(FS|SS|FF|SF)([+-]\d+)?$/i;

const TIMELINE_START_CANDIDATES = [
  'start',
  'start_date',
  'startDate',
  'date',
] as const;
const TIMELINE_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;
const TIMELINE_DEP_CANDIDATES = [
  'depends_on',
  'dependencies',
  'blocked_by',
] as const;
const TIMELINE_COLOR_CANDIDATES = [
  'status',
  'stage',
  'category',
  'owner',
] as const;
const TIMELINE_MILESTONE_CANDIDATES = ['milestone', 'is_milestone'] as const;
const CALENDAR_DATE_CANDIDATES = [
  'date',
  'start',
  'start_date',
  'startDate',
  'due',
  'due_date',
] as const;
const CALENDAR_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;

const MAX_TIMELINE_ROWS = 500;
const MAX_CALENDAR_ROWS = 500;
const MAX_TIMELINE_EDGES = 2000;
const MAX_TIMELINE_SPAN_DAYS = 3660;
const MAX_PIVOT_ROW_FIELDS = 4;
const MAX_PIVOT_COL_FIELDS = 2;
const HARD_MAX_PIVOT_CELLS = 2500;
const HARD_MAX_CHART_BUCKETS = 50;
const DEFAULT_MAX_CHIPS_PER_DAY = 3;
const HARD_MAX_CHIPS_PER_DAY = 12;

export type LedgerRecordsProjection = Readonly<{
  columnLabels: Readonly<Record<string, string>>;
  columns: readonly string[];
  records: readonly WorkspaceRecord[];
}>;

export type TimelineDependency = Readonly<{
  lagDays: number;
  targetId: string;
  type: TimelineDependencyType;
}>;

export type TimelineItem = Readonly<{
  colorKey: string | null;
  dependencies: readonly TimelineDependency[];
  durationDays: number;
  endDate: string;
  endDay: number;
  id: string;
  isCritical: boolean;
  isMilestone: boolean;
  label: string;
  row: BasesEvaluatedRow;
  startDate: string;
  startDay: number;
}>;

export type TimelineDependencyViolation = Readonly<{
  dependencyType: TimelineDependencyType;
  fromId: string;
  lagDays: number;
  requiredStartDay: number;
  toId: string;
}>;

export type TimelineProjection = Readonly<{
  criticalRowIds: readonly string[];
  cycles: ReadonlyArray<readonly string[]>;
  diagnostics: readonly string[];
  items: readonly TimelineItem[];
  maxDay: number | null;
  minDay: number | null;
  todayDay: number | null;
  unscheduled: readonly BasesEvaluatedRow[];
  violations: readonly TimelineDependencyViolation[];
  zoom: TimelineZoomScale;
}>;

export type TimelineCascadeShift = Readonly<{
  endDate: string;
  startDate: string;
}>;

export type TimelineCascadeResult = Readonly<{
  cycleDetected: boolean;
  cycles: ReadonlyArray<readonly string[]>;
  ok: boolean;
  shifts: Readonly<Record<string, TimelineCascadeShift>>;
}>;

export type CalendarSpanEvent = Readonly<{
  continuesAfter: boolean;
  continuesBefore: boolean;
  endDate: string;
  id: string;
  label: string;
  row: BasesEvaluatedRow;
  spanDays: number;
  startCol: number;
  startDate: string;
}>;

export type CalendarDayCell = Readonly<{
  date: string;
  dayNumber: number;
  dayOfMonth: number;
  events: readonly BasesEvaluatedRow[];
  inCurrentMonth: boolean;
  overflowCount: number;
  visibleEvents: readonly BasesEvaluatedRow[];
}>;

export type CalendarWeekRow = Readonly<{
  days: readonly CalendarDayCell[];
  spans: readonly CalendarSpanEvent[];
}>;

export type CalendarProjection = Readonly<{
  anchorDate: string;
  diagnostics: readonly string[];
  gridEndDate: string;
  gridStartDate: string;
  maxChipsPerDay: number;
  mode: 'month' | 'week';
  monthLabel: string;
  unscheduled: readonly BasesEvaluatedRow[];
  weeks: readonly CalendarWeekRow[];
  weekStart: 'monday' | 'sunday';
}>;

export type GalleryCardItem = Readonly<{
  coverUrl: string | null;
  fields: ReadonlyArray<Readonly<{ key: string; value: string }>>;
  id: string;
  row: BasesEvaluatedRow;
  title: string;
}>;

export type GalleryProjection = Readonly<{
  aspectRatio: '1:1' | '16:9' | '4:3';
  cards: readonly GalleryCardItem[];
  fit: 'contain' | 'cover';
}>;

export type PivotCell = Readonly<{
  count: number;
  display: string;
  numericCount: number;
  value: FormulaScalar;
}>;

export type PivotRow = Readonly<{
  cells: ReadonlyArray<PivotCell | null>;
  key: string;
  labels: readonly string[];
  total: PivotCell | null;
}>;

export type PivotProjection = Readonly<{
  agg: LedgerSummaryKind;
  budgetExceeded: boolean;
  colFields: readonly string[];
  colHeaders: ReadonlyArray<
    Readonly<{ key: string; labels: readonly string[] }>
  >;
  colTotals: ReadonlyArray<PivotCell | null>;
  diagnostics: readonly string[];
  grandTotal: PivotCell | null;
  rowFields: readonly string[];
  rows: readonly PivotRow[];
  valueField: string | null;
}>;

export type ChartBucket = Readonly<{
  count: number;
  display: string;
  key: string;
  label: string;
  numericCount: number;
  sharePercent: number | null;
  value: FormulaScalar;
}>;

export type ChartProjection = Readonly<{
  agg: LedgerSummaryKind;
  buckets: readonly ChartBucket[];
  budgetExceeded: boolean;
  chartType: BasesChartType;
  cumulative: boolean;
  diagnostics: readonly string[];
  horizontal: boolean;
  maxValue: DecimalValue | null;
  minValue: DecimalValue | null;
  totalValue: DecimalValue | null;
  xField: string;
  yField: string | null;
}>;

export type ChartSvgOptions = Readonly<{
  description?: string;
  height?: number;
  palette?: readonly string[];
  title?: string;
  width?: number;
}>;

/**
 * Strictly parses an ISO-8601 date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm...`) into
 * a UTC day integer (days since 1970-01-01). Rejects impossible calendar dates
 * and uses `setUTCFullYear` to avoid two-digit year coercion.
 */
export function parseIsoDate(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(d.getTime() / MS_PER_DAY);
}

/** Formats a UTC day integer back into `YYYY-MM-DD`. */
export function formatIsoDate(dayNumber: number): string {
  const d = new Date(Math.trunc(dayNumber) * MS_PER_DAY);
  const rawYear = d.getUTCFullYear();
  const year =
    rawYear < 0
      ? `-${String(Math.abs(rawYear)).padStart(4, '0')}`
      : String(rawYear).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addCalendarDays(
  isoDate: string,
  deltaDays: number
): string | null {
  const base = parseIsoDate(isoDate);
  if (base === null || !Number.isFinite(deltaDays)) return null;
  return formatIsoDate(base + Math.trunc(deltaDays));
}

export function diffCalendarDays(
  startIso: string,
  endIso: string
): number | null {
  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (start === null || end === null) return null;
  return end - start;
}

function getUtcDayOfWeek(dayNumber: number): number {
  return new Date(Math.trunc(dayNumber) * MS_PER_DAY).getUTCDay();
}

export function getMonthGridDays(
  year: number,
  monthIndex0: number,
  weekStart: 'monday' | 'sunday' = 'monday'
): readonly string[] {
  const first = new Date(0);
  first.setUTCFullYear(Math.trunc(year), Math.trunc(monthIndex0), 1);
  first.setUTCHours(0, 0, 0, 0);
  const firstDay = Math.floor(first.getTime() / MS_PER_DAY);
  const dow = getUtcDayOfWeek(firstDay);
  const offset = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const gridStart = firstDay - offset;
  const out: string[] = [];
  for (let i = 0; i < 42; i += 1) {
    out.push(formatIsoDate(gridStart + i));
  }
  return out;
}

export function getWeekGridDays(
  anchorIso: string,
  weekStart: 'monday' | 'sunday' = 'monday'
): readonly string[] {
  const anchor = parseIsoDate(anchorIso);
  if (anchor === null) return [];
  const dow = getUtcDayOfWeek(anchor);
  const offset = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const start = anchor - offset;
  const out: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    out.push(formatIsoDate(start + i));
  }
  return out;
}

function scalarToRecordFieldValue(value: FormulaScalar): RecordFieldValue {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (isDecimalValue(value)) return value;
  if (isFormulaError(value)) return value.error;
  if (Array.isArray(value)) {
    return value.map((item) => formatFormulaScalar(item));
  }
  return formatFormulaScalar(value);
}

/**
 * Projects a live `LedgerEvaluation` (excluding headers, excluded authored rows,
 * and aggregate/total footer rows, while inheriting `rowSpan` cell values via
 * `cellByCoord`) into `WorkspaceRecord[]` so inline tables share the same
 * multi-view projections as `.base` query blocks.
 */
export function ledgerEvaluationToRecords(
  evaluation: LedgerEvaluation
): LedgerRecordsProjection {
  const columns: string[] = [];
  const columnLabels = Object.create(null) as Record<string, string>;
  for (let c = 0; c < evaluation.colCount; c += 1) {
    const rawSlug = evaluation.columnSlugs[c] ?? `col_${c + 1}`;
    const safeSlug = isBlockedPropertyKey(rawSlug) ? `col_${c + 1}` : rawSlug;
    columns.push(safeSlug);
    columnLabels[safeSlug] = evaluation.columnHeaders[c] || safeSlug;
  }

  const dataStartRow = evaluation.hasHeaderRow ? 1 : 0;
  const records: WorkspaceRecord[] = [];
  for (let r = dataStartRow; r < evaluation.rowCount; r += 1) {
    if (evaluation.excludedRowIndices?.has(r)) continue;
    if (evaluation.footerRowIndices?.has(r)) continue;

    const properties = Object.create(null) as Record<string, RecordFieldValue>;
    let hasAnyValue = false;
    let firstLabel = '';

    for (let c = 0; c < evaluation.colCount; c += 1) {
      const colKey = columns[c] ?? `col_${c + 1}`;
      const cell = evaluation.cellByCoord.get(`${r}:${c}`);
      const fieldVal = cell ? scalarToRecordFieldValue(cell.value) : null;
      properties[colKey] = fieldVal;
      if (fieldVal !== null && fieldVal !== '') {
        hasAnyValue = true;
        if (!firstLabel && cell) {
          firstLabel =
            cell.display || cell.rawText || formatFormulaScalar(cell.value);
        }
      }
    }

    if (!hasAnyValue) continue;
    const rowId = evaluation.rowIds?.[r] ?? `row-${r}`;
    const name = firstLabel || rowId;
    records.push({
      file: {
        ext: 'row',
        folder: 'ledger',
        name,
        path: `ledger/${rowId}`,
      },
      id: rowId,
      properties,
    });
  }

  return {
    columnLabels,
    columns,
    records,
  };
}

function readProjectedRowField(
  row: BasesEvaluatedRow,
  field: string | undefined
): FormulaScalar {
  if (!field || hasBlockedPathKey(field)) return null;
  if (Object.hasOwn(row.values, field)) return row.values[field] ?? null;
  if (field.startsWith('formula.')) {
    const fName = field.slice('formula.'.length);
    return Object.hasOwn(row.formulas, fName)
      ? (row.formulas[fName] ?? null)
      : null;
  }
  if (field.startsWith('file.')) {
    return readFileMetaProperty(row.file, field.slice('file.'.length));
  }
  if (field.startsWith('note.')) {
    const bare = field.slice('note.'.length);
    if (Object.hasOwn(row.values, bare)) return row.values[bare] ?? null;
  }
  return null;
}

function firstPresentField(
  rows: readonly BasesEvaluatedRow[],
  candidates: readonly string[]
): string | undefined {
  for (const candidate of candidates) {
    for (const row of rows) {
      const val = readProjectedRowField(row, candidate);
      if (val !== null && val !== '') return candidate;
    }
  }
  return undefined;
}

function resolveRowLabel(row: BasesEvaluatedRow): string {
  const nameVal =
    readProjectedRowField(row, 'file.name') ??
    readProjectedRowField(row, 'title') ??
    readProjectedRowField(row, 'name') ??
    readProjectedRowField(row, 'task') ??
    readProjectedRowField(row, 'item');
  const formatted = formatFormulaScalar(nameVal);
  if (formatted) return formatted;
  for (const val of Object.values(row.values)) {
    const text = formatFormulaScalar(val);
    if (text) return text;
  }
  return row.file.name || row.id;
}

function parseSingleDependencyToken(
  rawToken: string
): TimelineDependency | null {
  const token = rawToken.trim();
  if (!token) return null;
  const match = TIMELINE_DEP_TAIL_RE.exec(token);
  if (match) {
    const targetId = match[1].trim();
    if (!targetId) return null;
    const type = match[2].toUpperCase() as TimelineDependencyType;
    const lagDays = match[3] ? Number.parseInt(match[3], 10) : 0;
    return {
      lagDays: Number.isFinite(lagDays)
        ? Math.max(-3650, Math.min(3650, lagDays))
        : 0,
      targetId,
      type,
    };
  }
  return {
    lagDays: 0,
    targetId: token,
    type: 'FS',
  };
}

function parseDependenciesField(
  value: FormulaScalar
): readonly TimelineDependency[] {
  if (value === null || value === '' || typeof value === 'boolean') return [];
  const rawTokens: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = formatFormulaScalar(item).trim();
      if (text) rawTokens.push(text);
    }
  } else {
    const text = formatFormulaScalar(value);
    for (const part of text.split(',')) {
      const trimmed = part.trim();
      if (trimmed) rawTokens.push(trimmed);
    }
  }
  const deps: TimelineDependency[] = [];
  for (const tok of rawTokens) {
    const parsed = parseSingleDependencyToken(tok);
    if (parsed) deps.push(parsed);
  }
  return deps;
}

function computeRequiredStartDay(
  predStart: number,
  predEnd: number,
  succDur: number,
  depType: TimelineDependencyType,
  lagDays: number
): number {
  switch (depType) {
    case 'FS': {
      return predEnd + 1 + lagDays;
    }
    case 'SS': {
      return predStart + lagDays;
    }
    case 'FF': {
      return predEnd + lagDays - (succDur - 1);
    }
    default: {
      return predStart + lagDays - (succDur - 1);
    }
  }
}

function buildTimelineGraphAnalysis(
  items: ReadonlyArray<
    Readonly<{
      dependencies: readonly TimelineDependency[];
      durationDays: number;
      endDay: number;
      id: string;
      startDay: number;
    }>
  >
): Readonly<{
  criticalIds: ReadonlySet<string>;
  cycles: ReadonlyArray<readonly string[]>;
  cyclicIds: ReadonlySet<string>;
  topoOrder: readonly string[];
  violations: readonly TimelineDependencyViolation[];
}> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const outgoing = new Map<
    string,
    Array<
      Readonly<{ lagDays: number; toId: string; type: TimelineDependencyType }>
    >
  >();
  const incoming = new Map<
    string,
    Array<
      Readonly<{
        fromId: string;
        lagDays: number;
        type: TimelineDependencyType;
      }>
    >
  >();
  for (const item of items) {
    outgoing.set(item.id, []);
    incoming.set(item.id, []);
  }

  let edgeCount = 0;
  const violations: TimelineDependencyViolation[] = [];
  for (const item of items) {
    for (const dep of item.dependencies) {
      if (edgeCount >= MAX_TIMELINE_EDGES) break;
      const pred = byId.get(dep.targetId);
      if (!pred) continue;
      edgeCount += 1;
      outgoing.get(pred.id)?.push({
        lagDays: dep.lagDays,
        toId: item.id,
        type: dep.type,
      });
      incoming.get(item.id)?.push({
        fromId: pred.id,
        lagDays: dep.lagDays,
        type: dep.type,
      });
      const requiredStartDay = computeRequiredStartDay(
        pred.startDay,
        pred.endDay,
        item.durationDays,
        dep.type,
        dep.lagDays
      );
      if (item.startDay < requiredStartDay) {
        violations.push({
          dependencyType: dep.type,
          fromId: pred.id,
          lagDays: dep.lagDays,
          requiredStartDay,
          toId: item.id,
        });
      }
    }
  }

  // Tarjan's SCC guarantees every node in any cycle (including chords) is marked cyclic.
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const cycles: string[][] = [];
  const cyclicIds = new Set<string>();

  const strongConnect = (u: string): void => {
    indices.set(u, nextIndex);
    lowlink.set(u, nextIndex);
    nextIndex += 1;
    tarjanStack.push(u);
    onStack.add(u);

    for (const edge of outgoing.get(u) ?? []) {
      const v = edge.toId;
      if (!indices.has(v)) {
        strongConnect(v);
        lowlink.set(u, Math.min(lowlink.get(u) ?? 0, lowlink.get(v) ?? 0));
      } else if (onStack.has(v)) {
        lowlink.set(u, Math.min(lowlink.get(u) ?? 0, indices.get(v) ?? 0));
      }
    }

    if (lowlink.get(u) === indices.get(u)) {
      const component: string[] = [];
      while (tarjanStack.length > 0) {
        const w = tarjanStack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        component.push(w);
        if (w === u) break;
      }
      const hasSelfLoop =
        component.length === 1 &&
        (outgoing.get(u) ?? []).some((e) => e.toId === u);
      if (component.length > 1 || hasSelfLoop) {
        const ordered = [...component].reverse();
        cycles.push([...ordered, ordered[0]]);
        for (const node of component) cyclicIds.add(node);
      }
    }
  };

  for (const item of items) {
    if (!indices.has(item.id)) strongConnect(item.id);
  }

  // Kahn's topological sort over acyclic nodes only.
  const inDegree = new Map<string, number>();
  for (const item of items) {
    if (cyclicIds.has(item.id)) continue;
    let deg = 0;
    for (const edge of incoming.get(item.id) ?? []) {
      if (!cyclicIds.has(edge.fromId)) deg += 1;
    }
    inDegree.set(item.id, deg);
  }

  const queue: string[] = [];
  for (const item of items) {
    if (!cyclicIds.has(item.id) && (inDegree.get(item.id) ?? 0) === 0) {
      queue.push(item.id);
    }
  }

  const topoOrder: string[] = [];
  let qIdx = 0;
  while (qIdx < queue.length) {
    const u = queue[qIdx];
    qIdx += 1;
    topoOrder.push(u);
    for (const edge of outgoing.get(u) ?? []) {
      if (cyclicIds.has(edge.toId)) continue;
      const nextDeg = (inDegree.get(edge.toId) ?? 1) - 1;
      inDegree.set(edge.toId, nextDeg);
      if (nextDeg === 0) queue.push(edge.toId);
    }
  }

  // Any remaining nodes unable to enter topoOrder are part of or blocked by cycles.
  for (const item of items) {
    if (!cyclicIds.has(item.id) && (inDegree.get(item.id) ?? 0) > 0) {
      cyclicIds.add(item.id);
    }
  }

  // Exact 4-type CPM forward and backward pass over acyclic nodes.
  const es = new Map<string, number>();
  const ef = new Map<string, number>();
  let projectEnd = Number.NEGATIVE_INFINITY;

  for (const id of topoOrder) {
    const item = byId.get(id);
    if (!item) continue;
    let earliestStart = item.startDay;
    for (const edge of incoming.get(id) ?? []) {
      if (cyclicIds.has(edge.fromId)) continue;
      const pEs = es.get(edge.fromId);
      const pEf = ef.get(edge.fromId);
      if (pEs === undefined || pEf === undefined) continue;
      const reqStart = computeRequiredStartDay(
        pEs,
        pEf,
        item.durationDays,
        edge.type,
        edge.lagDays
      );
      if (reqStart > earliestStart) earliestStart = reqStart;
    }
    const earliestFinish = earliestStart + item.durationDays - 1;
    es.set(id, earliestStart);
    ef.set(id, earliestFinish);
    if (earliestFinish > projectEnd) projectEnd = earliestFinish;
  }

  const ls = new Map<string, number>();
  const lf = new Map<string, number>();
  const criticalIds = new Set<string>();

  if (topoOrder.length > 0 && Number.isFinite(projectEnd)) {
    for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
      const id = topoOrder[i];
      const item = byId.get(id);
      if (!item) continue;
      const dur = item.durationDays;
      let latestFinish = projectEnd;
      for (const edge of outgoing.get(id) ?? []) {
        if (cyclicIds.has(edge.toId)) continue;
        const sLs = ls.get(edge.toId);
        const sLf = lf.get(edge.toId);
        if (sLs === undefined || sLf === undefined) continue;
        let boundLf: number;
        switch (edge.type) {
          case 'FS': {
            boundLf = sLs - 1 - edge.lagDays;
            break;
          }
          case 'SS': {
            boundLf = sLs - edge.lagDays + (dur - 1);
            break;
          }
          case 'FF': {
            boundLf = sLf - edge.lagDays;
            break;
          }
          case 'SF': {
            boundLf = sLf - edge.lagDays + (dur - 1);
            break;
          }
        }
        if (boundLf < latestFinish) latestFinish = boundLf;
      }
      const latestStart = latestFinish - (dur - 1);
      lf.set(id, latestFinish);
      ls.set(id, latestStart);
      const earliestStart = es.get(id) ?? item.startDay;
      if (latestStart - earliestStart <= 0) {
        criticalIds.add(id);
      }
    }
  }

  return {
    criticalIds,
    cycles,
    cyclicIds,
    topoOrder,
    violations,
  };
}

/**
 * Projects rows onto a dependency-aware Timeline/Gantt model using inclusive
 * calendar days (`durationDays = endDay - startDay + 1`), explicit milestones,
 * DFS cycle detection, 4-type CPM critical path, and outlier span protection.
 */
export function projectTimelineView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesTimelineConfig
): TimelineProjection {
  const diagnostics: string[] = [];
  const zoom: TimelineZoomScale = config?.zoom ?? 'week';
  const startField =
    config?.startField ?? firstPresentField(rows, TIMELINE_START_CANDIDATES);
  const endField =
    config?.endField ?? firstPresentField(rows, TIMELINE_END_CANDIDATES);
  const dependencyField =
    config?.dependencyField ?? firstPresentField(rows, TIMELINE_DEP_CANDIDATES);
  const colorField =
    config?.colorField ?? firstPresentField(rows, TIMELINE_COLOR_CANDIDATES);
  const milestoneField =
    config?.milestoneField ??
    firstPresentField(rows, TIMELINE_MILESTONE_CANDIDATES);

  const boundedRows =
    rows.length > MAX_TIMELINE_ROWS ? rows.slice(0, MAX_TIMELINE_ROWS) : rows;
  if (rows.length > MAX_TIMELINE_ROWS) {
    diagnostics.push(`Timeline capped at ${MAX_TIMELINE_ROWS} rows`);
  }

  const rawItems: Array<{
    colorKey: string | null;
    dependencies: readonly TimelineDependency[];
    durationDays: number;
    endDate: string;
    endDay: number;
    id: string;
    isMilestone: boolean;
    label: string;
    row: BasesEvaluatedRow;
    startDate: string;
    startDay: number;
  }> = [];
  const unscheduled: BasesEvaluatedRow[] = [];

  for (const row of boundedRows) {
    const rawStart = readProjectedRowField(row, startField);
    const rawEnd = readProjectedRowField(row, endField);
    const parsedStart = parseIsoDate(formatFormulaScalar(rawStart));
    const parsedEnd = parseIsoDate(formatFormulaScalar(rawEnd));

    const startDay = parsedStart ?? parsedEnd;
    if (startDay === null) {
      unscheduled.push(row);
      continue;
    }
    let endDay = parsedEnd ?? startDay;
    const explicitMilestone =
      milestoneField !== undefined &&
      toBoolean(readProjectedRowField(row, milestoneField));
    const isMilestone = explicitMilestone || parsedEnd === null;

    if (endDay < startDay) {
      diagnostics.push(
        `Row "${row.id}" has end date before start date; clamped to start date`
      );
      endDay = startDay;
    }

    const colorRaw = readProjectedRowField(row, colorField);
    const colorText = formatFormulaScalar(colorRaw);
    const deps = parseDependenciesField(
      readProjectedRowField(row, dependencyField)
    );

    rawItems.push({
      colorKey: colorText || null,
      dependencies: deps,
      durationDays: endDay - startDay + 1,
      endDate: formatIsoDate(endDay),
      endDay,
      id: row.id,
      isMilestone,
      label: resolveRowLabel(row),
      row,
      startDate: formatIsoDate(startDay),
      startDay,
    });
  }

  // Isolate extreme outlier dates rather than blanking the entire view.
  const scheduled: typeof rawItems = [];
  if (rawItems.length > 0) {
    const sortedStarts = rawItems.map((i) => i.startDay).sort((a, b) => a - b);
    const medianStart = sortedStarts[Math.floor(sortedStarts.length / 2)];
    const halfSpan = Math.floor(MAX_TIMELINE_SPAN_DAYS / 2);
    for (const item of rawItems) {
      if (
        item.endDay - item.startDay > MAX_TIMELINE_SPAN_DAYS ||
        Math.abs(item.startDay - medianStart) > halfSpan
      ) {
        diagnostics.push(
          `Row "${item.id}" falls outside the ${MAX_TIMELINE_SPAN_DAYS}-day timeline window and was moved to unscheduled`
        );
        unscheduled.push(item.row);
      } else {
        scheduled.push(item);
      }
    }
  }

  const analysis = buildTimelineGraphAnalysis(scheduled);
  let minDay: number | null = null;
  let maxDay: number | null = null;
  const items: TimelineItem[] = scheduled.map((item) => {
    if (minDay === null || item.startDay < minDay) minDay = item.startDay;
    if (maxDay === null || item.endDay > maxDay) maxDay = item.endDay;
    return {
      ...item,
      isCritical: analysis.criticalIds.has(item.id),
    };
  });

  const todayDay = config?.today ? parseIsoDate(config.today) : null;

  return {
    criticalRowIds: [...analysis.criticalIds],
    cycles: analysis.cycles,
    diagnostics,
    items,
    maxDay,
    minDay,
    todayDay,
    unscheduled,
    violations: analysis.violations,
    zoom,
  };
}

/**
 * Pure topological relaxation for cascading a timeline task shift along
 * `FS`/`SS`/`FF`/`SF` dependency edges. Respects existing slack, avoids diamond
 * double-shifting, never pulls successors earlier on negative shifts, and leaves
 * cyclic nodes untouched while reporting `cycleDetected`.
 */
export function cascadeTimelineShift(
  rows: readonly BasesEvaluatedRow[],
  movedRowId: string,
  deltaDays: number,
  config?: BasesTimelineConfig
): TimelineCascadeResult {
  const projection = projectTimelineView(rows, config);
  const analysis = buildTimelineGraphAnalysis(projection.items);
  const byId = new Map(projection.items.map((item) => [item.id, item]));
  const target = byId.get(movedRowId);
  if (
    !target ||
    !Number.isFinite(deltaDays) ||
    Math.trunc(deltaDays) === 0 ||
    analysis.cyclicIds.has(movedRowId)
  ) {
    return {
      cycleDetected: analysis.cycles.length > 0,
      cycles: analysis.cycles,
      ok: !!target && !analysis.cyclicIds.has(movedRowId),
      shifts: {},
    };
  }

  const delta = Math.max(
    -MAX_TIMELINE_SPAN_DAYS,
    Math.min(MAX_TIMELINE_SPAN_DAYS, Math.trunc(deltaDays))
  );
  const newStart = new Map<string, number>();
  const newEnd = new Map<string, number>();
  for (const item of projection.items) {
    newStart.set(item.id, item.startDay);
    newEnd.set(item.id, item.endDay);
  }

  const movedStart = target.startDay + delta;
  const movedEnd = target.endDay + delta;
  newStart.set(movedRowId, movedStart);
  newEnd.set(movedRowId, movedEnd);

  const shifts: Record<string, TimelineCascadeShift> = {
    [movedRowId]: {
      endDate: formatIsoDate(movedEnd),
      startDate: formatIsoDate(movedStart),
    },
  };

  if (delta > 0) {
    // Share the same MAX_TIMELINE_EDGES cap and relax only successors reachable from shifted tasks.
    const incomingMap = new Map<string, TimelineDependency[]>();
    let edgeCount = 0;
    for (const item of projection.items) {
      const list: TimelineDependency[] = [];
      for (const dep of item.dependencies) {
        if (edgeCount >= MAX_TIMELINE_EDGES) break;
        if (!byId.has(dep.targetId)) continue;
        edgeCount += 1;
        list.push(dep);
      }
      incomingMap.set(item.id, list);
    }
    const shiftedIds = new Set<string>([movedRowId]);
    const movedIdx = analysis.topoOrder.indexOf(movedRowId);
    if (movedIdx !== -1) {
      for (let i = movedIdx + 1; i < analysis.topoOrder.length; i += 1) {
        const id = analysis.topoOrder[i];
        const item = byId.get(id);
        if (!item) continue;
        let requiredStart = item.startDay;
        let touchesShifted = false;
        for (const dep of incomingMap.get(id) ?? []) {
          if (analysis.cyclicIds.has(dep.targetId)) continue;
          if (!shiftedIds.has(dep.targetId)) continue;
          touchesShifted = true;
          const pStart = newStart.get(dep.targetId);
          const pEnd = newEnd.get(dep.targetId);
          if (pStart === undefined || pEnd === undefined) continue;
          const req = computeRequiredStartDay(
            pStart,
            pEnd,
            item.durationDays,
            dep.type,
            dep.lagDays
          );
          if (req > requiredStart) requiredStart = req;
        }
        if (touchesShifted && requiredStart > item.startDay) {
          const shiftedEnd = requiredStart + item.durationDays - 1;
          newStart.set(id, requiredStart);
          newEnd.set(id, shiftedEnd);
          shiftedIds.add(id);
          shifts[id] = {
            endDate: formatIsoDate(shiftedEnd),
            startDate: formatIsoDate(requiredStart),
          };
        }
      }
    }
  }

  return {
    cycleDetected: analysis.cycles.length > 0,
    cycles: analysis.cycles,
    ok: true,
    shifts,
  };
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * Projects rows onto a UTC Calendar month (6x7) or week (7-day) grid with
 * grid-clipped multi-day spans, `+N more` overflow counts, and an unscheduled tray.
 */
export function projectCalendarView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesCalendarConfig
): CalendarProjection {
  const diagnostics: string[] = [];
  const mode: 'month' | 'week' = config?.mode === 'week' ? 'week' : 'month';
  const weekStart: 'monday' | 'sunday' =
    config?.weekStart === 'sunday' ? 'sunday' : 'monday';
  const rawChips = config?.maxChipsPerDay;
  const maxChipsPerDay = Math.max(
    1,
    Math.min(
      HARD_MAX_CHIPS_PER_DAY,
      typeof rawChips === 'number' && Number.isFinite(rawChips)
        ? Math.trunc(rawChips)
        : DEFAULT_MAX_CHIPS_PER_DAY
    )
  );

  const dateField =
    config?.dateField ?? firstPresentField(rows, CALENDAR_DATE_CANDIDATES);
  const endDateField =
    config?.endDateField ?? firstPresentField(rows, CALENDAR_END_CANDIDATES);

  const boundedRows = rows.slice(0, MAX_CALENDAR_ROWS);
  if (rows.length > MAX_CALENDAR_ROWS) {
    diagnostics.push(
      `Calendar capped at ${MAX_CALENDAR_ROWS} rows (${rows.length - MAX_CALENDAR_ROWS} omitted)`
    );
  }

  const parsedRows: Array<{
    endDay: number;
    row: BasesEvaluatedRow;
    startDay: number;
  }> = [];
  const unscheduled: BasesEvaluatedRow[] = [];

  for (const row of boundedRows) {
    const startDay = parseIsoDate(
      formatFormulaScalar(readProjectedRowField(row, dateField))
    );
    if (startDay === null) {
      unscheduled.push(row);
      continue;
    }
    const rawEnd =
      endDateField && endDateField !== dateField
        ? parseIsoDate(
            formatFormulaScalar(readProjectedRowField(row, endDateField))
          )
        : null;
    let endDay = rawEnd ?? startDay;
    if (endDay < startDay) {
      diagnostics.push(
        `Calendar row "${row.id}" has end date before start date; clamped to start date`
      );
      endDay = startDay;
    }
    parsedRows.push({ endDay, row, startDay });
  }

  let anchorDay: number | null = null;
  if (config?.anchorDate) {
    anchorDay = parseIsoDate(config.anchorDate);
  }
  if (anchorDay === null && typeof config?.month === 'string') {
    const monthMatch = /^(\d{4})-(\d{2})$/.exec(config.month.trim());
    if (monthMatch) {
      anchorDay = parseIsoDate(`${monthMatch[1]}-${monthMatch[2]}-01`);
    }
  }
  if (anchorDay === null && parsedRows.length > 0) {
    anchorDay = parsedRows[0].startDay;
  }
  if (anchorDay === null) {
    anchorDay = parseIsoDate('2026-01-01') ?? 20_454;
  }

  const anchorDateObj = new Date(anchorDay * MS_PER_DAY);
  const anchorYear = anchorDateObj.getUTCFullYear();
  const anchorMonth0 = anchorDateObj.getUTCMonth();
  const anchorIso = formatIsoDate(anchorDay);
  const firstOfMonth = new Date(0);
  firstOfMonth.setUTCFullYear(anchorYear, anchorMonth0, 1);
  firstOfMonth.setUTCHours(0, 0, 0, 0);
  const firstOfMonthDay = Math.floor(firstOfMonth.getTime() / MS_PER_DAY);
  const baseDay = mode === 'week' ? anchorDay : firstOfMonthDay;
  const baseDow = getUtcDayOfWeek(baseDay);
  const baseOffset = weekStart === 'sunday' ? baseDow : (baseDow + 6) % 7;
  const gridStartDay = baseDay - baseOffset;
  const totalGridDays = mode === 'week' ? 7 : 42;
  const gridEndDay = gridStartDay + totalGridDays - 1;
  const gridDayNumbers: number[] = [];
  for (let i = 0; i < totalGridDays; i += 1) {
    gridDayNumbers.push(gridStartDay + i);
  }
  const eventsByDay = new Map<number, BasesEvaluatedRow[]>();

  // Clip every multi-day span strictly to [gridStartDay, gridEndDay] before iterating.
  for (const entry of parsedRows) {
    if (entry.endDay < gridStartDay || entry.startDay > gridEndDay) continue;
    const clippedStart = Math.max(entry.startDay, gridStartDay);
    const clippedEnd = Math.min(entry.endDay, gridEndDay);
    for (let d = clippedStart; d <= clippedEnd; d += 1) {
      const list = eventsByDay.get(d) ?? [];
      list.push(entry.row);
      eventsByDay.set(d, list);
    }
  }

  const weeks: CalendarWeekRow[] = [];
  for (let w = 0; w < gridDayNumbers.length; w += 7) {
    const weekDays = gridDayNumbers.slice(w, w + 7);
    const weekStartDay = weekDays[0] ?? gridStartDay;
    const weekEndDay = weekDays.at(-1) ?? gridEndDay;

    const days: CalendarDayCell[] = weekDays.map((dayNumber) => {
      const iso = formatIsoDate(dayNumber);
      const dObj = new Date(dayNumber * MS_PER_DAY);
      const events = eventsByDay.get(dayNumber) ?? [];
      const visibleEvents = events.slice(0, maxChipsPerDay);
      return {
        date: iso,
        dayNumber,
        dayOfMonth: dObj.getUTCDate(),
        events,
        inCurrentMonth:
          mode === 'week' ||
          (dObj.getUTCFullYear() === anchorYear &&
            dObj.getUTCMonth() === anchorMonth0),
        overflowCount: Math.max(0, events.length - visibleEvents.length),
        visibleEvents,
      };
    });

    const spans: CalendarSpanEvent[] = [];
    for (const entry of parsedRows) {
      if (entry.endDay < weekStartDay || entry.startDay > weekEndDay) continue;
      const segStart = Math.max(entry.startDay, weekStartDay);
      const segEnd = Math.min(entry.endDay, weekEndDay);
      spans.push({
        continuesAfter: entry.endDay > weekEndDay,
        continuesBefore: entry.startDay < weekStartDay,
        endDate: formatIsoDate(entry.endDay),
        id: entry.row.id,
        label: resolveRowLabel(entry.row),
        row: entry.row,
        spanDays: segEnd - segStart + 1,
        startCol: segStart - weekStartDay,
        startDate: formatIsoDate(entry.startDay),
      });
    }

    weeks.push({ days, spans });
  }

  return {
    anchorDate: anchorIso,
    diagnostics,
    gridEndDate: formatIsoDate(gridEndDay),
    gridStartDate: formatIsoDate(gridStartDay),
    maxChipsPerDay,
    mode,
    monthLabel: `${MONTH_NAMES[anchorMonth0]} ${anchorYear}`,
    unscheduled,
    weeks,
    weekStart,
  };
}

/**
 * Validates Gallery cover URLs via `new URL`, permitting only safe `http:`,
 * `https:`, or clean same-origin root-relative paths while rejecting
 * `javascript:`, `data:`, `vbscript:`, protocol-relative `//`, `/\`, and
 * ASCII control characters.
 */
export function sanitizeGalleryUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
  if (trimmed.startsWith('/')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      if (parsed.origin !== 'https://local.invalid') return null;
      const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (normalized.startsWith('//') || normalized.startsWith('/\\')) {
        return null;
      }
      return normalized;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function projectGalleryView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesGalleryConfig
): GalleryProjection {
  const aspectRatio = config?.aspectRatio ?? '16:9';
  const fit = config?.fit ?? 'cover';
  const coverField =
    config?.coverField ??
    firstPresentField(rows, ['cover', 'image', 'thumbnail', 'avatar']);

  const cards: GalleryCardItem[] = rows.map((row) => {
    const coverRaw = readProjectedRowField(row, coverField);
    const coverUrl = sanitizeGalleryUrl(formatFormulaScalar(coverRaw));
    const fields: Array<{ key: string; value: string }> = [];
    for (const [k, v] of Object.entries(row.values)) {
      if (k === coverField || k === 'file.name') continue;
      const text = formatFormulaScalar(v);
      if (text) fields.push({ key: k, value: text });
    }
    return {
      coverUrl,
      fields,
      id: row.id,
      row,
      title: resolveRowLabel(row),
    };
  });

  return {
    aspectRatio,
    cards,
    fit,
  };
}

type AggregateAccumulator = {
  budgetExceeded: boolean;
  count: number;
  maxScaled: bigint | null;
  minScaled: bigint | null;
  numericCount: number;
  sumScaled: bigint;
};

function createAccumulator(): AggregateAccumulator {
  return {
    budgetExceeded: false,
    count: 0,
    maxScaled: null,
    minScaled: null,
    numericCount: 0,
    sumScaled: BigInt(0),
  };
}

function pushToAccumulator(
  acc: AggregateAccumulator,
  value: FormulaScalar
): void {
  acc.count += 1;
  const scaled = scalarToScaled(value);
  if (scaled === null) return;
  acc.numericCount += 1;
  if (acc.minScaled === null || scaled < acc.minScaled) acc.minScaled = scaled;
  if (acc.maxScaled === null || scaled > acc.maxScaled) acc.maxScaled = scaled;
  if (!acc.budgetExceeded) {
    try {
      acc.sumScaled = addScaled(acc.sumScaled, scaled);
    } catch {
      acc.budgetExceeded = true;
    }
  }
}

function finalizeAccumulator(
  acc: AggregateAccumulator,
  agg: LedgerSummaryKind
): PivotCell {
  if (agg === 'count') {
    const dec: DecimalValue = {
      kind: 'decimal',
      value: String(acc.count),
    };
    return {
      count: acc.count,
      display: dec.value,
      numericCount: acc.count,
      value: dec,
    };
  }
  if (acc.numericCount === 0) {
    return {
      count: acc.count,
      display: '',
      numericCount: 0,
      value: null,
    };
  }
  if (acc.budgetExceeded && (agg === 'sum' || agg === 'avg')) {
    return {
      count: acc.count,
      display: '#BUDGET!',
      numericCount: acc.numericCount,
      value: { error: '#BUDGET!' },
    };
  }
  let scaledResult: bigint | null = null;
  switch (agg) {
    case 'sum': {
      scaledResult = acc.sumScaled;
      break;
    }
    case 'avg': {
      try {
        scaledResult = divScaled(
          acc.sumScaled,
          BigInt(acc.numericCount) * SCALE_FACTOR
        );
      } catch {
        return {
          count: acc.count,
          display: '#BUDGET!',
          numericCount: acc.numericCount,
          value: { error: '#BUDGET!' },
        };
      }
      break;
    }
    case 'min': {
      scaledResult = acc.minScaled;
      break;
    }
    case 'max': {
      scaledResult = acc.maxScaled;
      break;
    }
  }
  if (scaledResult === null) {
    return {
      count: acc.count,
      display: '',
      numericCount: acc.numericCount,
      value: null,
    };
  }
  const formatted = formatScaledDecimal(scaledResult);
  return {
    count: acc.count,
    display: formatted,
    numericCount: acc.numericCount,
    value: { kind: 'decimal', value: formatted },
  };
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareNaturalCodeUnits(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(j);
    const da = ca >= 48 && ca <= 57;
    const db = cb >= 48 && cb <= 57;
    if (da && db) {
      let iEnd = i;
      while (
        iEnd < a.length &&
        a.charCodeAt(iEnd) >= 48 &&
        a.charCodeAt(iEnd) <= 57
      ) {
        iEnd += 1;
      }
      let jEnd = j;
      while (
        jEnd < b.length &&
        b.charCodeAt(jEnd) >= 48 &&
        b.charCodeAt(jEnd) <= 57
      ) {
        jEnd += 1;
      }
      const na = BigInt(a.slice(i, iEnd));
      const nb = BigInt(b.slice(j, jEnd));
      if (na !== nb) return na < nb ? -1 : 1;
      if (iEnd - i !== jEnd - j) return iEnd - i - (jEnd - j);
      i = iEnd;
      j = jEnd;
      continue;
    }
    if (ca !== cb) return ca - cb;
    i += 1;
    j += 1;
  }
  return a.length - b.length;
}

function mergeAccumulator(
  target: AggregateAccumulator,
  source: AggregateAccumulator
): void {
  target.count += source.count;
  if (source.numericCount === 0) return;
  target.numericCount += source.numericCount;
  if (
    source.minScaled !== null &&
    (target.minScaled === null || source.minScaled < target.minScaled)
  ) {
    target.minScaled = source.minScaled;
  }
  if (
    source.maxScaled !== null &&
    (target.maxScaled === null || source.maxScaled > target.maxScaled)
  ) {
    target.maxScaled = source.maxScaled;
  }
  if (source.budgetExceeded) {
    target.budgetExceeded = true;
  } else if (!target.budgetExceeded) {
    try {
      target.sumScaled = addScaled(target.sumScaled, source.sumScaled);
    } catch {
      target.budgetExceeded = true;
    }
  }
}

/**
 * Projects rows into an exact-decimal multi-dimensional Pivot matrix with
 * collision-free tuple keys, pre-allocation Cartesian cell cap enforcement, and
 * raw-population row/col/grand `avg` totals.
 */
export function projectPivotView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesPivotConfig
): PivotProjection {
  const diagnostics: string[] = [];
  const rowFields = config.rowFields.slice(0, MAX_PIVOT_ROW_FIELDS);
  const colFields = (config.colFields ?? []).slice(0, MAX_PIVOT_COL_FIELDS);
  if (config.rowFields.length > MAX_PIVOT_ROW_FIELDS) {
    diagnostics.push(`Pivot rowFields capped at ${MAX_PIVOT_ROW_FIELDS}`);
  }
  if ((config.colFields?.length ?? 0) > MAX_PIVOT_COL_FIELDS) {
    diagnostics.push(`Pivot colFields capped at ${MAX_PIVOT_COL_FIELDS}`);
  }
  const rawMaxCells = config.maxCells;
  const maxCells = Math.max(
    1,
    Math.min(
      HARD_MAX_PIVOT_CELLS,
      typeof rawMaxCells === 'number' && Number.isFinite(rawMaxCells)
        ? Math.trunc(rawMaxCells)
        : HARD_MAX_PIVOT_CELLS
    )
  );
  const { agg } = config;
  const valueField = config.valueField ?? null;

  const rowLabelsMap = new Map<string, readonly string[]>();
  const colLabelsMap = new Map<string, readonly string[]>();
  const cellAcc = new Map<string, AggregateAccumulator>();
  const rowTotalAcc = new Map<string, AggregateAccumulator>();
  const colTotalAcc = new Map<string, AggregateAccumulator>();
  const grandTotalAcc = createAccumulator();

  let budgetExceeded = false;

  for (const row of rows) {
    const rLabels = rowFields.map(
      (f) =>
        formatFormulaScalar(readProjectedRowField(row, f)) || 'Uncategorized'
    );
    const rKey = JSON.stringify(rLabels);
    const cLabels =
      colFields.length > 0
        ? colFields.map(
            (f) =>
              formatFormulaScalar(readProjectedRowField(row, f)) ||
              'Uncategorized'
          )
        : ['Value'];
    const cKey = JSON.stringify(cLabels);

    if (!rowLabelsMap.has(rKey)) rowLabelsMap.set(rKey, rLabels);
    if (!colLabelsMap.has(cKey)) colLabelsMap.set(cKey, cLabels);

    if (rowLabelsMap.size * Math.max(1, colLabelsMap.size) > maxCells) {
      budgetExceeded = true;
      diagnostics.push(`Pivot matrix exceeded maxCells cap (${maxCells})`);
      break;
    }

    const val = valueField ? readProjectedRowField(row, valueField) : null;
    const cellKey = JSON.stringify([rKey, cKey]);
    let acc = cellAcc.get(cellKey);
    if (!acc) {
      acc = createAccumulator();
      cellAcc.set(cellKey, acc);
    }
    pushToAccumulator(acc, val);

    let rAcc = rowTotalAcc.get(rKey);
    if (!rAcc) {
      rAcc = createAccumulator();
      rowTotalAcc.set(rKey, rAcc);
    }
    pushToAccumulator(rAcc, val);

    let cAcc = colTotalAcc.get(cKey);
    if (!cAcc) {
      cAcc = createAccumulator();
      colTotalAcc.set(cKey, cAcc);
    }
    pushToAccumulator(cAcc, val);

    pushToAccumulator(grandTotalAcc, val);
  }

  if (budgetExceeded) {
    return {
      agg,
      budgetExceeded: true,
      colFields,
      colHeaders: [],
      colTotals: [],
      diagnostics,
      grandTotal: null,
      rowFields,
      rows: [],
      valueField,
    };
  }

  const sortedRowKeys = [...rowLabelsMap.keys()].sort(compareCodeUnits);
  const sortedColKeys = [...colLabelsMap.keys()].sort(compareCodeUnits);

  const colHeaders = sortedColKeys.map((key) => ({
    key,
    labels: colLabelsMap.get(key) ?? ['Value'],
  }));

  const showRowTotals = config.showRowTotals !== false;
  const showColTotals = config.showColTotals !== false;
  const showGrandTotal = config.showGrandTotal !== false;

  const pivotRows: PivotRow[] = sortedRowKeys.map((rKey) => {
    const cells = sortedColKeys.map((cKey) => {
      const acc = cellAcc.get(JSON.stringify([rKey, cKey]));
      return acc ? finalizeAccumulator(acc, agg) : null;
    });
    const rAcc = rowTotalAcc.get(rKey);
    return {
      cells,
      key: rKey,
      labels: rowLabelsMap.get(rKey) ?? [],
      total: showRowTotals && rAcc ? finalizeAccumulator(rAcc, agg) : null,
    };
  });

  const colTotals = showColTotals
    ? sortedColKeys.map((cKey) => {
        const cAcc = colTotalAcc.get(cKey);
        return cAcc ? finalizeAccumulator(cAcc, agg) : null;
      })
    : [];

  const grandTotal =
    showGrandTotal && grandTotalAcc.count > 0
      ? finalizeAccumulator(grandTotalAcc, agg)
      : null;

  return {
    agg,
    budgetExceeded: false,
    colFields,
    colHeaders,
    colTotals,
    diagnostics,
    grandTotal,
    rowFields,
    rows: pivotRows,
    valueField,
  };
}

/**
 * Projects rows into an exact-decimal 1D Bar, Line (with optional cumulative
 * running sum), or Donut chart model bounded by `HARD_MAX_CHART_BUCKETS`.
 */
export function projectChartView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesChartConfig
): ChartProjection {
  const diagnostics: string[] = [];
  const rawMaxBuckets = config.maxBuckets;
  const maxBuckets = Math.max(
    1,
    Math.min(
      HARD_MAX_CHART_BUCKETS,
      typeof rawMaxBuckets === 'number' && Number.isFinite(rawMaxBuckets)
        ? Math.trunc(rawMaxBuckets)
        : HARD_MAX_CHART_BUCKETS
    )
  );
  const { agg } = config;
  const { chartType } = config;
  const { xField } = config;
  const yField = config.yField ?? null;
  const cumulative = chartType === 'line' && config.cumulative === true;
  const horizontal = chartType === 'bar' && config.horizontal === true;

  const bucketAcc = new Map<string, AggregateAccumulator>();
  let budgetExceeded = false;

  for (const row of rows) {
    const label =
      formatFormulaScalar(readProjectedRowField(row, xField)) ||
      'Uncategorized';
    let acc = bucketAcc.get(label);
    if (!acc) {
      if (bucketAcc.size >= maxBuckets) {
        if (!budgetExceeded) {
          budgetExceeded = true;
          diagnostics.push(`Chart capped at ${maxBuckets} distinct buckets`);
        }
        continue;
      }
      acc = createAccumulator();
      bucketAcc.set(label, acc);
    }
    const val = yField ? readProjectedRowField(row, yField) : null;
    pushToAccumulator(acc, val);
  }

  const sortedKeys = [...bucketAcc.keys()].sort(compareNaturalCodeUnits);
  const overallAcc = createAccumulator();
  const rawBuckets: Array<{
    count: number;
    key: string;
    label: string;
    numericCount: number;
    scaled: bigint | null;
    value: FormulaScalar;
  }> = [];

  let runningSum = BigInt(0);
  let runningBudgetExceeded = false;

  for (const key of sortedKeys) {
    const acc = bucketAcc.get(key);
    if (!acc) continue;
    const finalized = finalizeAccumulator(acc, agg);
    let val = finalized.value;
    let scaled = scalarToScaled(val);

    if (cumulative && scaled !== null) {
      if (runningBudgetExceeded) {
        val = { error: '#BUDGET!' };
        scaled = null;
      } else {
        try {
          runningSum = addScaled(runningSum, scaled);
          scaled = runningSum;
          val = { kind: 'decimal', value: formatScaledDecimal(runningSum) };
        } catch {
          runningBudgetExceeded = true;
          val = { error: '#BUDGET!' };
          scaled = null;
        }
      }
    }

    if (chartType === 'donut' && scaled !== null && scaled < BigInt(0)) {
      diagnostics.push(
        `Excluded negative bucket "${key}" (${formatScaledDecimal(scaled)}) from donut chart`
      );
      continue;
    }

    mergeAccumulator(overallAcc, acc);
    rawBuckets.push({
      count: finalized.count,
      key,
      label: key,
      numericCount: finalized.numericCount,
      scaled,
      value: val,
    });
  }

  let minScaled: bigint | null = null;
  let maxScaled: bigint | null = null;
  let additiveSumScaled = BigInt(0);
  let additiveSumValid = true;
  let numericBucketCount = 0;

  for (const b of rawBuckets) {
    if (b.scaled === null) continue;
    numericBucketCount += 1;
    if (minScaled === null || b.scaled < minScaled) minScaled = b.scaled;
    if (maxScaled === null || b.scaled > maxScaled) maxScaled = b.scaled;
    if (additiveSumValid) {
      try {
        additiveSumScaled = addScaled(additiveSumScaled, b.scaled);
      } catch {
        additiveSumValid = false;
      }
    }
  }

  const isAdditiveShare = !cumulative && (agg === 'sum' || agg === 'count');

  const buckets: ChartBucket[] = rawBuckets.map((b) => {
    let sharePercent: number | null = null;
    if (
      isAdditiveShare &&
      b.scaled !== null &&
      additiveSumValid &&
      additiveSumScaled > BigInt(0) &&
      b.scaled >= BigInt(0)
    ) {
      const bps = Number((b.scaled * BigInt(10_000)) / additiveSumScaled);
      sharePercent = Number((bps / 100).toFixed(2));
    }
    return {
      count: b.count,
      display: formatFormulaScalar(b.value),
      key: b.key,
      label: b.label,
      numericCount: b.numericCount,
      sharePercent,
      value: b.value,
    };
  });

  let totalValue: DecimalValue | null = null;
  if (!cumulative && numericBucketCount > 0) {
    if (agg === 'sum' || agg === 'count') {
      if (additiveSumValid) {
        totalValue = {
          kind: 'decimal',
          value: formatScaledDecimal(additiveSumScaled),
        };
      }
    } else {
      const overallFinal = finalizeAccumulator(overallAcc, agg);
      if (isDecimalValue(overallFinal.value)) {
        totalValue = overallFinal.value;
      }
    }
  }

  return {
    agg,
    buckets,
    budgetExceeded,
    chartType,
    cumulative,
    diagnostics,
    horizontal,
    maxValue:
      maxScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(maxScaled) }
        : null,
    minValue:
      minScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(minScaled) }
        : null,
    totalValue,
    xField,
    yField,
  };
}

const DEFAULT_SVG_PALETTE = [
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
  '#0284c7',
  '#65a30d',
  '#ea580c',
] as const;

function sanitizeXmlText(input: string): string {
  let clean = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    clean += input[i];
  }
  return clean
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bigIntRatio(numerator: bigint, denominator: bigint): number {
  if (denominator === BigInt(0)) return 0;
  // Scale to 10^6 fixed precision in BigInt so huge values like 10^25 vs 10^25+1 stay exact.
  const MICRO = BigInt(1_000_000);
  const scaled = (numerator * MICRO) / denominator;
  return Number(scaled) / 1_000_000;
}

function fmtCoord(n: number): string {
  if (!Number.isFinite(n)) return '0.00';
  return n.toFixed(2);
}

/**
 * Emits a deterministic, XSS-safe, responsive standalone SVG string using pure
 * SVG presentation attributes (compatible with `Content-Security-Policy:
 * default-src 'none'; sandbox` and zero `<script>` or `on*` handlers).
 */
export function renderChartSvg(
  projection: ChartProjection,
  options?: ChartSvgOptions
): string {
  const rawWidth =
    typeof options?.width === 'number' && Number.isFinite(options.width)
      ? Math.trunc(options.width)
      : 640;
  const rawHeight =
    typeof options?.height === 'number' && Number.isFinite(options.height)
      ? Math.trunc(options.height)
      : 320;
  const width = Math.max(240, Math.min(1600, rawWidth));
  const height = Math.max(180, Math.min(1200, rawHeight));
  const palette =
    options?.palette && options.palette.length > 0
      ? options.palette
      : DEFAULT_SVG_PALETTE;
  const title = sanitizeXmlText(
    options?.title ??
      `${projection.chartType.toUpperCase()} chart of ${projection.yField ?? projection.agg} by ${projection.xField}`
  );
  const description = sanitizeXmlText(
    options?.description ??
      `${projection.buckets.length} bucket(s) aggregated with ${projection.agg}`
  );

  const numericEntries = projection.buckets
    .map((b, idx) => ({
      bucket: b,
      color: palette[idx % palette.length],
      scaled: scalarToScaled(b.value) ?? BigInt(0),
    }))
    .filter((entry) => !isFormulaError(entry.bucket.value));

  const header = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${title}"><title>${title}</title><desc>${description}</desc>`;

  if (numericEntries.length === 0) {
    return `${header}<rect x="0" y="0" width="${width}" height="${height}" fill="none" /><text x="${fmtCoord(width / 2)}" y="${fmtCoord(height / 2)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#64748b">No chart data</text></svg>`;
  }

  if (projection.chartType === 'donut') {
    const positive = numericEntries.filter((e) => e.scaled > BigInt(0));
    const total = positive.reduce((acc, e) => acc + e.scaled, BigInt(0));
    const cx = width * 0.36;
    const cy = height * 0.5;
    const outerR = Math.min(cx - 24, cy - 24);
    const innerR = outerR * 0.58;
    const parts: string[] = [header];

    if (positive.length === 0 || total === BigInt(0)) {
      parts.push(
        `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="#cbd5e1" stroke-width="${fmtCoord(outerR - innerR)}" />`
      );
    } else if (positive.length === 1) {
      parts.push(
        `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="${sanitizeXmlText(positive[0].color)}" stroke-width="${fmtCoord(outerR - innerR)}" />`
      );
    } else {
      let angle = -Math.PI / 2;
      for (const entry of positive) {
        const frac = bigIntRatio(entry.scaled, total);
        const sweep = frac * Math.PI * 2;
        const endAngle = angle + sweep;
        const x1 = cx + outerR * Math.cos(angle);
        const y1 = cy + outerR * Math.sin(angle);
        const x2 = cx + outerR * Math.cos(endAngle);
        const y2 = cy + outerR * Math.sin(endAngle);
        const collapsedArc =
          Math.abs(x1 - x2) < 0.02 && Math.abs(y1 - y2) < 0.02;
        if (frac >= 0.9999 || (sweep > Math.PI && collapsedArc)) {
          parts.push(
            `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="${sanitizeXmlText(entry.color)}" stroke-width="${fmtCoord(outerR - innerR)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></circle>`
          );
        } else if (sweep > 0 && !collapsedArc) {
          const largeArc = sweep > Math.PI ? 1 : 0;
          const ix1 = cx + innerR * Math.cos(endAngle);
          const iy1 = cy + innerR * Math.sin(endAngle);
          const ix2 = cx + innerR * Math.cos(angle);
          const iy2 = cy + innerR * Math.sin(angle);
          const d = `M ${fmtCoord(x1)} ${fmtCoord(y1)} A ${fmtCoord(outerR)} ${fmtCoord(outerR)} 0 ${largeArc} 1 ${fmtCoord(x2)} ${fmtCoord(y2)} L ${fmtCoord(ix1)} ${fmtCoord(iy1)} A ${fmtCoord(innerR)} ${fmtCoord(innerR)} 0 ${largeArc} 0 ${fmtCoord(ix2)} ${fmtCoord(iy2)} Z`;
          parts.push(
            `<path d="${d}" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></path>`
          );
        }
        angle = endAngle;
      }
    }

    if (projection.totalValue) {
      parts.push(
        `<text x="${fmtCoord(cx)}" y="${fmtCoord(cy + 4)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#0f172a">${sanitizeXmlText(projection.totalValue.value)}</text>`
      );
    }

    const legendX = Math.max(cx + outerR + 28, width * 0.64);
    const maxLegend = Math.min(numericEntries.length, 8);
    for (let i = 0; i < maxLegend; i += 1) {
      const entry = numericEntries[i];
      const ly = 36 + i * 24;
      const pct =
        entry.bucket.sharePercent !== null
          ? ` (${entry.bucket.sharePercent}%)`
          : '';
      parts.push(
        `<rect x="${fmtCoord(legendX)}" y="${fmtCoord(ly - 9)}" width="10" height="10" rx="2" fill="${sanitizeXmlText(entry.color)}" />`
      );
      parts.push(
        `<text x="${fmtCoord(legendX + 16)}" y="${fmtCoord(ly)}" font-family="system-ui, sans-serif" font-size="11" fill="#334155">${sanitizeXmlText(entry.bucket.label.slice(0, 18))}: ${sanitizeXmlText(entry.bucket.display)}${sanitizeXmlText(pct)}</text>`
      );
    }
    parts.push('</svg>');
    return parts.join('');
  }

  if (projection.chartType === 'bar' && projection.horizontal) {
    const hPadLeft = 96;
    const hPadRight = 24;
    const hPadTop = 20;
    const hPadBottom = 36;
    const hPlotW = Math.max(100, width - hPadLeft - hPadRight);
    const hPlotH = Math.max(80, height - hPadTop - hPadBottom);

    let hMin = BigInt(0);
    let hMax = BigInt(0);
    for (const e of numericEntries) {
      if (e.scaled < hMin) hMin = e.scaled;
      if (e.scaled > hMax) hMax = e.scaled;
    }
    const hSpan = hMax - hMin;
    const xForScaled = (s: bigint): number => {
      if (hSpan === BigInt(0)) return hPadLeft + hPlotW / 2;
      const ratio = bigIntRatio(s - hMin, hSpan);
      return hPadLeft + ratio * hPlotW;
    };
    const zeroX = xForScaled(BigInt(0));
    const hParts: string[] = [header];
    hParts.push(
      `<line x1="${fmtCoord(zeroX)}" y1="${hPadTop}" x2="${fmtCoord(zeroX)}" y2="${hPadTop + hPlotH}" stroke="#94a3b8" stroke-width="1" />`
    );
    hParts.push(
      `<line x1="${hPadLeft}" y1="${hPadTop + hPlotH}" x2="${hPadLeft + hPlotW}" y2="${hPadTop + hPlotH}" stroke="#cbd5e1" stroke-width="1" />`
    );
    hParts.push(
      `<text x="${hPadLeft}" y="${hPadTop + hPlotH + 16}" text-anchor="start" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(hMin))}</text>`
    );
    hParts.push(
      `<text x="${hPadLeft + hPlotW}" y="${hPadTop + hPlotH + 16}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(hMax))}</text>`
    );
    const rowStep = hPlotH / numericEntries.length;
    const barH = Math.max(8, Math.min(32, rowStep * 0.68));
    for (let i = 0; i < numericEntries.length; i += 1) {
      const entry = numericEntries[i];
      const cy = hPadTop + rowStep * i + rowStep / 2;
      const valX = xForScaled(entry.scaled);
      const rectX = Math.min(valX, zeroX);
      const rectW = Math.max(1, Math.abs(valX - zeroX));
      hParts.push(
        `<rect x="${fmtCoord(rectX)}" y="${fmtCoord(cy - barH / 2)}" width="${fmtCoord(rectW)}" height="${fmtCoord(barH)}" rx="3" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></rect>`
      );
      hParts.push(
        `<text x="${hPadLeft - 8}" y="${fmtCoord(cy + 4)}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(entry.bucket.label.slice(0, 14))}</text>`
      );
    }
    hParts.push('</svg>');
    return hParts.join('');
  }

  // Bar & Line chart layout with exact BigInt domain scaling.
  const padLeft = 56;
  const padRight = 20;
  const padTop = 24;
  const padBottom = 46;
  const plotW = Math.max(100, width - padLeft - padRight);
  const plotH = Math.max(80, height - padTop - padBottom);

  let domainMin = BigInt(0);
  let domainMax = BigInt(0);
  for (const e of numericEntries) {
    if (e.scaled < domainMin) domainMin = e.scaled;
    if (e.scaled > domainMax) domainMax = e.scaled;
  }
  const span = domainMax - domainMin;
  const yForScaled = (s: bigint): number => {
    if (span === BigInt(0)) return padTop + plotH / 2;
    const ratio = bigIntRatio(domainMax - s, span);
    return padTop + ratio * plotH;
  };
  const zeroY = yForScaled(BigInt(0));

  const parts: string[] = [header];
  // Baseline & gridlines
  parts.push(
    `<line x1="${padLeft}" y1="${fmtCoord(zeroY)}" x2="${padLeft + plotW}" y2="${fmtCoord(zeroY)}" stroke="#94a3b8" stroke-width="1" />`
  );
  parts.push(
    `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#cbd5e1" stroke-width="1" />`
  );
  parts.push(
    `<text x="${padLeft - 6}" y="${padTop + 4}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(domainMax))}</text>`
  );
  parts.push(
    `<text x="${padLeft - 6}" y="${padTop + plotH}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(domainMin))}</text>`
  );

  const step = plotW / numericEntries.length;

  if (projection.chartType === 'line') {
    const coords = numericEntries.map((entry, i) => ({
      entry,
      x: padLeft + step * i + step / 2,
      y: yForScaled(entry.scaled),
    }));
    const pointStr = coords
      .map((pt) => `${fmtCoord(pt.x)},${fmtCoord(pt.y)}`)
      .join(' ');
    parts.push(
      `<polyline fill="none" stroke="${sanitizeXmlText(palette[0])}" stroke-width="2.5" points="${pointStr}" />`
    );
    for (const pt of coords) {
      parts.push(
        `<circle cx="${fmtCoord(pt.x)}" cy="${fmtCoord(pt.y)}" r="4" fill="${sanitizeXmlText(palette[0])}"><title>${sanitizeXmlText(pt.entry.bucket.label)}: ${sanitizeXmlText(pt.entry.bucket.display)}</title></circle>`
      );
      parts.push(
        `<text x="${fmtCoord(pt.x)}" y="${padTop + plotH + 18}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(pt.entry.bucket.label.slice(0, 12))}</text>`
      );
    }
  } else {
    const barW = Math.max(8, Math.min(48, step * 0.68));
    for (let i = 0; i < numericEntries.length; i += 1) {
      const entry = numericEntries[i];
      const cx = padLeft + step * i + step / 2;
      const valY = yForScaled(entry.scaled);
      const rectY = Math.min(valY, zeroY);
      const rectH = Math.max(1, Math.abs(valY - zeroY));
      parts.push(
        `<rect x="${fmtCoord(cx - barW / 2)}" y="${fmtCoord(rectY)}" width="${fmtCoord(barW)}" height="${fmtCoord(rectH)}" rx="3" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></rect>`
      );
      parts.push(
        `<text x="${fmtCoord(cx)}" y="${padTop + plotH + 18}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(entry.bucket.label.slice(0, 12))}</text>`
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}
