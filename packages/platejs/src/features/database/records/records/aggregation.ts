import {
  SCALE_FACTOR,
  addScaled,
  divScaled,
  formatScaledDecimal,
  scalarToScaled,
  type DecimalValue,
  type FormulaScalar,
  type LedgerSummaryKind,
} from './scalars';

/** Structured payload carrying `count`, `display`, `numericCount`, `value` for the records formula and workbook engine. */
export type PivotCell = Readonly<{
  count: number;
  display: string;
  numericCount: number;
  value: FormulaScalar;
}>;

export type AggregateAccumulator = {
  budgetExceeded: boolean;
  count: number;
  maxScaled: bigint | null;
  minScaled: bigint | null;
  numericCount: number;
  sumScaled: bigint;
};

export function createAccumulator(): AggregateAccumulator {
  return {
    budgetExceeded: false,
    count: 0,
    maxScaled: null,
    minScaled: null,
    numericCount: 0,
    sumScaled: 0n,
  };
}

export function pushToAccumulator(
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

export function finalizeAccumulator(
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

export function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function compareNaturalCodeUnits(a: string, b: string): number {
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

export function mergeAccumulator(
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
