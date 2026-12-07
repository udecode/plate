/** Allowed formula error code values ('#BUDGET!' | '#CYCLE!' | '#DIV/0!' | '#N/A' | '#NAME?' (7 variants)) in the records formula and workbook engine. */
export type FormulaErrorCode =
  | '#BUDGET!'
  | '#CYCLE!'
  | '#DIV/0!'
  | '#N/A'
  | '#NAME?'
  | '#REF!'
  | '#VALUE!';

/** Structured payload carrying `kind`, `value` for the records formula and workbook engine. */
export type DecimalValue = Readonly<{
  kind: 'decimal';
  value: string;
}>;

/** Structured payload carrying `error` for the records formula and workbook engine. */
export type FormulaErrorValue = Readonly<{
  error: FormulaErrorCode;
}>;

/** Discriminated union of 6 formula scalar shapes in the records formula and workbook engine. */
export type FormulaScalar =
  | DecimalValue
  | FormulaErrorValue
  | boolean
  | null
  | readonly FormulaScalar[]
  | string;

/** Structured payload carrying `kind`, `name`, `refKind`, `sheet` for the records formula and workbook engine. */
export type FormulaDependency = Readonly<{
  kind: 'cell' | 'field' | 'formula' | 'implied' | 'range' | 'sheet' | 'this';
  name: string;
  refKind?: 'cell' | 'column' | 'range' | 'ref';
  sheet?: string;
}>;

/** Allowed ledger summary kind values ('avg' | 'count' | 'max' | 'min' | 'sum') in the records formula and workbook engine. */
export type LedgerSummaryKind = 'avg' | 'count' | 'max' | 'min' | 'sum';

/** Structured payload carrying `maxAstDepth`, `maxConcatLength`, `maxExpressionLength`, `maxSteps` for the records formula and workbook engine. */
export type FormulaLimits = Readonly<{
  maxAstDepth?: number;
  maxConcatLength?: number;
  maxExpressionLength?: number;
  maxSteps?: number;
}>;

/** Discriminated union of 14 formula ast node shapes in the records formula and workbook engine. */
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

/** Discriminated union of 2 formula parse result shapes in the records formula and workbook engine. */
export type FormulaParseResult =
  | Readonly<{ ast: FormulaAstNode; ok: true }>
  | Readonly<{ error: FormulaErrorCode; message: string; ok: false }>;

export type FormulaMatrixValue = Readonly<{
  colCount: number;
  kind: 'matrix';
  rowCount: number;
  rows: ReadonlyArray<readonly FormulaScalar[]>;
}>;

/** Structured payload carrying `display`, `steps`, `value` for the records formula and workbook engine. */
export type FormulaEvalResult = Readonly<{
  display: string;
  steps: number;
  value: FormulaScalar;
}>;

/** Structured payload carrying `authored`, `children`, `colSpan`, `header`, `id`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `col`, `colSpan`, `display`, `error`, `formula`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `avg`, `col`, `count`, `header`, `max`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `authoredMode`, `headerRow`, `limits` for the records formula and workbook engine. */
export type LedgerEvaluateOptions = Readonly<{
  authoredMode?: 'accepted' | 'all' | 'original';
  headerRow?: boolean;
  limits?: FormulaLimits;
}>;

/** Structured payload carrying `budgetExceeded`, `cellByCoord`, `cellByRef`, `colCount`, `columnHeaders`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `backlinks`, `ext`, `folder`, `links`, `mtime`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `currentFile`, `file`, `maxEvalDepth`, `resolveCell`, `resolveField`, and more for the records formula and workbook engine. */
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

/** Discriminated union of 5 record field value shapes in the records formula and workbook engine. */
export type RecordFieldValue =
  | DecimalValue
  | boolean
  | null
  | readonly string[]
  | string;

/** Structured payload carrying `file`, `id`, `properties` for the records formula and workbook engine. */
export type WorkspaceRecord = Readonly<{
  file: WorkspaceFileMeta;
  id: string;
  properties: Readonly<Record<string, RecordFieldValue>>;
}>;

/** Structured payload carrying `format`, `value` for the records formula and workbook engine. */
export type FrontmatterBlockInput = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

/** Structured payload carrying `file`, `frontmatter`, `id`, `markdown` for the records formula and workbook engine. */
export type FrontmatterRecordInput = Readonly<{
  file?: Partial<WorkspaceFileMeta>;
  frontmatter?: FrontmatterBlockInput | null;
  id?: string;
  markdown?: string;
}>;

/** Structured payload carrying `diagnostics`, `record` for the records formula and workbook engine. */
export type WorkspaceRecordResult = Readonly<{
  diagnostics: readonly string[];
  record: WorkspaceRecord;
}>;

/** Discriminated union of 4 bases filter node shapes in the records formula and workbook engine. */
export type BasesFilterNode =
  | string
  | Readonly<{ and: readonly BasesFilterNode[] }>
  | Readonly<{ not: readonly BasesFilterNode[] }>
  | Readonly<{ or: readonly BasesFilterNode[] }>;

/** Structured payload carrying `direction`, `property` for the records formula and workbook engine. */
export type BasesSortRule = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

/** Structured payload carrying `direction`, `property` for the records formula and workbook engine. */
export type BasesGroupBy = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

/** Allowed bases view type values ('board' | 'calendar' | 'cards' | 'chart' | 'gallery' (9 variants)) in the records formula and workbook engine. */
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

/** Allowed timeline dependency type values ('FF' | 'FS' | 'SF' | 'SS') in the records formula and workbook engine. */
export type TimelineDependencyType = 'FF' | 'FS' | 'SF' | 'SS';

/** Allowed timeline zoom scale values ('day' | 'month' | 'quarter' | 'week') in the records formula and workbook engine. */
export type TimelineZoomScale = 'day' | 'month' | 'quarter' | 'week';

/** Structured payload carrying `cascadeMode`, `colorField`, `dependencyField`, `endField`, `milestoneField`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `anchorDate`, `dateField`, `endDateField`, `maxChipsPerDay`, `mode`, and more for the records formula and workbook engine. */
export type BasesCalendarConfig = Readonly<{
  anchorDate?: string;
  dateField?: string;
  endDateField?: string;
  maxChipsPerDay?: number;
  mode?: 'month' | 'week';
  month?: string;
  weekStart?: 'monday' | 'sunday';
}>;

/** Structured payload carrying `aspectRatio`, `coverField`, `fit` for the records formula and workbook engine. */
export type BasesGalleryConfig = Readonly<{
  aspectRatio?: '1:1' | '16:9' | '4:3';
  coverField?: string;
  fit?: 'contain' | 'cover';
}>;

/** Structured payload carrying `agg`, `colFields`, `maxCells`, `rowFields`, `showColTotals`, and more for the records formula and workbook engine. */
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

/** Allowed bases chart type values ('bar' | 'donut' | 'line') in the records formula and workbook engine. */
export type BasesChartType = 'bar' | 'donut' | 'line';

/** Structured payload carrying `agg`, `chartType`, `cumulative`, `horizontal`, `maxBuckets`, and more for the records formula and workbook engine. */
export type BasesChartConfig = Readonly<{
  agg: LedgerSummaryKind;
  chartType: BasesChartType;
  cumulative?: boolean;
  horizontal?: boolean;
  maxBuckets?: number;
  xField: string;
  yField?: string;
}>;

/** Structured payload carrying `displayName`, `format` for the records formula and workbook engine. */
export type BasesPropertyMeta = Readonly<{
  displayName?: string;
  format?: string;
}>;

/** Structured payload carrying `calendar`, `chart`, `filters`, `gallery`, `groupBy`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `filters`, `formulas`, `properties`, `summaries`, `views` for the records formula and workbook engine. */
export type BasesQuerySpec = Readonly<{
  filters?: BasesFilterNode;
  formulas?: Readonly<Record<string, string>>;
  properties?: Readonly<Record<string, BasesPropertyMeta>>;
  summaries?: Readonly<Record<string, string>>;
  views: readonly BasesViewSpec[];
}>;

/** Structured payload carrying `diagnostics`, `ok`, `spec` for the records formula and workbook engine. */
export type BasesParseResult = Readonly<{
  diagnostics: readonly string[];
  ok: boolean;
  spec: BasesQuerySpec;
}>;

/** Structured payload carrying `currentRecord`, `explicitEmptyOrder`, `limits`, `precomputedFormulas`, `search`, and more for the records formula and workbook engine. */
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

/** Structured payload carrying `file`, `formulas`, `id`, `values` for the records formula and workbook engine. */
export type BasesEvaluatedRow = Readonly<{
  file: WorkspaceFileMeta;
  formulas: Readonly<Record<string, FormulaScalar>>;
  id: string;
  values: Readonly<Record<string, FormulaScalar>>;
}>;

/** Structured payload carrying `key`, `label`, `rows` for the records formula and workbook engine. */
export type BasesBoardGroup = Readonly<{
  key: string;
  label: string;
  rows: readonly BasesEvaluatedRow[];
}>;

/** Structured payload carrying `columns`, `columnLabels`, `diagnostics`, `groups`, `projectionRows`, and more for the records formula and workbook engine. */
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

export const SCALE_FACTOR = 1_000_000_000_000n;

// 26 integer digits + 12 fractional digits = DECIMAL(38, 12), blocking BigInt bit-blowup DoS.
const MAX_ABS_SCALED = BigInt(`1${'0'.repeat(38)}`);

export const DEFAULT_MAX_EXPRESSION_LENGTH = 2048;

export const DEFAULT_MAX_AST_DEPTH = 32;

export const DEFAULT_MAX_STEPS = 10_000;

export const DEFAULT_MAX_CONCAT_LENGTH = 16_384;

export const DEFAULT_MAX_EVAL_DEPTH = 64;

export const MAX_YAML_BYTES = 65_536;

export const MAX_YAML_DEPTH = 16;

export const MAX_PMT_PERIODS = 1200;

const PMT_GUARD_SCALE = 48;

export const PMT_ONE_GUARD = BigInt(`1${'0'.repeat(PMT_GUARD_SCALE)}`);

export const PMT_SCALE_DIFF = BigInt(
  `1${'0'.repeat(PMT_GUARD_SCALE - DECIMAL_SCALE)}`
);

export const MAX_ARRAY_RESULT_LENGTH = 2000;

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

/** Returns whether the given input satisfies the blocked property key check in the records formula and workbook engine. */
export function isBlockedPropertyKey(key: string): boolean {
  return BLOCKED_KEYS.has(key);
}

export function isFormulaMatrix(value: unknown): value is FormulaMatrixValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'matrix' &&
    Array.isArray((value as { rows?: unknown }).rows)
  );
}

/** Returns whether the given input satisfies the decimal value check in the records formula and workbook engine. */
export function isDecimalValue(value: unknown): value is DecimalValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'decimal' &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

/** Returns whether the given input satisfies the formula error check in the records formula and workbook engine. */
export function isFormulaError(value: unknown): value is FormulaErrorValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { error?: unknown }).error === 'string'
  );
}

export class BudgetError extends Error {
  readonly code: FormulaErrorCode = '#BUDGET!';

  constructor(message: string) {
    super(message);
    this.name = 'BudgetError';
  }
}

export function assertScaledMagnitude(scaled: bigint): bigint {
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

export function divRoundHalfAwayFromZero(
  numerator: bigint,
  divisor: bigint
): bigint {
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

export const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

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

export function cleanDisplayDecimalString(raw: string): string | null {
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

/** Parses and validates decimal to scaled from `raw` for the records formula and workbook engine. */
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

/** Formats scaled decimal from `scaled`, `fixedDigits` into canonical display or wire text in the records formula and workbook engine. */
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

/** Runs decimal from `value` within the records formula and workbook engine. */
export function decimal(value: string): DecimalValue {
  const scaled = parseDecimalToScaled(value);
  if (scaled === null) {
    throw new Error(`Invalid decimal literal: ${value}`);
  }
  return { kind: 'decimal', value: formatScaledDecimal(scaled) };
}

export function addScaled(a: bigint, b: bigint): bigint {
  return assertScaledMagnitude(a + b);
}

export function subScaled(a: bigint, b: bigint): bigint {
  return assertScaledMagnitude(a - b);
}

export function mulScaled(a: bigint, b: bigint): bigint {
  const product = a * b;
  return assertScaledMagnitude(divRoundHalfAwayFromZero(product, SCALE_FACTOR));
}

export function divScaled(a: bigint, b: bigint): bigint | null {
  if (b === 0n) return null;
  const scaledNum = a * SCALE_FACTOR;
  return assertScaledMagnitude(divRoundHalfAwayFromZero(scaledNum, b));
}

export function roundScaled(a: bigint, digits: number): bigint {
  const clamped = Math.max(0, Math.min(DECIMAL_SCALE, Math.trunc(digits)));
  if (clamped >= DECIMAL_SCALE) return a;
  const factor = pow10(DECIMAL_SCALE - clamped);
  return assertScaledMagnitude(divRoundHalfAwayFromZero(a, factor) * factor);
}

/** Runs scalar to scaled from `value` within the records formula and workbook engine. */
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

/** Formats formula scalar from `value` into canonical display or wire text in the records formula and workbook engine. */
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

/** Formats rounded decimal from `value`, `digits` into canonical display or wire text in the records formula and workbook engine. */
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

/** Normalizes canonical scalar from `value` for safe handling in the records formula and workbook engine. */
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
