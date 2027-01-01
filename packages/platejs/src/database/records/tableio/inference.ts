import { formatIsoDate, parseIsoDate } from '../records/dates';
import {
  isScalarColumn,
  type RelationalTableSchema,
} from '../records/relations';
import { formatScaledDecimal, parseDecimalToScaled } from '../records/scalars';
import { isValidTableIoColumnId, makeValidTableIoColumnId } from './columns';
import type {
  TableIoColumnMapping,
  TableIoDetectedFormula,
  TableIoInferredColumn,
  TableStreamEvent,
} from './tables';

/** Structured payload carrying `decimalComma`, `existingIds` for the edge-safe engine. */
export type InferTableColumnsOptions = Readonly<{
  decimalComma?: boolean;
  existingIds?: ReadonlySet<string>;
}>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
/** A date with any time behind it, whether or not the time exists. */
const ISO_DATE_RE =
  /^(\d{4}-\d{2}-\d{2})(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER_RE = /^(?:(-?)([$€£])\s*)?([+-]?)\s*(\d[\d.,\s]*)(%?)$/;
const COMMA_GROUPS_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const DOT_GROUPS_RE = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/;
const TRUE_RE = /^(?:true|yes|checked)$/i;
const FALSE_RE = /^(?:false|no|unchecked)$/i;

export function parseFormattedNumberString(
  raw: string,
  decimalComma = false
): {
  currencySymbol?: '$' | '€' | '£';
  isInteger: boolean;
  isPercent: boolean;
  scaled: bigint;
  value: string;
} | null {
  const text = raw.trim();
  // An account number that starts with zero is no number.
  if (/^0\d+$/.test(text)) return null;
  const inner = /^\((.+)\)$/s.exec(text)?.[1].trim();
  const match = NUMBER_RE.exec(inner ?? text);
  if (!match) return null;
  const [, outerSign, currency, sign, body, percent] = match;
  if (currency && percent) return null;
  let digits = body.replaceAll(/\s/g, '');
  // Neither is a card or tracking number, which has too many digits and no format.
  if (!currency && !percent && /^\d{16,}$/.test(digits)) return null;
  if ((decimalComma ? DOT_GROUPS_RE : COMMA_GROUPS_RE).test(digits)) {
    digits = digits.replaceAll(decimalComma ? '.' : ',', '');
  }
  if (decimalComma) digits = digits.replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(digits)) return null;
  const minuses = [inner !== undefined, outerSign === '-', sign === '-'];
  const isNegative = minuses.filter(Boolean).length % 2 === 1;
  const scaled = parseDecimalToScaled(`${isNegative ? '-' : ''}${digits}`);
  if (scaled === null) return null;
  return {
    currencySymbol: currency as '$' | '€' | '£' | undefined,
    isInteger: !digits.includes('.'),
    isPercent: percent === '%',
    scaled,
    value: formatScaledDecimal(scaled),
  };
}

export function parseBooleanString(raw: string): boolean | null {
  const text = raw.trim();
  if (TRUE_RE.test(text)) return true;
  return FALSE_RE.test(text) ? false : null;
}

export function parseStrictIsoDateString(raw: string): string | null {
  const day = parseIsoDate(ISO_DATE_RE.exec(raw.trim())?.[1]);
  return day === null ? null : formatIsoDate(day);
}

/** Drops the digits that a binary float adds past the 15 that Excel keeps. */
export function normalizeExcelFloatString(raw: string): string {
  const text = raw.trim();
  const isShort =
    /^-?\d+(?:\.\d+)?$/.test(text) && text.replaceAll(/[-.]/g, '').length <= 15;
  const value = Number(text);
  if (isShort || !Number.isFinite(value)) return text;
  return String(Number(value.toPrecision(15)));
}

const TEXT_PATTERNS = [
  ['date', 'date', (text: string) => parseStrictIsoDateString(text) !== null],
  ['email', 'text', (text: string) => EMAIL_RE.test(text)],
  ['url', 'text', (text: string) => URL_RE.test(text)],
] as const;
/** How many of the values must have a type before the column has it. */
const MIN_SHARE = 0.9;

function inferKind(
  values: readonly string[],
  distinct: readonly string[],
  decimalComma: boolean
): Pick<
  TableIoInferredColumn,
  'confidence' | 'currencySymbol' | 'formatHint' | 'kind' | 'selectOptions'
> {
  if (!values.length) {
    return { confidence: 0.5, formatHint: 'plain', kind: 'text' };
  }
  if (values.every((text) => parseBooleanString(text) !== null)) {
    return { confidence: 1, formatHint: 'plain', kind: 'boolean' };
  }
  const shareOf = (hits: readonly unknown[]) => hits.length / values.length;
  const confidenceOf = (hits: readonly unknown[]) =>
    Number(shareOf(hits).toFixed(2));
  const numbers = values.flatMap(
    (text) => parseFormattedNumberString(text, decimalComma) ?? []
  );
  if (shareOf(numbers) >= MIN_SHARE) {
    const amounts = numbers.filter((number) => number.currencySymbol);
    const percents = numbers.filter((number) => number.isPercent);
    const isInteger = numbers.every((number) => number.isInteger);
    return {
      confidence: confidenceOf(numbers),
      ...(amounts.length && { currencySymbol: amounts[0].currencySymbol }),
      formatHint:
        shareOf(amounts) >= 0.5
          ? 'currency'
          : shareOf(percents) >= 0.5
            ? 'percent'
            : isInteger
              ? 'integer'
              : 'plain',
      kind: 'number',
    };
  }
  for (const [formatHint, kind, test] of TEXT_PATTERNS) {
    const hits = values.filter(test);
    if (shareOf(hits) >= MIN_SHARE) {
      return { confidence: confidenceOf(hits), formatHint, kind };
    }
  }
  const isSelect =
    values.length >= 3 &&
    distinct.length >= 2 &&
    distinct.length <= 12 &&
    shareOf(distinct) <= 0.6 &&
    distinct.every((text) => text.length <= 48);
  return isSelect
    ? {
        confidence: 0.85,
        formatHint: 'select',
        kind: 'select',
        selectOptions: [...distinct].sort(),
      }
    : { confidence: 1, formatHint: 'plain', kind: 'text' };
}

/** Runs infer table columns from `headers`, `rows`, `options` within the edge-safe engine. */
export function inferTableColumns(
  headers: readonly string[],
  rows: ReadonlyArray<Readonly<Record<string, string>>>,
  options?: InferTableColumnsOptions
): readonly TableIoInferredColumn[] {
  const usedIds = new Set(
    Array.from(options?.existingIds ?? [], (id) => id.toLowerCase())
  );
  return headers.map((header, index) => {
    const values = rows.flatMap((row) => {
      const text = Object.hasOwn(row, header) ? (row[header] ?? '').trim() : '';
      return text || [];
    });
    const distinct = [...new Set(values)].slice(0, 64);
    return {
      ...inferKind(values, distinct, options?.decimalComma === true),
      distinctCount: distinct.length,
      header,
      id: makeValidTableIoColumnId(header, usedIds, index),
      nonEmptyCount: values.length,
      sampleValues: values.slice(0, 3),
    };
  });
}

/** Gives each column a name of its own. A header that repeats gets a number that no other column has. */
function deduplicateHeaders(
  cells: ReadonlyArray<string | undefined>
): readonly string[] {
  const headers = Array.from(
    cells,
    (cell, index) => cell?.trim() || `Column ${index + 1}`
  );
  const taken = new Set(headers.map((header) => header.toLowerCase()));
  const counts = new Map<string, number>();
  return headers.map((header) => {
    const key = header.toLowerCase();
    let count = (counts.get(key) ?? 0) + 1;
    while (count > 1 && taken.has(`${key} (${count})`)) count += 1;
    counts.set(key, count);
    return count === 1 ? header : `${header} (${count})`;
  });
}

/** Makes a table of what a codec reads. Without `headers`, they are in the first row. */
export function collectTable(
  events: Iterable<TableStreamEvent>,
  options: Readonly<{
    decimalComma?: boolean;
    headers?: readonly string[];
  }> = {}
) {
  let { headers } = options;
  const detectedFormulas: TableIoDetectedFormula[] = [];
  const rows: Array<Readonly<Record<string, string>>> = [];
  const rowMissingHeaders: Array<ReadonlySet<string>> = [];
  for (const event of events) {
    if (event.kind === 'formula') {
      detectedFormulas.push(event.formula);
      continue;
    }
    const { cells } = event;
    if (!headers) {
      headers = deduplicateHeaders(cells);
      continue;
    }
    const row: Record<string, string> = Object.create(null);
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? '';
    });
    rows.push(row);
    rowMissingHeaders.push(
      new Set(headers.filter((_, index) => cells[index] === undefined))
    );
  }
  headers ??= [];
  const inferredColumns = inferTableColumns(headers, rows, options);
  return {
    detectedFormulas,
    headers,
    inferredColumns,
    rowMissingHeaders,
    rows,
  };
}

/** Runs suggest column mappings from `inferred`, `existingSchema` within the edge-safe engine. */
export function suggestColumnMappings(
  inferred: readonly TableIoInferredColumn[],
  existingSchema?: RelationalTableSchema
): readonly TableIoColumnMapping[] {
  const existing = existingSchema?.columns ?? [];
  const scalars = existing.filter(isScalarColumn);
  const usedIds = new Set(existing.map(({ id }) => id.toLowerCase()));
  const assigned = new Set<string>();
  const keyOf = (name: string) => name.trim().toLowerCase();
  const slugOf = (name: string) => keyOf(name).replaceAll(/[^a-z0-9]+/g, '_');

  return inferred.map((column, index) => {
    const { formatHint, header, kind, readOnly } = column;
    const mapping = { formatHint, skip: false, sourceHeader: header };
    const added = { ...mapping, targetKind: kind, targetLabel: header };
    if (readOnly) return { ...added, skip: true, targetColumnId: column.id };
    const [key, slug] = [keyOf(header), slugOf(header)];
    const match =
      scalars.findLast(({ id }) => id.toLowerCase() === keyOf(column.id)) ??
      scalars.findLast(({ id }) => id.toLowerCase() === key) ??
      scalars.findLast(({ name }) => keyOf(name) === key) ??
      scalars.findLast(({ name }) => slug !== '' && slugOf(name) === slug);
    if (match && !assigned.has(match.id)) {
      assigned.add(match.id);
      return {
        ...mapping,
        targetColumnId: match.id,
        targetKind: match.kind,
        targetLabel: match.name,
      };
    }
    let targetColumnId = column.id;
    const isFree = !usedIds.has(targetColumnId.toLowerCase());
    if (isFree && isValidTableIoColumnId(targetColumnId)) {
      usedIds.add(targetColumnId.toLowerCase());
    } else {
      targetColumnId = makeValidTableIoColumnId(header, usedIds, index);
    }
    return { ...added, targetColumnId };
  });
}
