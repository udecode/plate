import { isPrototypeKey, isRecord } from '../../../internal/engine-kit';
import type { DecimalValue as Exact, ScalarValue } from '../../data';
import { format, parseDecimal } from '../../decimal';
import { isDecimal, isList, toDecimal, truthy, VALUE } from '../../values';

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

export const DEFAULT_MAX_EXPRESSION_LENGTH = 2048;
export const DEFAULT_MAX_AST_DEPTH = 32;
export const DEFAULT_MAX_STEPS = 10_000;
export const DEFAULT_MAX_CONCAT_LENGTH = 16_384;
export const DEFAULT_MAX_EVAL_DEPTH = 64;

/** Returns whether the given input satisfies the blocked property key check in the records formula and workbook engine. */
export const isBlockedPropertyKey = (key: string): boolean =>
  isPrototypeKey(key);

export const isFormulaMatrix = (value: unknown): value is FormulaMatrixValue =>
  isRecord(value) && value.kind === 'matrix' && Array.isArray(value.rows);

/** Returns whether the given input satisfies the decimal value check in the records formula and workbook engine. */
export const isDecimalValue = (value: unknown): value is DecimalValue =>
  isRecord(value) &&
  value.kind === 'decimal' &&
  typeof value.value === 'string';

/** Returns whether the given input satisfies the formula error check in the records formula and workbook engine. */
export const isFormulaError = (value: unknown): value is FormulaErrorValue =>
  isRecord(value) && typeof value.error === 'string';

/** Whether a formula gave up on a value, or on an item of it. */
export const isOverBudget = (value: FormulaScalar): boolean =>
  Array.isArray(value)
    ? value.some(isOverBudget)
    : isFormulaError(value) && value.error === '#BUDGET!';

/** What the formula functions compute with. */
export function toValue(scalar: FormulaScalar): ScalarValue {
  if (Array.isArray(scalar)) return scalar.map(toValue);
  if (isDecimalValue(scalar)) return parseDecimal(scalar.value) ?? VALUE;
  return scalar as FormulaErrorValue | boolean | string | null;
}
export const wireDecimal = (value: Exact): DecimalValue => ({
  kind: 'decimal',
  value: format(value),
});
/** What a cell of an evaluation holds. */
export function toScalar(value: ScalarValue): FormulaScalar {
  if (typeof value !== 'object' || value === null) return value;
  if (isList(value)) return value.map(toScalar);
  return isDecimal(value) ? wireDecimal(value) : { error: value.error };
}

const scale = ({ m, s }: Exact) => BigInt(m) * 10n ** BigInt(12 - s);
/** Parses and validates decimal to scaled from `raw` for the records formula and workbook engine. */
export function parseDecimalToScaled(raw: string): bigint | null {
  const text = raw.trim();
  const number = /[$,\s]/.test(text) ? null : parseDecimal(text);
  return number && scale(number);
}

/** Formats scaled decimal from `scaled`, `fixedDigits` into canonical display or wire text in the records formula and workbook engine. */
export const formatScaledDecimal = (
  scaled: bigint,
  fixedDigits?: number
): string => format({ m: scaled, s: 12 }, fixedDigits);

/** Runs decimal from `value` within the records formula and workbook engine. */
export function decimal(value: string): DecimalValue {
  const scaled = parseDecimalToScaled(value);
  if (scaled === null) throw new Error(`Invalid decimal literal: ${value}`);
  return { kind: 'decimal', value: formatScaledDecimal(scaled) };
}

/** Runs scalar to scaled from `value` within the records formula and workbook engine. */
export function scalarToScaled(value: FormulaScalar): bigint | null {
  const number = toDecimal(toValue(value));
  return number && scale(number);
}

/** Formats formula scalar from `value` into canonical display or wire text in the records formula and workbook engine. */
export function formatFormulaScalar(value: FormulaScalar): string {
  if (typeof value !== 'object') return String(value ?? '');
  if (Array.isArray(value)) return value.map(formatFormulaScalar).join(', ');
  if (isFormulaError(value)) return value.error;
  return isDecimalValue(value) ? value.value : '';
}

/** Formats rounded decimal from `value`, `digits` into canonical display or wire text in the records formula and workbook engine. */
export function formatRoundedDecimal(value: string, digits = 2): string {
  const point = value.indexOf('.');
  if (point === -1 || value.length - point - 1 <= digits) return value;
  const scaled = parseDecimalToScaled(value);
  if (scaled === null) return value;
  const fixed = formatScaledDecimal(scaled, digits);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/** Normalizes canonical scalar from `value` for safe handling in the records formula and workbook engine. */
export function normalizeCanonicalScalar(value: unknown): FormulaScalar {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(normalizeCanonicalScalar);
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (isFormulaError(value)) return value;
  const number = typeof value === 'number' ? String(value) : null;
  const text = isDecimalValue(value) ? value.value : number;
  const scaled = text === null ? null : parseDecimalToScaled(text);
  return scaled === null
    ? { error: '#VALUE!' }
    : { kind: 'decimal', value: formatScaledDecimal(scaled) };
}

export const isTruthy = (value: FormulaScalar): boolean =>
  truthy(toValue(value));

export function fileProperty(
  file: WorkspaceFileMeta | null | undefined,
  name: string
): FormulaScalar {
  if (!file) return null;
  switch (name) {
    case 'name':
    case 'path':
    case 'folder': {
      return file[name];
    }
    case 'tags':
    case 'links':
    case 'backlinks': {
      return [...(file[name] ?? [])];
    }
    case 'ext': {
      return file.ext ?? 'md';
    }
    case 'mtime': {
      return file.mtime ?? null;
    }
    default: {
      return null;
    }
  }
}
