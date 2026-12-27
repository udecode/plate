import { formatIsoDate, parseIsoDate } from '../records/dates';
import type {
  RelationalScalarColumnDef,
  RelationalTableSchema,
} from '../records/relations';
import { formatScaledDecimal, parseDecimalToScaled } from '../records/scalars';
import { isValidTableIoColumnId, makeValidTableIoColumnId } from './columns';
import type {
  TableIoColumnFormatHint,
  TableIoColumnMapping,
  TableIoInferredColumn,
} from './tables';

/** Structured payload carrying `decimalComma`, `existingIds` for the edge-safe engine. */
export type InferTableColumnsOptions = Readonly<{
  decimalComma?: boolean;
  existingIds?: ReadonlySet<string>;
}>;

// Column-to-property inference & exact decimal/date parsing

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

const ISO_DATE_STRICT_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const LEADING_ZERO_ID_RE = /^0\d+$/;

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
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (LEADING_ZERO_ID_RE.test(trimmed)) return null;

  let s = trimmed;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')') && s.length >= 3) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  let currencySymbol: '$' | '€' | '£' | undefined;
  let isPercent = false;

  if (s.startsWith('-$') || s.startsWith('-€') || s.startsWith('-£')) {
    negative = !negative;
    currencySymbol = s[1] as '$' | '€' | '£';
    s = s.slice(2).trim();
  } else if (s.startsWith('$') || s.startsWith('€') || s.startsWith('£')) {
    currencySymbol = s[0] as '$' | '€' | '£';
    s = s.slice(1).trim();
  } else if (s.endsWith('%')) {
    isPercent = true;
    s = s.slice(0, -1).trim();
  }

  if (s.startsWith('+')) {
    s = s.slice(1).trim();
  } else if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }

  if (!s) return null;

  // Reject bare digit strings > 15 digits (credit cards, tracking IDs) when unformatted.
  const digitsOnly = s.replaceAll(/[.,\s_]/g, '');
  if (!/^\d+$/.test(digitsOnly)) return null;
  if (
    !currencySymbol &&
    !isPercent &&
    !s.includes('.') &&
    !s.includes(',') &&
    digitsOnly.length > 15
  ) {
    return null;
  }

  let normalized = s.replaceAll(/\s/g, '');
  if (decimalComma) {
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(normalized)) {
      normalized = normalized.replaceAll('.', '').replace(',', '.');
    } else if (/^\d+,\d+$/.test(normalized)) {
      normalized = normalized.replace(',', '.');
    } else if (normalized.includes(',')) {
      return null;
    }
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(normalized)) {
    normalized = normalized.replaceAll(',', '');
  } else if (normalized.includes(',')) {
    return null;
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const signed = negative ? `-${normalized}` : normalized;
  const scaled = parseDecimalToScaled(signed);
  if (scaled === null) return null;

  const isInteger = !normalized.includes('.');
  return {
    currencySymbol,
    isInteger,
    isPercent,
    scaled,
    value: formatScaledDecimal(scaled),
  };
}

export function parseBooleanString(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === 'checked') return true;
  if (lower === 'false' || lower === 'no' || lower === 'unchecked') {
    return false;
  }
  return null;
}

export function parseStrictIsoDateString(raw: string): string | null {
  const trimmed = raw.trim();
  const m = ISO_DATE_STRICT_RE.exec(trimmed);
  if (!m) return null;
  const datePart = `${m[1]}-${m[2]}-${m[3]}`;
  const dayNum = parseIsoDate(datePart);
  if (dayNum === null) return null;
  return formatIsoDate(dayNum);
}

/** Runs infer table columns from `headers`, `rows`, `options` within the edge-safe engine. */
export function inferTableColumns(
  headers: readonly string[],
  rows: ReadonlyArray<Readonly<Record<string, string>>>,
  options?: InferTableColumnsOptions
): readonly TableIoInferredColumn[] {
  const usedIds = new Set<string>(
    options?.existingIds
      ? [...options.existingIds].map((id) => id.toLowerCase())
      : []
  );
  const decimalComma = options?.decimalComma === true;

  return headers.map((header, idx) => {
    const id = makeValidTableIoColumnId(header, usedIds, idx);
    const nonEmpty: string[] = [];
    const distinct = new Set<string>();

    for (const row of rows) {
      const val = Object.hasOwn(row, header) ? (row[header] ?? '').trim() : '';
      if (!val) continue;
      nonEmpty.push(val);
      if (distinct.size < 64) distinct.add(val);
    }

    const sampleValues = nonEmpty.slice(0, 3);
    const nonEmptyCount = nonEmpty.length;
    const distinctCount = distinct.size;

    if (nonEmptyCount === 0) {
      return {
        confidence: 0.5,
        distinctCount: 0,
        formatHint: 'plain',
        header,
        id,
        kind: 'text',
        nonEmptyCount: 0,
        sampleValues: [],
      };
    }

    let boolHits = 0;
    let numHits = 0;
    let intHits = 0;
    let currencyHits = 0;
    let percentHits = 0;
    let dateHits = 0;
    let emailHits = 0;
    let urlHits = 0;
    let currencySymbol: '$' | '€' | '£' | undefined;

    for (const val of nonEmpty) {
      if (parseBooleanString(val) !== null) boolHits += 1;
      const num = parseFormattedNumberString(val, decimalComma);
      if (num !== null) {
        numHits += 1;
        if (num.isInteger) intHits += 1;
        if (num.currencySymbol) {
          currencyHits += 1;
          currencySymbol ??= num.currencySymbol;
        }
        if (num.isPercent) percentHits += 1;
      }
      if (parseStrictIsoDateString(val) !== null) dateHits += 1;
      if (EMAIL_RE.test(val)) emailHits += 1;
      if (URL_RE.test(val)) urlHits += 1;
    }

    const ratio = (hits: number) => hits / nonEmptyCount;

    if (boolHits === nonEmptyCount) {
      return {
        confidence: 1,
        distinctCount,
        formatHint: 'plain',
        header,
        id,
        kind: 'boolean',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(numHits) >= 0.9) {
      let formatHint: TableIoColumnFormatHint = 'plain';
      if (currencyHits > 0 && ratio(currencyHits) >= 0.5) {
        formatHint = 'currency';
      } else if (percentHits > 0 && ratio(percentHits) >= 0.5) {
        formatHint = 'percent';
      } else if (intHits === numHits) {
        formatHint = 'integer';
      }
      return {
        confidence: Number(ratio(numHits).toFixed(2)),
        ...(currencySymbol ? { currencySymbol } : {}),
        distinctCount,
        formatHint,
        header,
        id,
        kind: 'number',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(dateHits) >= 0.9) {
      return {
        confidence: Number(ratio(dateHits).toFixed(2)),
        distinctCount,
        formatHint: 'date',
        header,
        id,
        kind: 'date',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(emailHits) >= 0.9) {
      return {
        confidence: Number(ratio(emailHits).toFixed(2)),
        distinctCount,
        formatHint: 'email',
        header,
        id,
        kind: 'text',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(urlHits) >= 0.9) {
      return {
        confidence: Number(ratio(urlHits).toFixed(2)),
        distinctCount,
        formatHint: 'url',
        header,
        id,
        kind: 'text',
        nonEmptyCount,
        sampleValues,
      };
    }

    const maxDistinctLen = [...distinct].reduce(
      (max, v) => Math.max(max, v.length),
      0
    );
    if (
      nonEmptyCount >= 3 &&
      distinctCount >= 2 &&
      distinctCount <= 12 &&
      distinctCount / nonEmptyCount <= 0.6 &&
      maxDistinctLen <= 48
    ) {
      return {
        confidence: 0.85,
        distinctCount,
        formatHint: 'select',
        header,
        id,
        kind: 'select',
        nonEmptyCount,
        sampleValues,
        selectOptions: [...distinct].sort(),
      };
    }

    return {
      confidence: 1,
      distinctCount,
      formatHint: 'plain',
      header,
      id,
      kind: 'text',
      nonEmptyCount,
      sampleValues,
    };
  });
}

/** Runs suggest column mappings from `inferred`, `existingSchema` within the edge-safe engine. */
export function suggestColumnMappings(
  inferred: readonly TableIoInferredColumn[],
  existingSchema?: RelationalTableSchema
): readonly TableIoColumnMapping[] {
  const existingScalarCols = (existingSchema?.columns ?? []).filter(
    (col): col is RelationalScalarColumnDef =>
      col.kind === 'boolean' ||
      col.kind === 'date' ||
      col.kind === 'number' ||
      col.kind === 'select' ||
      col.kind === 'text'
  );
  const computedIds = new Set(
    (existingSchema?.columns ?? [])
      .filter(
        (col) =>
          col.kind === 'formula' ||
          col.kind === 'lookup' ||
          col.kind === 'rollup' ||
          col.kind === 'relation'
      )
      .map((col) => col.id.toLowerCase())
  );
  const existingAllIds = new Set(
    (existingSchema?.columns ?? []).map((col) => col.id.toLowerCase())
  );

  const byId = new Map<string, RelationalScalarColumnDef>();
  const byName = new Map<string, RelationalScalarColumnDef>();
  const bySlug = new Map<string, RelationalScalarColumnDef>();

  for (const col of existingScalarCols) {
    byId.set(col.id.toLowerCase(), col);
    byName.set(col.name.trim().toLowerCase(), col);
    const slug = col.name
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '_');
    if (slug) bySlug.set(slug, col);
  }

  const assignedTargets = new Set<string>();
  const usedNewIds = new Set<string>(existingAllIds);

  return inferred.map((col, idx) => {
    if (col.readOnly) {
      return {
        formatHint: col.formatHint,
        skip: true,
        sourceHeader: col.header,
        targetColumnId: col.id,
        targetKind: col.kind,
        targetLabel: col.header,
      };
    }

    const headerKey = col.header.trim().toLowerCase();
    const headerSlug = headerKey.replaceAll(/[^a-z0-9]+/g, '_');
    const matched =
      byId.get(col.id.toLowerCase()) ??
      byId.get(headerKey) ??
      byName.get(headerKey) ??
      bySlug.get(headerSlug);

    if (matched && !assignedTargets.has(matched.id.toLowerCase())) {
      assignedTargets.add(matched.id.toLowerCase());
      return {
        formatHint: col.formatHint,
        skip: false,
        sourceHeader: col.header,
        targetColumnId: matched.id,
        targetKind: matched.kind,
        targetLabel: matched.name,
      };
    }

    let targetId = col.id;
    if (
      computedIds.has(targetId.toLowerCase()) ||
      assignedTargets.has(targetId.toLowerCase()) ||
      usedNewIds.has(targetId.toLowerCase()) ||
      !isValidTableIoColumnId(targetId)
    ) {
      targetId = makeValidTableIoColumnId(col.header, usedNewIds, idx);
    } else {
      usedNewIds.add(targetId.toLowerCase());
    }
    assignedTargets.add(targetId.toLowerCase());

    return {
      formatHint: col.formatHint,
      skip: false,
      sourceHeader: col.header,
      targetColumnId: targetId,
      targetKind: col.kind,
      targetLabel: col.header,
    };
  });
}

export function normalizeExcelFloatString(raw: string): string {
  const trimmed = raw.trim();
  if (
    /^-?\d+(?:\.\d+)?$/.test(trimmed) &&
    trimmed.replace('-', '').replace('.', '').length <= 15
  ) {
    return trimmed;
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return trimmed;
  const rounded = Number(n.toPrecision(15));
  return String(rounded);
}
