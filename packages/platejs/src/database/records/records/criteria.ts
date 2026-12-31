import {
  DECIMAL_SCALE,
  SCALE_FACTOR,
  assertScaledMagnitude,
  divRoundHalfAwayFromZero,
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  isFormulaMatrix,
  parseDecimalToScaled,
  type FormulaMatrixValue,
  type FormulaScalar,
} from './scalars';

const MAX_PMT_PERIODS = 1200;

const PMT_GUARD_SCALE = 48;

const PMT_ONE_GUARD = BigInt(`1${'0'.repeat(PMT_GUARD_SCALE)}`);

const PMT_SCALE_DIFF = BigInt(
  `1${'0'.repeat(PMT_GUARD_SCALE - DECIMAL_SCALE)}`
);

export function compareLookupScalars(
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

export function matchExcelWildcard(pattern: string, text: string): boolean {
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

export function hasUnescapedWildcard(pattern: string): boolean {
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

export function parseCriteriaSpec(criteria: FormulaScalar): CriteriaSpec {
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

export function matchesCriteria(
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

export function scalarTypeTagKey(value: FormulaScalar): string {
  if (value === null) return 'n:null';
  if (isDecimalValue(value)) return `d:${value.value}`;
  if (isFormulaError(value)) return `e:${value.error}`;
  if (typeof value === 'boolean') return `b:${value ? '1' : '0'}`;
  if (typeof value === 'string') return `s:${value}`;
  return `a:${value.map(scalarTypeTagKey).join('\u0000')}`;
}

export function computePmtScaled(
  rateScaled: bigint,
  nperScaled: bigint,
  pvScaled: bigint,
  fvScaled: bigint,
  typeScaled: bigint,
  tick: () => void
): FormulaScalar {
  if (nperScaled % SCALE_FACTOR !== 0n) {
    return { error: '#VALUE!' };
  }
  const nperInt = nperScaled / SCALE_FACTOR;
  if (nperInt === 0n) {
    return { error: '#DIV/0!' };
  }
  const absNper = nperInt < 0n ? -nperInt : nperInt;
  if (absNper > BigInt(MAX_PMT_PERIODS)) {
    return { error: '#BUDGET!' };
  }
  if (rateScaled <= -SCALE_FACTOR) {
    return { error: '#VALUE!' };
  }
  if (typeScaled !== 0n && typeScaled !== SCALE_FACTOR) {
    return { error: '#VALUE!' };
  }
  const typeBit = typeScaled === SCALE_FACTOR ? 1n : 0n;

  if (rateScaled === 0n) {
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
  while (exp > 0n) {
    tick();
    if ((exp & 1n) === 1n) {
      factor = divRoundHalfAwayFromZero(factor * cur, PMT_ONE_GUARD);
    }
    exp >>= 1n;
    if (exp > 0n) {
      cur = divRoundHalfAwayFromZero(cur * cur, PMT_ONE_GUARD);
    }
  }

  const rateAdj = SCALE_FACTOR + rateScaled * typeBit;
  let num: bigint;
  let den: bigint;
  if (nperInt > 0n) {
    num = -(pvScaled * factor + fvScaled * PMT_ONE_GUARD) * rateScaled;
    den = (factor - PMT_ONE_GUARD) * rateAdj;
  } else {
    num = -(pvScaled * PMT_ONE_GUARD + fvScaled * factor) * rateScaled;
    den = (PMT_ONE_GUARD - factor) * rateAdj;
  }
  if (den === 0n) {
    return { error: '#DIV/0!' };
  }
  const pmtScaled = assertScaledMagnitude(divRoundHalfAwayFromZero(num, den));
  return { kind: 'decimal', value: formatScaledDecimal(pmtScaled) };
}

export function extract1DVector(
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

export function extractPositionalList(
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
